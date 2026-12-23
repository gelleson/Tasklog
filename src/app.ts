import './css/notifications.css';
import { recoverRouteAsset } from './route-assets.ts';
import { bindVersionMenu, showUpdates, versionMenu } from './updates.ts';
import {
  api,
  state,
  setUnreadNotifications,
  beginUnreadRequest,
  isCurrentUnreadSession,
  resetUnreadNotifications,
  esc,
  safeColor,
  toast,
  openModal,
  openImageLightbox,
  navigate,
  avatarHtml,
  ICONS,
  icon,
  isOverdue,
  flameIconHtml,
  formatDateWithTime,
  formatDateTime,
  formatRelativeTimeJa,
  isSpaceAdmin,
  canManageProject,
  forbiddenHtml,
  openAiDrawer,
  clearAiIfLoaded,
  type ApiData,
  type ApiError,
} from './api.ts';
import { closeCommandPalette, commandShortcutLabel, issueSearchHref, openCommandPalette } from './command-palette.ts';
import { attachImeGuard, isImeComposing } from './ime.ts';

const appEl = document.getElementById('app')!;
let openDropdownId: string | null = null;
let navSeq = 0;
/** The organization's minimum password length, from the bootstrap payload. */
let passwordMinLength = 8;
/** The organization requires two-step verification and this session has not set it up yet. */
let mfaSetupRequired = false;
/** The organization enforces SSO: only admins may still sign in with a password. */
let ssoEnforced = false;
/** This deployment can send mail, so a password reset link can reach its owner. */
let passwordResetByMail = false;
let setupTokenRequired = false;
let diagramsEnabled = false;
let diagramsRealtime = false;
let disposeDiagrams: ReturnType<typeof import('./views/diagrams.ts').renderDiagrams> | undefined;

const AUTH_BRAND = `
  <div class="auth-brand">
    <div class="auth-brand-icon">T</div>
    <h1>Tasklog</h1>
  </div>`;

async function renderAuthScreen(initialNotice = '') {
  const seq = navSeq;
  let mode = state.needsSetup ? 'register' : 'login';
  let notice = initialNotice;
  if (!notice && new URLSearchParams(location.search).has('sso_error')) {
    const { ssoErrorNotice } = await import('./views/sso-error.ts');
    if (seq !== navSeq) return;
    notice = ssoErrorNotice(location.search);
  }
  const canRegister = state.needsSetup || (!!state.space?.allow_signup && !ssoEnforced);

  function draw() {
    const ssoFirst = state.ssoEnabled && ssoEnforced && mode === 'login';
    appEl.innerHTML = `
      <div class="auth-page">
        <div class="auth-card">
          <div class="auth-brand">
            <div class="auth-brand-icon">T</div>
            <h1>Tasklog</h1>
          </div>
          <div class="auth-tabs">
            <button type="button" class="auth-tab ${mode === 'login' ? 'active' : ''}" id="tab-login">Sign In</button>
            ${canRegister ? `<button type="button" class="auth-tab ${mode === 'register' ? 'active' : ''}" id="tab-register">Sign Up</button>` : ''}
          </div>
          ${notice ? `<div class="auth-notice" role="status">${esc(notice)}</div>` : ''}
          ${
            ssoFirst
              ? `<a href="/api/auth/sso/login" class="btn btn-primary" style="width:100%;height:38px;font-size:14px;">
                  ${ICONS.shield} Sign in with ${esc(state.ssoProviderName || 'SSO')}
                </a>
                <p class="text-xs text-muted auth-sso-note">Your organization requires signing in with SSO. Password sign-in is available only to admins.</p>`
              : ''
          }
          <form id="auth-form">
            ${
              mode === 'register'
                ? `<div class="form-group">
                    <label class="form-label">Full Name *</label>
                    <input class="form-control" name="name" required autocomplete="name" placeholder="Jane Doe" />
                  </div>`
                : ''
            }
            <div class="form-group">
              <label class="form-label">Email address${mode === 'login' ? ' or User ID' : ' *'}</label>
              <input class="form-control" name="email" required autocomplete="username" placeholder="you@example.com" />
            </div>
            <div class="form-group">
              <label class="form-label">Password *</label>
              ${
                mode === 'login'
                  ? '<input class="form-control" name="password" type="password" required autocomplete="current-password" />'
                  : `<input class="form-control" name="password" type="password" required minlength="${passwordMinLength}" autocomplete="new-password" placeholder="At least ${passwordMinLength} characters" />`
              }
            </div>
            ${
              mode === 'register' && setupTokenRequired
                ? `<div class="form-group">
                    <label class="form-label" for="setup-token">Setup Token *</label>
                    <input class="form-control" id="setup-token" name="setup_token" type="password" required autocomplete="off" />
                  </div>`
                : ''
            }
            <button type="submit" class="btn btn-primary" style="width:100%;height:38px;font-size:14px;">
              ${mode === 'login' ? 'Sign In' : state.needsSetup ? 'Create Initial Admin Account' : 'Create Account'}
            </button>
          </form>
          ${mode === 'login' && !state.needsSetup && passwordResetByMail ? '<div class="auth-links"><button type="button" class="auth-link-button" id="forgot-password">Forgot password?</button></div>' : ''}
          ${
            state.ssoEnabled && mode === 'login' && !ssoFirst
              ? `<div style="margin-top:12px;">
                  <a href="/api/auth/sso/login" class="btn" style="width:100%;height:36px;">
                    ${ICONS.shield} Sign in with ${esc(state.ssoProviderName || 'SSO')}
                  </a>
                </div>`
              : ''
          }
          ${
            state.needsSetup
              ? `<div class="auth-hint">
                  Initial setup: the first account created is granted admin privileges.${setupTokenRequired ? ' Enter the SETUP_TOKEN generated or configured during deployment.' : ''}
                </div>`
              : ''
          }
        </div>
      </div>
    `;

    appEl.querySelector<HTMLElement>('#tab-login')!.onclick = () => {
      mode = 'login';
      draw();
    };
    const forgot = appEl.querySelector<HTMLElement>('#forgot-password');
    if (forgot) forgot.onclick = renderForgotPasswordScreen;
    const registerTab = appEl.querySelector<HTMLElement>('#tab-register');
    if (registerTab) {
      registerTab.onclick = () => {
        mode = 'register';
        notice = '';
        draw();
      };
    }
    appEl.querySelector<HTMLFormElement>('#auth-form')!.onsubmit = async (e: SubmitEvent) => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(e.target as HTMLFormElement).entries());
      try {
        const res = await api(mode === 'login' ? '/api/auth/login' : '/api/auth/register', { method: 'POST', body });
        if (res.mfa_required) {
          renderMfaChallengeScreen(res.mfa_token);
          return;
        }
        if (res.pending) {
          mode = 'login';
          notice = res.message;
          draw();
          return;
        }
        await bootstrap();
      } catch (err) {
        toast((err as ApiError).message, 'error');
      }
    };
  }
  draw();
}

/** The code step of sign-in for an account with two-step verification on. */
function renderMfaChallengeScreen(mfaToken: string) {
  let useRecoveryCode = false;
  function draw() {
    appEl.innerHTML = `
      <div class="auth-page">
        <div class="auth-card">
          ${AUTH_BRAND}
          <h2 class="auth-heading">Two-Factor Authentication (2FA)</h2>
          <p class="text-sm" style="margin:0 0 14px;">
            ${useRecoveryCode ? 'Enter one of your saved recovery codes.' : 'Enter the 6-digit verification code from your authenticator app.'}
          </p>
          <form id="mfa-login-form">
            <div class="form-group">
              <label class="form-label" for="mfa-login-code">${useRecoveryCode ? 'Recovery code' : 'Verification code'}</label>
              ${
                useRecoveryCode
                  ? '<input class="form-control" id="mfa-login-code" name="code" required autocomplete="off" placeholder="xxxxx-xxxxx" />'
                  : '<input class="form-control mfa-code-input" id="mfa-login-code" name="code" required inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" placeholder="123456" />'
              }
            </div>
            <button type="submit" class="btn btn-primary" style="width:100%;height:38px;font-size:14px;">Sign In</button>
          </form>
          <div class="auth-links">
            <button type="button" class="auth-link-button" id="mfa-toggle-recovery">${useRecoveryCode ? 'Use verification code' : 'Use recovery code'}</button>
            <button type="button" class="auth-link-button" id="mfa-back">Back to sign in</button>
          </div>
        </div>
      </div>
    `;
    const form = appEl.querySelector<HTMLFormElement>('#mfa-login-form')!;
    form.code.focus();
    appEl.querySelector<HTMLElement>('#mfa-toggle-recovery')!.onclick = () => {
      useRecoveryCode = !useRecoveryCode;
      draw();
    };
    appEl.querySelector<HTMLElement>('#mfa-back')!.onclick = () => renderAuthScreen();
    form.onsubmit = async (e: SubmitEvent) => {
      e.preventDefault();
      try {
        await api('/api/auth/mfa', { method: 'POST', body: { mfa_token: mfaToken, code: form.code.value } });
        await bootstrap();
      } catch (err) {
        const { code, message } = err as ApiError;
        if (code === 'MFA_CHALLENGE_INVALID') {
          await renderAuthScreen(message);
          return;
        }
        toast(message, 'error');
        form.code.select();
      }
    };
  }
  draw();
}

/** Asks for the account's address and mails a reset link; the answer never tells whether the account exists. */
function renderForgotPasswordScreen() {
  appEl.innerHTML = `
    <div class="auth-page">
      <div class="auth-card">
        ${AUTH_BRAND}
        <h2 class="auth-heading">Reset Password</h2>
        <div id="forgot-body">
          <p class="text-sm" style="margin:0 0 14px;">Enter your registered email address and we will send you a link to reset your password.</p>
          <form id="forgot-form">
            <div class="form-group">
              <label class="form-label" for="forgot-email">Email address</label>
              <input class="form-control" id="forgot-email" name="email" type="email" required autocomplete="email" placeholder="you@example.com" />
            </div>
            <button type="submit" class="btn btn-primary" style="width:100%;height:38px;font-size:14px;">Send reset link</button>
          </form>
        </div>
        <div class="auth-links"><button type="button" class="auth-link-button" id="forgot-back">Back to sign in</button></div>
      </div>
    </div>
  `;
  appEl.querySelector<HTMLElement>('#forgot-back')!.onclick = () => renderAuthScreen();
  const form = appEl.querySelector<HTMLFormElement>('#forgot-form')!;
  form.onsubmit = async (e: SubmitEvent) => {
    e.preventDefault();
    try {
      const res = await api('/api/auth/password-reset', { method: 'POST', body: { email: form.email.value } });
      appEl.querySelector<HTMLElement>('#forgot-body')!.innerHTML = `<div class="auth-notice" role="status">${esc(res.message)}</div>`;
    } catch (err) {
      toast((err as ApiError).message, 'error');
    }
  };
}

/** The page a reset mail links to: sets a new password, then sends the user to sign in with it. */
function renderResetPasswordScreen() {
  const token = new URLSearchParams(location.search).get('token') || '';
  appEl.innerHTML = `
    <div class="auth-page">
      <div class="auth-card">
        ${AUTH_BRAND}
        <h2 class="auth-heading">Set New Password</h2>
        <form id="reset-form">
          <div class="form-group">
            <label class="form-label" for="reset-password">New password *</label>
            <input class="form-control" id="reset-password" name="password" type="password" required minlength="${passwordMinLength}" autocomplete="new-password" placeholder="At least ${passwordMinLength} characters" />
          </div>
          <div class="form-group">
            <label class="form-label" for="reset-password-confirm">Confirm new password *</label>
            <input class="form-control" id="reset-password-confirm" name="password_confirm" type="password" required minlength="${passwordMinLength}" autocomplete="new-password" />
          </div>
          <button type="submit" class="btn btn-primary" style="width:100%;height:38px;font-size:14px;">Set password</button>
        </form>
        <div class="auth-links"><button type="button" class="auth-link-button" id="reset-back">Back to sign in</button></div>
      </div>
    </div>
  `;
  const leave = (notice = '') => {
    history.replaceState({}, '', '/');
    state.canUpdate = false;
    state.user = null;
    resetUnreadNotifications(0);
    void renderAuthScreen(notice);
  };
  appEl.querySelector<HTMLElement>('#reset-back')!.onclick = () => leave();
  const form = appEl.querySelector<HTMLFormElement>('#reset-form')!;
  form.onsubmit = async (e: SubmitEvent) => {
    e.preventDefault();
    if (form.password.value !== form.password_confirm.value) {
      toast('Passwords do not match', 'error');
      return;
    }
    try {
      await api('/api/auth/password-reset/confirm', { method: 'POST', body: { token, password: form.password.value } });
      leave('Your password has been reset. Please sign in with your new password.');
    } catch (err) {
      toast((err as ApiError).message, 'error');
    }
  };
}

async function signOut() {
  disposeDiagrams?.();
  disposeDiagrams = undefined;
  await api('/api/auth/logout', { method: 'POST' });
  state.canUpdate = false;
  state.user = null;
  state.projects = [];
  state.projectMeta = null;
  state.currentProject = null;
  state.pendingUsers = 0;
  resetUnreadNotifications(0);
  await clearAiIfLoaded();
  mfaSetupRequired = false;
  closeDropdowns();
  await renderAuthScreen();
  // Last, because the old screen can still open a dialog or a toast while the steps above wait.
  document.querySelectorAll<HTMLDialogElement>('dialog[open]').forEach((dlg) => dlg.close());
  document.getElementById('toast-root')?.replaceChildren();
}

/** Shown instead of the app while the organization requires two-step verification this user has not set up. */
async function renderForcedMfaSetup() {
  const seq = navSeq;
  appEl.innerHTML = `
    <div class="auth-page">
      <div class="auth-card auth-card-wide">
        ${AUTH_BRAND}
        <h2 class="auth-heading">Set Up Two-Factor Authentication (2FA)</h2>
        <div class="auth-notice" role="status">Your organization requires two-factor authentication (2FA). Complete setup to start using Tasklog.</div>
        <div id="forced-mfa-enrolment"></div>
        <div class="auth-links">
          <span class="text-xs text-muted">${esc(state.user?.name || '')} (${esc(state.user?.email || '')})</span>
          <button type="button" class="auth-link-button" id="forced-mfa-logout">Sign out</button>
        </div>
      </div>
    </div>
  `;
  appEl.querySelector<HTMLElement>('#forced-mfa-logout')!.onclick = signOut;
  const { renderMfaEnrolment } = await import('./views/account-security.ts');
  if (seq !== navSeq) return;
  await renderMfaEnrolment(appEl.querySelector<HTMLElement>('#forced-mfa-enrolment')!, () => bootstrap());
}

/** The page an invite link opens: the invited person sets a password and joins. */
async function renderInviteScreen() {
  const seq = navSeq;
  const token = new URLSearchParams(location.search).get('token') || '';
  let invitee: { name: string; email: string } | null = null;
  let problem = '';
  try {
    invitee = (await api(`/api/auth/invite?token=${encodeURIComponent(token)}`)).invitee;
  } catch (err) {
    problem = (err as ApiError).message;
  }
  if (seq !== navSeq) return;
  appEl.innerHTML = `
    <div class="auth-page">
      <div class="auth-card">
        ${AUTH_BRAND}
        <h2 style="font-size:16px;margin:0 0 10px;">Join Tasklog</h2>
        ${
          invitee
            ? `<p class="text-sm" style="margin:0 0 16px;">You are joining as ${esc(invitee.name)} (${esc(invitee.email)}). Please set a password to sign in.</p>
              <form id="invite-form">
                <div class="form-group">
                  <label class="form-label">Password *</label>
                  <input class="form-control" name="password" type="password" required minlength="${passwordMinLength}" autocomplete="new-password" placeholder="At least ${passwordMinLength} characters" />
                </div>
                <button type="submit" class="btn btn-primary" style="width:100%;height:38px;font-size:14px;">Set password and join</button>
              </form>`
            : `<div class="auth-notice" role="alert">${esc(problem)}</div>`
        }
      </div>
    </div>
  `;
  const form = appEl.querySelector<HTMLFormElement>('#invite-form');
  if (!form) return;
  form.onsubmit = async (e: SubmitEvent) => {
    e.preventDefault();
    try {
      await api('/api/auth/invite', { method: 'POST', body: { token, password: form.password.value } });
      history.replaceState({}, '', '/');
      await bootstrap();
    } catch (err) {
      toast((err as ApiError).message, 'error');
    }
  };
}

function closeDropdowns() {
  document.querySelectorAll('.dropdown-menu').forEach((el) => el.remove());
  openDropdownId = null;
}

function mountDropdown(id: string, anchorEl: HTMLElement, html: string, alignRight = false) {
  closeDropdowns();
  openDropdownId = id;
  const menu = document.createElement('div');
  menu.className = `dropdown-menu ${alignRight ? 'align-right' : ''}`;
  menu.innerHTML = html;
  anchorEl.style.position = 'relative';
  anchorEl.appendChild(menu);
  return menu;
}

function dropdownBoxSearch(inputId: string, placeholder: string): string {
  return `
    <div class="dropdown-box-search">
      ${icon('search', 16)}
      <input type="search" id="${inputId}" placeholder="${esc(placeholder)}" autocomplete="off" />
      <button type="button" class="dropdown-box-search-reset" aria-label="Reset">${icon('close', 14)}</button>
    </div>`;
}

/**
 * Fills the list of a project or recent-item menu a page at a time and refilters it as the search box changes.
 * `rows` answers the rendered <li> items that match a query.
 */
function bindDropdownBoxList(
  menu: HTMLElement,
  inputId: string,
  listId: string,
  perPage: number,
  rows: (q: string) => string[],
  empty: string
) {
  const input = menu.querySelector<HTMLInputElement>(`#${inputId}`)!;
  const list = menu.querySelector<HTMLElement>(`#${listId}`)!;
  const searchBox = input.parentElement!;
  let page = 0;
  const draw = () => {
    const items = rows(input.value.trim());
    const last = Math.max(0, Math.ceil(items.length / perPage) - 1);
    page = Math.min(page, last);
    list.innerHTML = items.length
      ? `<ul class="dropdown-box-list">${items.slice(page * perPage, (page + 1) * perPage).join('')}</ul>${
          items.length > perPage
            ? `<div class="dropdown-box-pager">
                <button type="button" data-page="-1" ${page === 0 ? 'disabled' : ''}>${ICONS.chevronLeft}Prev</button>
                <button type="button" data-page="1" ${page === last ? 'disabled' : ''}>Next${ICONS.chevronRight}</button>
              </div>`
            : ''
        }`
      : `<div class="dropdown-empty">${esc(empty)}</div>`;
    list.querySelectorAll<HTMLButtonElement>('[data-page]').forEach((btn) => {
      btn.onclick = (ev: MouseEvent) => {
        ev.stopPropagation();
        page += Number(btn.dataset.page);
        draw();
      };
    });
    searchBox.classList.toggle('has-query', input.value !== '');
  };
  input.oninput = () => {
    page = 0;
    draw();
  };
  menu.querySelector<HTMLElement>('.dropdown-box-search-reset')!.onclick = (ev: MouseEvent) => {
    ev.stopPropagation();
    input.value = '';
    page = 0;
    draw();
    input.focus();
  };
  draw();
  input.focus();
}

function openHelpShortcutsModal() {
  openModal(
    'Keyboard Shortcuts & Help',
    `
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:14px;">
        <div>
          <h3 style="margin:0 0 8px;font-size:13px;">Keyboard Shortcuts</h3>
          <table class="data-table">
            <tbody>
              <tr><td><code>${esc(commandShortcutLabel())}</code></td><td>Open quick search palette</td></tr>
              <tr><td><code>/</code></td><td>Search everywhere</td></tr>
              <tr><td><code>p</code></td><td>Open projects list</td></tr>
              <tr><td><code>c</code></td><td>Add issue to current project</td></tr>
              <tr><td><code>?</code></td><td>Show this help</td></tr>
            </tbody>
          </table>
        </div>
        <div>
          <h3 style="margin:0 0 8px;font-size:13px;">Formatting & GitHub Integration</h3>
          <ul style="margin:0;padding-left:18px;font-size:12px;line-height:1.8;">
            <li><code>@user_id</code> to mention and notify a member</li>
            <li><code>TASK-12</code> to auto-link to an issue</li>
            <li><code>fixes TASK-12</code> in a GitHub commit or PR to auto-close</li>
            <li>Project JSON import/export and issue CSV import are available in Project Settings → Import / Export (CSV export is available from the issue list and Search Issues).</li>
          </ul>
        </div>
      </div>
    `
  );
}

interface ShellOptions {
  spaceSubnav?: string;
  flush?: boolean;
}

function buildShell(projectMeta: ApiData | null, activeSidebar: string | null, options: ShellOptions = {}) {
  const proj = projectMeta?.project || null;
  const projectTheme = proj?.theme || state.space?.theme || 'indigo';
  const spaceSubnav = options.spaceSubnav || null; // 'gantt' | 'space-settings' | 'org' | 'search'
  const flush = Boolean(options.flush);

  const sidebarItems = proj
    ? [
        { id: 'home', label: 'Home', icon: ICONS.home, href: `/projects/${proj.project_key}` },
        { id: 'add', label: 'Add Issue', icon: ICONS.plus, href: `/projects/${proj.project_key}/add`, needs: 'member' },
        { id: 'issues', label: 'Issues', icon: ICONS.issues, href: `/projects/${proj.project_key}/issues` },
        { id: 'board', label: 'Board', icon: ICONS.board, href: `/projects/${proj.project_key}/board` },
        ...(proj.chart_enabled !== 0
          ? [{ id: 'gantt', label: 'Gantt Chart', icon: ICONS.gantt, href: `/projects/${proj.project_key}/gantt` }]
          : []),
        ...(diagramsEnabled && !state.user?.link
          ? [{ id: 'diagrams', label: 'Diagrams', icon: ICONS.diagram, href: `/projects/${proj.project_key}/diagrams` }]
          : []),
        { id: 'docs', label: 'Documents', icon: ICONS.docs, href: `/projects/${proj.project_key}/docs` },
        ...(proj.wiki_enabled !== 0 ? [{ id: 'wiki', label: 'Wiki', icon: ICONS.wiki, href: `/projects/${proj.project_key}/wiki` }] : []),
        ...(proj.files_enabled !== 0
          ? [{ id: 'files', label: 'Files', icon: ICONS.files, href: `/projects/${proj.project_key}/files` }]
          : []),
        ...(!state.user?.link && state.user?.role !== 'guest' && proj.my_role !== 'guest'
          ? [{ id: 'releases', label: 'Releases', icon: ICONS.package, href: `/projects/${proj.project_key}/releases` }]
          : []),
        ...(proj.git_enabled !== 0 ? [{ id: 'git', label: 'Git', icon: ICONS.git, href: `/projects/${proj.project_key}/git` }] : []),
        ...(canManageProject(proj)
          ? [{ id: 'settings', label: 'Project Settings', icon: ICONS.settings, href: `/projects/${proj.project_key}/settings` }]
          : []),
      ]
    : [];

  const searchLabel = state.user?.link ? 'Search issues' : 'Search everything';
  const members = projectMeta?.members || [];
  const memberAvatarsHtml =
    activeSidebar === 'home' && proj
      ? `
        <div class="avatar-stack" title="Members (${members.length})">
          ${members
            .slice(0, 5)
            .map((m: ApiData) => avatarHtml(m.name, m.avatar_color, 'avatar-sm'))
            .join('')}
          ${members.length > 5 ? `<span class="avatar-more">+${members.length - 5}</span>` : ''}
        </div>
        ${
          canManageProject(proj)
            ? `<a href="/projects/${esc(proj.project_key)}/settings?tab=members" data-nav="/projects/${esc(proj.project_key)}/settings?tab=members" class="btn btn-dark btn-sm" data-needs="member">Invite users</a>`
            : ''
        }
      `
      : '';

  appEl.innerHTML = `
    <div class="app-shell" data-project-theme="${esc(projectTheme)}">
      <header class="topbar">
        <div class="topbar-left">
          <a href="/" data-nav="/" class="space-logo-btn" title="${esc(state.space?.space_name || 'Tasklog')} Dashboard">
            <svg viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="7" fill="currentColor" /><path d="M8 7h16v4.5h-5.75V25h-4.5V11.5H8z" fill="#fff" /></svg>
          </a>
          ${!state.user?.link ? `<button type="button" class="icon-btn" id="compact-nav-toggle" aria-expanded="false" aria-label="Toggle navigation">${ICONS.menu}</button>` : ''}
          <a href="/" data-nav="/" class="topbar-nav-item ${location.pathname === '/' ? 'active' : ''}">Dashboard</a>
          <div style="position:relative;"><button type="button" class="topbar-nav-item" id="nav-projects-btn">Projects</button></div>
          ${diagramsEnabled && !state.user?.link ? `<a href="/diagrams" data-nav="/diagrams" class="topbar-nav-item nav-diagrams" ${/^\/(?:projects\/[^/]+\/)?diagrams(?:\/|$)/.test(location.pathname) ? 'aria-current="page"' : ''}>${ICONS.diagram}Diagrams</a>` : ''}
          <div style="position:relative;"><button type="button" class="topbar-nav-item" id="nav-recent-btn">Recently Viewed</button></div>
          <div style="position:relative;"><button type="button" class="topbar-nav-item" id="nav-filters-btn">Filters</button></div>
          <div style="position:relative;"><button type="button" class="topbar-plus-btn" id="nav-quick-add" title="Add issue or project" aria-label="Quick add">${ICONS.plus}</button></div>
        </div>

        <div class="topbar-right">
          <button type="button" class="cmd-palette-trigger" id="nav-cmd-palette-btn" title="Quick search (${esc(commandShortcutLabel())})" aria-label="Quick search">
            ${ICONS.search}
            <kbd class="cmd-palette-kbd">${esc(commandShortcutLabel())}</kbd>
          </button>
          <form class="global-search" id="global-search-form">
            <span class="search-icon">${ICONS.search}</span>
            <input id="global-search-input" placeholder="${searchLabel}" aria-label="${state.user?.link ? 'Search issues in this project' : searchLabel}" />
            <button type="button" class="global-search-ai-btn" id="nav-ai-btn" title="Open AI Assistant" aria-label="AI Assistant">${ICONS.sparkle}</button>
          </form>
          ${state.user?.link ? '<button type="button" class="btn btn-sm" id="link-exit-btn">Exit share</button>' : ''}
          <div style="position:relative;">
            <button type="button" class="icon-btn" id="nav-more-btn" title="Space menu" aria-label="Space menu">${ICONS.dots}</button>
          </div>
          <div style="position:relative;">
            <button type="button" class="icon-btn" id="nav-watch-btn" title="Watchlist" aria-label="Watchlist">${ICONS.eye}</button>
          </div>
          <div class="notification-switch">
            <button type="button" class="icon-btn" id="nav-notif-btn" title="View notifications as list" aria-label="Notifications" aria-expanded="false">
              ${ICONS.bell}
              ${state.unreadNotifications > 0 ? `<span class="badge-dot">${state.unreadNotifications}</span>` : ''}
            </button>
            <button type="button" class="icon-btn" id="nav-card-btn" title="View notifications as cards" aria-label="View notifications as cards" aria-expanded="false">${icon('cards', 18)}</button>
          </div>
          <button type="button" class="icon-btn" id="nav-help-btn" title="Help & shortcuts" aria-label="Help">${ICONS.help}</button>
          <div style="position:relative;">
            <button type="button" class="user-menu-btn" id="nav-user-btn" title="${esc(state.user?.name || '')}">
              ${avatarHtml(state.user?.name, state.user?.avatar_color, 'avatar-sm')}
              <span style="font-size:10px;">▾</span>
            </button>
          </div>
          <a href="/space-settings" data-nav="/space-settings" class="space-pill-btn" title="Space Settings">
            ${ICONS.building}
            <span>${esc(state.space?.space_name || 'Tasklog')}</span>
          </a>
          <div style="position:relative;">
            <button type="button" class="icon-btn" id="nav-apps-btn" title="Apps & admin menu" aria-label="App switcher">${ICONS.grid}</button>
          </div>
        </div>
      </header>

      <div class="workspace-body">
        ${
          proj
            ? `
          <aside class="project-sidebar ${state.sidebarCollapsed ? 'collapsed' : ''}" id="project-sidebar">
            <div class="sidebar-toggle-row">
              <button type="button" class="sidebar-toggle-btn" id="sidebar-collapse-btn" title="Toggle menu" aria-label="Toggle menu">${ICONS.menu}</button>
            </div>
            <nav class="sidebar-nav" aria-label="Project navigation">
              ${sidebarItems
                .map(
                  (it) => `
                <a href="${esc(it.href)}" data-nav="${esc(it.href)}" class="sidebar-item ${activeSidebar === it.id ? 'active' : ''}" ${'needs' in it ? `data-needs="${it.needs}"` : ''} title="${esc(it.label)}">
                  ${it.icon}
                  <span class="sidebar-label">${esc(it.label)}</span>
                </a>
              `
                )
                .join('')}
            </nav>
            <div class="sidebar-footer">
              <button type="button" class="sidebar-ai-pill" id="sidebar-ai-btn" title="Work smarter with AI">
                ${ICONS.sparkle}
                <span>Work smarter with AI</span>
              </button>
              <div id="sidebar-version" class="sidebar-version" aria-live="polite"></div>
            </div>
          </aside>
        `
            : ''
        }

        <div class="main-column">
          ${
            proj
              ? `
            <div class="project-subheader" id="project-subheader">
              <div class="project-title-group" id="subheader-left">
                <span class="proj-icon" style="background:${safeColor(proj.icon_color)}">${esc(proj.project_key.slice(0, 2))}</span>
                <h2>${esc(proj.name)} <span class="project-key-muted">(${esc(proj.project_key)})</span></h2>
              </div>
              <div class="subheader-right" id="subheader-right">
                ${memberAvatarsHtml}
                <form class="subheader-quick-search" id="proj-quick-search-form" style="display:none;">
                  <input id="proj-quick-search-input" placeholder="Search issues in this project..." />
                </form>
                <button type="button" class="btn-circle" id="proj-quick-search-toggle" aria-expanded="false" title="Search within project" aria-label="Search within project">${ICONS.search}</button>
              </div>
            </div>
          `
              : spaceSubnav
                ? `
            <div class="space-subheader">
              <div class="space-subnav">
                <span class="space-subnav-title">${esc(state.space?.space_name || 'Tasklog')}</span>
                <a href="/space-settings?tab=users" data-nav="/space-settings?tab=users" class="${spaceSubnav === 'members' ? 'active' : ''}">Members</a>
                <a href="/search" data-nav="/search" class="${spaceSubnav === 'search' ? 'active' : ''}">Search Issues</a>
                <a href="/gantt" data-nav="/gantt" class="${spaceSubnav === 'gantt' ? 'active' : ''}">Gantt Chart</a>
                ${
                  isSpaceAdmin()
                    ? `<a href="/org" data-nav="/org" class="${spaceSubnav === 'org' ? 'active' : ''}">Organization${state.pendingUsers ? ` <span class="nav-count-badge">${state.pendingUsers}</span>` : ''}</a>`
                    : ''
                }
              </div>
              ${isSpaceAdmin() ? `<a href="/space-settings" data-nav="/space-settings" class="btn-circle" title="Space Settings">${ICONS.settings}</a>` : ''}
            </div>
          `
                : ''
          }
          <main class="page-content ${flush ? 'flush' : ''}" id="page-content"></main>
        </div>
      </div>
    </div>
  `;

  const compactNav = appEl.querySelector<HTMLButtonElement>('#compact-nav-toggle');
  if (compactNav) {
    const header = compactNav.closest('header')!;
    compactNav.onclick = () => {
      compactNav.setAttribute('aria-expanded', String(compactNav.getAttribute('aria-expanded') !== 'true'));
    };
    header.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && compactNav.getAttribute('aria-expanded') === 'true') {
        compactNav.setAttribute('aria-expanded', 'false');
        compactNav.focus();
      }
    });
    header.addEventListener('focusout', (event) => {
      if (event.relatedTarget instanceof Node && !header.contains(event.relatedTarget)) compactNav.setAttribute('aria-expanded', 'false');
    });
  }

  const versionRow = appEl.querySelector<HTMLElement>('#sidebar-version');
  if (versionRow) showUpdates(versionRow);

  // Sidebar collapse
  const collapseBtn = appEl.querySelector<HTMLElement>('#sidebar-collapse-btn');
  if (collapseBtn) {
    collapseBtn.onclick = () => {
      state.sidebarCollapsed = appEl.querySelector('#project-sidebar')!.classList.toggle('collapsed');
      if (!state.sidebarCollapsed && versionRow?.querySelector('.update-expand') && !versionRow.querySelector('.update-patch'))
        showUpdates(versionRow);
    };
  }

  // Project inline quick search toggle
  const qToggle = appEl.querySelector<HTMLElement>('#proj-quick-search-toggle');
  const qForm = appEl.querySelector<HTMLFormElement>('#proj-quick-search-form');
  const qInput = appEl.querySelector<HTMLInputElement>('#proj-quick-search-input');
  if (qToggle && qForm && proj) {
    qToggle.onclick = () => {
      const open = qForm.style.display !== 'none';
      qForm.style.display = open ? 'none' : 'inline-flex';
      qToggle.setAttribute('aria-expanded', String(!open));
      if (!open) qInput!.focus();
    };
    qForm.onsubmit = (e: SubmitEvent) => {
      e.preventDefault();
      const kw = qInput!.value.trim();
      if (state.user?.link && kw) navigate(issueSearchHref(kw));
      else navigate(`/projects/${proj.project_key}/issues${kw ? `?keyword=${encodeURIComponent(kw)}` : ''}`);
    };
  }

  // AI Assistant triggers
  appEl.querySelector<HTMLElement>('#nav-ai-btn')!.onclick = () => void openAiDrawer();
  const sideAiBtn = appEl.querySelector<HTMLElement>('#sidebar-ai-btn');
  if (sideAiBtn) sideAiBtn.onclick = () => void openAiDrawer();

  // Help modal
  appEl.querySelector<HTMLElement>('#nav-help-btn')!.onclick = () => openHelpShortcutsModal();

  // Command palette trigger
  appEl.querySelector<HTMLElement>('#nav-cmd-palette-btn')!.onclick = () => openCommandPalette();

  // Global search
  appEl.querySelector<HTMLFormElement>('#global-search-form')!.onsubmit = (e: SubmitEvent) => {
    e.preventDefault();
    const q = appEl.querySelector<HTMLInputElement>('#global-search-input')!.value.trim();
    if (q) navigate(issueSearchHref(q));
  };

  // Dropdown: Projects: search, six projects a page, each with its quick links and settings gear
  appEl.querySelector<HTMLElement>('#nav-projects-btn')!.onclick = async (e: MouseEvent) => {
    e.stopPropagation();
    const anchor = (e.currentTarget as HTMLElement).parentElement!;
    if (openDropdownId === 'projects') {
      closeDropdowns();
      return;
    }
    mountDropdown('projects', anchor, '<div class="dropdown-empty">Loading...</div>').classList.add('dropdown-box');
    try {
      const res = await api('/api/projects');
      state.projects = res.projects || [];
      const menu = mountDropdown(
        'projects',
        anchor,
        `
        <div class="dropdown-box-header">
          <span class="dropdown-box-title">Projects</span>
          <nav class="dropdown-box-header-nav" aria-label="Cross-project">
            <span class="dropdown-box-header-nav-label">Cross-project:</span>
            <a href="/search" data-nav="/search">Search Issues</a>
            <a href="/gantt" data-nav="/gantt">Gantt Chart</a>
          </nav>
        </div>
        ${dropdownBoxSearch('dd-proj-search', 'Search projects')}
        <div id="dd-proj-list"></div>
      `
      );
      menu.classList.add('dropdown-box');
      const projectLinks = (p: ApiData) => {
        const base = `/projects/${esc(p.project_key)}`;
        const links: [string, string][] = [
          ['Add Issue', `${base}/add`],
          ['Issues', `${base}/issues`],
          ['Board', `${base}/board`],
          ...(p.chart_enabled !== 0 ? ([['Gantt Chart', `${base}/gantt`]] as [string, string][]) : []),
          ['Documents', `${base}/docs`],
          ...(p.wiki_enabled !== 0 ? ([['Wiki', `${base}/wiki`]] as [string, string][]) : []),
          ...(p.files_enabled !== 0 ? ([['Files', `${base}/files`]] as [string, string][]) : []),
        ];
        return links.map(([label, href]) => `<a href="${href}" data-nav="${href}">${label}</a>`).join('');
      };
      bindDropdownBoxList(
        menu,
        'dd-proj-search',
        'dd-proj-list',
        6,
        (q) => {
          const query = q.toLowerCase();
          return state.projects
            .filter((p) => !query || (p.name + ' ' + p.project_key).toLowerCase().includes(query))
            .map(
              (p) => `
            <li class="dropdown-box-item">
              <a href="/projects/${esc(p.project_key)}" data-nav="/projects/${esc(p.project_key)}" class="dropdown-box-link">
                <span class="proj-icon" style="background:${safeColor(p.icon_color)}">${esc(p.project_key.slice(0, 2))}</span>
                <span class="dropdown-box-name">${esc(p.name)}</span><span class="dropdown-box-key">(${esc(p.project_key)})</span>
              </a>
              <div class="dropdown-box-menu">${projectLinks(p)}</div>
              ${
                p.my_role === 'admin'
                  ? `<a href="/projects/${esc(p.project_key)}/settings" data-nav="/projects/${esc(p.project_key)}/settings" class="dropdown-box-settings" title="Project Settings" aria-label="Project Settings">${icon('settings', 18)}</a>`
                  : ''
              }
            </li>`
            );
        },
        'No matching projects'
      );
    } catch (err) {
      toast((err as ApiError).message, 'error');
    }
  };

  // Dropdown: Recently Viewed: Issues and Wiki tabs, eight a page, long summaries wrap
  appEl.querySelector<HTMLElement>('#nav-recent-btn')!.onclick = async (e: MouseEvent) => {
    e.stopPropagation();
    const anchor = (e.currentTarget as HTMLElement).parentElement!;
    if (openDropdownId === 'recent') {
      closeDropdowns();
      return;
    }
    mountDropdown('recent', anchor, '<div class="dropdown-empty">Loading...</div>').classList.add('dropdown-box', 'dropdown-box-wide');
    try {
      const data = await api('/api/recent');
      const tabs = {
        issue: {
          label: 'Issues',
          placeholder: 'Search recently viewed issues',
          empty: 'No recently viewed issues',
          rows: (data.issues || []).map((i: ApiData) => ({
            text: `[${i.issue_key}] ${i.summary}`,
            href: `/view/${encodeURIComponent(i.issue_key)}`,
            projectKey: i.project_key,
            color: i.project_icon_color,
          })),
        },
        wiki: {
          label: 'Wiki',
          placeholder: 'Search recently viewed Wiki pages',
          empty: 'No recently viewed Wiki pages',
          rows: (data.wikis || []).map((w: ApiData) => ({
            text: `[${w.project_key}] ${w.name}`,
            href: `/projects/${encodeURIComponent(w.project_key)}/wiki?page=${encodeURIComponent(w.name)}`,
            projectKey: w.project_key,
            color: w.project_icon_color,
          })),
        },
      };
      type RecentTab = keyof typeof tabs;
      const draw = (active: RecentTab) => {
        const tab = tabs[active];
        const menu = mountDropdown(
          'recent',
          anchor,
          `
          <div class="dropdown-box-header">
            <div class="dropdown-box-tabs" role="tablist">
              ${(Object.keys(tabs) as RecentTab[])
                .map(
                  (key) =>
                    `<button type="button" role="tab" class="dropdown-box-tab ${key === active ? 'active' : ''}" aria-selected="${key === active}" data-recent-tab="${key}">${tabs[key].label}</button>`
                )
                .join('')}
            </div>
          </div>
          ${dropdownBoxSearch('dd-recent-search', tab.placeholder)}
          <div id="dd-recent-list"></div>
        `
        );
        menu.classList.add('dropdown-box', 'dropdown-box-wide', 'dropdown-box-recent');
        menu.querySelectorAll<HTMLElement>('[data-recent-tab]').forEach((btn) => {
          btn.onclick = (ev: MouseEvent) => {
            ev.stopPropagation();
            draw(btn.dataset.recentTab as RecentTab);
          };
        });
        bindDropdownBoxList(
          menu,
          'dd-recent-search',
          'dd-recent-list',
          8,
          (q) => {
            const query = q.toLowerCase();
            return tab.rows
              .filter((r: { text: string }) => !query || r.text.toLowerCase().includes(query))
              .map(
                (r: { text: string; href: string; projectKey: string; color: string | null }) => `
              <li class="dropdown-box-item">
                <a href="${esc(r.href)}" data-nav="${esc(r.href)}" class="dropdown-box-link">
                  <span class="proj-icon" style="background:${safeColor(r.color)}">${esc(r.projectKey.slice(0, 2))}</span>${esc(r.text)}
                </a>
              </li>`
              );
          },
          tab.empty
        );
      };
      draw('issue');
    } catch (err) {
      toast((err as ApiError).message, 'error');
    }
  };

  // Dropdown: Filters
  appEl.querySelector<HTMLElement>('#nav-filters-btn')!.onclick = async (e: MouseEvent) => {
    e.stopPropagation();
    const anchor = (e.currentTarget as HTMLElement).parentElement!;
    if (openDropdownId === 'filters') {
      closeDropdowns();
      return;
    }
    mountDropdown('filters', anchor, '<div class="dropdown-empty">Loading...</div>');
    try {
      const data = await api('/api/filters');
      const list = data.filters || [];
      const html = `
        <div class="dropdown-header"><span>Saved Filters (${list.length})</span></div>
        ${
          list.length
            ? list
                .map((f: ApiData) => {
                  const qs = new URLSearchParams(f.query || {}).toString();
                  const target = f.project_key ? `/projects/${f.project_key}/issues?${qs}` : `/search?${qs}`;
                  return `<div class="dropdown-item" style="justify-content:space-between;">
                    <a href="${esc(target)}" data-nav="${esc(target)}" style="flex:1;color:#222;font-weight:600;">${esc(f.name)}</a>
                    <button type="button" class="btn btn-xs" data-del-filter="${f.id}">Delete</button>
                  </div>`;
                })
                .join('')
            : '<div class="dropdown-empty">Save a filter from "Save search conditions" in the issue list</div>'
        }
      `;
      const menu = mountDropdown('filters', anchor, html);
      menu.querySelectorAll<HTMLElement>('[data-del-filter]').forEach((b) => {
        b.onclick = async (ev: MouseEvent) => {
          ev.stopPropagation();
          await api(`/api/filters/${b.dataset.delFilter}`, { method: 'DELETE' });
          toast('Filter deleted');
          closeDropdowns();
        };
      });
    } catch (err) {
      toast((err as ApiError).message, 'error');
    }
  };

  // Dropdown: + Quick Add
  appEl.querySelector<HTMLElement>('#nav-quick-add')!.onclick = (e: MouseEvent) => {
    e.stopPropagation();
    const anchor = (e.currentTarget as HTMLElement).parentElement!;
    if (openDropdownId === 'quick') {
      closeDropdowns();
      return;
    }
    const addHref = proj ? `/projects/${proj.project_key}/add` : state.projects[0] ? `/projects/${state.projects[0].project_key}/add` : '/';
    const menu = mountDropdown(
      'quick',
      anchor,
      `
        <div class="dropdown-header"><span>Quick Add</span></div>
        <a href="${esc(addHref)}" data-nav="${esc(addHref)}" class="dropdown-item"><span class="dd-icon">${ICONS.plusCircle}</span>Add Issue</a>
        ${state.user?.role !== 'guest' ? `<div class="dropdown-item" id="qa-new-proj"><span class="dd-icon">${ICONS.folderPlus}</span>Add Project</div>` : ''}
        ${
          isSpaceAdmin()
            ? `<a href="/space-settings?tab=users" data-nav="/space-settings?tab=users" class="dropdown-item"><span class="dd-icon">${ICONS.user}</span>Add User</a>`
            : ''
        }
      `
    );
    const newProjectItem = menu.querySelector<HTMLElement>('#qa-new-proj');
    if (newProjectItem)
      newProjectItem.onclick = async () => {
        closeDropdowns();
        const { openNewProjectModal } = await import('./views/dashboard.ts');
        openNewProjectModal((p) => navigate(`/projects/${p.project_key}`));
      };
  };

  // Dropdown: ... More Space Menu
  appEl.querySelector<HTMLElement>('#nav-more-btn')!.onclick = (e: MouseEvent) => {
    e.stopPropagation();
    const anchor = (e.currentTarget as HTMLElement).parentElement!;
    if (openDropdownId === 'more') {
      closeDropdowns();
      return;
    }
    mountDropdown(
      'more',
      anchor,
      `
        <div class="dropdown-header"><span>Space Menu</span></div>
        <a href="/gantt" data-nav="/gantt" class="dropdown-item"><span class="dd-icon">${ICONS.gantt}</span>Gantt Chart (All Projects)</a>
        ${
          isSpaceAdmin()
            ? `<a href="/space-settings" data-nav="/space-settings" class="dropdown-item"><span class="dd-icon">${ICONS.settings}</span>Space Settings</a>`
            : ''
        }
        <a href="/space-settings?tab=users" data-nav="/space-settings?tab=users" class="dropdown-item"><span class="dd-icon">${ICONS.users}</span>Users & Teams</a>
        ${
          isSpaceAdmin()
            ? `<a href="/org" data-nav="/org" class="dropdown-item"><span class="dd-icon">${ICONS.building}</span>Organization, SSO & Audit Log</a>`
            : ''
        }
      `,
      true
    );
  };

  // Dropdown: Watchlist (Eye icon)
  appEl.querySelector<HTMLElement>('#nav-watch-btn')!.onclick = async (e: MouseEvent) => {
    e.stopPropagation();
    const anchor = (e.currentTarget as HTMLElement).parentElement!;
    if (openDropdownId === 'watch') {
      closeDropdowns();
      return;
    }
    mountDropdown('watch', anchor, '<div class="dropdown-empty">Loading...</div>', true);
    try {
      const data = await api('/api/watchlist');
      const items = data.items || [];
      mountDropdown(
        'watch',
        anchor,
        `
          <div class="dropdown-header"><span>Watchlist (${items.length})</span></div>
          ${
            items.length
              ? items
                  .map(
                    (i: ApiData) => `
                  <a href="/view/${esc(i.issue_key)}" data-nav="/view/${esc(i.issue_key)}" class="dropdown-item" style="flex-direction:column;align-items:flex-start;gap:3px;">
                    <div class="flex items-center justify-between" style="width:100%;">
                      <strong style="color:var(--link);font-size:12px;">${esc(i.issue_key)}</strong>
                      <span class="pill pill-status" style="min-width:60px;height:18px;font-size:10px;--pill:${safeColor(i.status_color, '#E5484D')}">${esc(i.status_name || '')}</span>
                    </div>
                    <div style="font-size:12px;color:#222;">${esc(i.summary)}</div>
                    ${i.due_date ? `<div class="text-xs ${isOverdue(i.due_date, i.is_closed) ? 'due-overdue' : 'text-muted'}">Due: ${esc(formatDateWithTime(i.due_date, i.due_time))}${isOverdue(i.due_date, i.is_closed) ? flameIconHtml() : ''}</div>` : ''}
                  </a>
                `
                  )
                  .join('')
              : '<div class="dropdown-empty">No watched issues</div>'
          }
        `,
        true
      );
    } catch (err) {
      toast((err as ApiError).message, 'error');
    }
  };

  // Dropdown: Notifications
  const notifReasonLabel = (reason: string): string => {
    if (reason === 'mention') return 'Mention';
    if (reason === 'assign') return 'Assigned';
    if (reason === 'comment') return 'Comment';
    if (reason === 'review') return 'Review Request';
    if (reason === 'ball') return 'Ball Holder';
    if (reason === 'create') return 'Created';
    return 'Updated';
  };

  const bell = appEl.querySelector<HTMLButtonElement>('#nav-notif-btn')!;
  const cards = appEl.querySelector<HTMLButtonElement>('#nav-card-btn')!;
  const showInbox = async (mode: 'cards' | 'list') => {
    closeDropdowns();
    const { toggleGlobalInbox } = await import('./views/comment-inbox.ts');
    if (bell.isConnected) toggleGlobalInbox(mode, manageNotifications);
  };
  bell.onclick = () => showInbox('list');
  cards.onclick = () => showInbox('cards');
  const manageNotifications = async () => {
    const anchor = bell.parentElement!;
    if (openDropdownId === 'notif') {
      closeDropdowns();
      return;
    }

    let activeTab: 'active' | 'mentions' | 'snoozed' = 'active';
    let currentMode: 'all' | 'mentions_only' = 'all';
    let openSnoozeId: number | null = null;
    let latestData: ApiData = { notifications: [], unreadCount: state.unreadNotifications, snoozedCount: 0, mode: currentMode };

    const menu = mountDropdown('notif', anchor, '<div class="dropdown-empty">Loading...</div>', true);
    menu.classList.add('notif-dropdown');

    const renderPanel = () => {
      const list: ApiData[] = latestData.notifications || [];
      const unreadCount = Number(latestData.unreadCount || 0);
      const snoozedCount = Number(latestData.snoozedCount || 0);
      const emptyLabel =
        activeTab === 'snoozed'
          ? 'No snoozed notifications'
          : activeTab === 'mentions'
            ? 'No mention notifications'
            : 'No notifications';

      menu.innerHTML = `
        <div class="notif-panel-header">
          <div class="notif-header-top">
            <span class="notif-title">
              Notifications
              ${unreadCount > 0 ? `<span class="notif-count-pill">${unreadCount} unread</span>` : ''}
            </span>
            <button type="button" class="btn btn-xs" id="notif-read-all" ${unreadCount === 0 ? 'disabled' : ''}>Mark all read</button>
          </div>
          <div class="notif-mode-bar">
            <span class="notif-mode-label">Mode</span>
            <div class="notif-mode-toggle" role="group" aria-label="Notification mode">
              <button type="button" class="notif-mode-btn ${currentMode === 'all' ? 'active' : ''}" data-notif-mode="all">All</button>
              <button type="button" class="notif-mode-btn ${currentMode === 'mentions_only' ? 'active' : ''}" data-notif-mode="mentions_only">Mentions only</button>
            </div>
          </div>
          <div class="notif-tabs" role="tablist">
            <button type="button" role="tab" class="notif-tab ${activeTab === 'active' ? 'active' : ''}" data-notif-tab="active">
              Inbox${unreadCount > 0 ? `<span class="notif-tab-badge">${unreadCount}</span>` : ''}
            </button>
            <button type="button" role="tab" class="notif-tab ${activeTab === 'mentions' ? 'active' : ''}" data-notif-tab="mentions">
              Mentions
            </button>
            <button type="button" role="tab" class="notif-tab ${activeTab === 'snoozed' ? 'active' : ''}" data-notif-tab="snoozed">
              Snoozed${snoozedCount > 0 ? `<span class="notif-tab-badge">${snoozedCount}</span>` : ''}
            </button>
          </div>
        </div>
        <div class="notif-list">
          ${
            list.length
              ? list
                  .map((n: ApiData) => {
                    const focus = n.comment_id ? `?comment=${Number(n.comment_id)}` : '';
                    const href = n.issue_key ? `/view/${encodeURIComponent(n.issue_key)}${focus}` : '/';
                    const snoozeOpen = openSnoozeId === n.id;
                    const reasonCls = ['mention', 'assign'].includes(n.reason) ? `reason-${n.reason}` : '';
                    return `
                      <div class="notif-item ${n.is_read ? '' : 'unread'}">
                        <a href="${href}" data-nav="${href}" ${n.is_read ? '' : `data-unread-notif="${n.id}"`} class="notif-item-link">
                          ${avatarHtml(n.sender_name || 'S', n.sender_color || '#4655C4', 'avatar-sm')}
                          <div class="notif-item-body">
                            <div class="notif-item-meta">
                              <span class="notif-sender">${n.via_connector ? 'AI Connector · ' : ''}${esc(n.sender_name || 'System')}</span>
                              <span class="notif-reason-badge ${reasonCls}">${esc(notifReasonLabel(String(n.reason || 'update')))}</span>
                              <span class="notif-time">${esc(formatRelativeTimeJa(n.created_at))}</span>
                            </div>
                            <div class="notif-issue-line">
                              ${n.issue_key ? `<span class="notif-issue-key">${esc(n.issue_key)}</span>` : ''}
                              <span>${esc(n.issue_summary || n.reason)}</span>
                            </div>
                            ${
                              n.is_snoozed && n.snoozed_until
                                ? `<div class="notif-snooze-note">${icon('clock', 12)} Remind at: ${esc(formatDateTime(n.snoozed_until))}</div>`
                                : ''
                            }
                          </div>
                        </a>
                        <div class="notif-item-actions">
                          ${
                            activeTab === 'snoozed' || n.is_snoozed
                              ? `<button type="button" class="notif-action-btn" data-notif-unsnooze="${n.id}">${icon('clock', 12)} Unsnooze</button>`
                              : snoozeOpen
                                ? `<div class="notif-snooze-presets">
                                     <button type="button" class="notif-snooze-preset" data-notif-snooze="${n.id}" data-preset="1h">In 1 hour</button>
                                     <button type="button" class="notif-snooze-preset" data-notif-snooze="${n.id}" data-preset="3h">In 3 hours</button>
                                     <button type="button" class="notif-snooze-preset" data-notif-snooze="${n.id}" data-preset="tomorrow">Tomorrow 9 AM</button>
                                     <button type="button" class="notif-action-btn" data-notif-snooze-cancel="${n.id}">Back</button>
                                   </div>`
                                : `<button type="button" class="notif-action-btn" data-notif-snooze-toggle="${n.id}">${icon('clock', 12)} Snooze</button>`
                          }
                          ${
                            n.issue_key
                              ? `<button type="button" class="notif-action-btn ${n.is_issue_muted ? 'is-muted' : ''}" data-notif-mute-key="${esc(n.issue_key)}" data-muted="${n.is_issue_muted ? '1' : '0'}">${icon('bellOff', 12)} ${n.is_issue_muted ? 'Unmute' : 'Mute issue'}</button>`
                              : ''
                          }
                        </div>
                      </div>
                    `;
                  })
                  .join('')
              : `<div class="dropdown-empty">${esc(emptyLabel)}</div>`
          }
        </div>
      `;

      menu.querySelectorAll<HTMLElement>('[data-unread-notif]').forEach((item) => {
        item.addEventListener('click', () => {
          const id = item.dataset.unreadNotif;
          if (id) void markNotificationRead(id).catch((err: ApiError) => toast(err.message, 'error'));
        });
      });

      const readAllBtn = menu.querySelector<HTMLButtonElement>('#notif-read-all');
      if (readAllBtn) {
        readAllBtn.onclick = async (ev: MouseEvent) => {
          ev.stopPropagation();
          try {
            await markNotificationRead();
            toast('Marked all as read');
            await fetchTab(activeTab);
          } catch (err) {
            toast((err as ApiError).message, 'error');
          }
        };
      }

      menu.querySelectorAll<HTMLButtonElement>('[data-notif-mode]').forEach((btn) => {
        btn.onclick = async (ev: MouseEvent) => {
          ev.stopPropagation();
          const nextMode = btn.dataset.notifMode as 'all' | 'mentions_only';
          if (nextMode === currentMode) return;
          try {
            const res = await api('/api/notifications/preferences', { method: 'PATCH', body: { mode: nextMode } });
            currentMode = res.mode === 'mentions_only' ? 'mentions_only' : 'all';
            latestData.mode = currentMode;
            toast(currentMode === 'mentions_only' ? 'Notification mode set to Mentions only' : 'Notification mode set to All');
            renderPanel();
          } catch (err) {
            toast((err as ApiError).message, 'error');
          }
        };
      });

      menu.querySelectorAll<HTMLButtonElement>('[data-notif-tab]').forEach((btn) => {
        btn.onclick = async (ev: MouseEvent) => {
          ev.stopPropagation();
          const nextTab = btn.dataset.notifTab as 'active' | 'mentions' | 'snoozed';
          openSnoozeId = null;
          await fetchTab(nextTab);
        };
      });

      menu.querySelectorAll<HTMLButtonElement>('[data-notif-snooze-toggle]').forEach((btn) => {
        btn.onclick = (ev: MouseEvent) => {
          ev.stopPropagation();
          openSnoozeId = Number(btn.dataset.notifSnoozeToggle);
          renderPanel();
        };
      });

      menu.querySelectorAll<HTMLButtonElement>('[data-notif-snooze-cancel]').forEach((btn) => {
        btn.onclick = (ev: MouseEvent) => {
          ev.stopPropagation();
          openSnoozeId = null;
          renderPanel();
        };
      });

      menu.querySelectorAll<HTMLButtonElement>('[data-notif-snooze]').forEach((btn) => {
        btn.onclick = async (ev: MouseEvent) => {
          ev.stopPropagation();
          const notifId = btn.dataset.notifSnooze;
          const preset = btn.dataset.preset as '1h' | '3h' | 'tomorrow';
          try {
            await api(`/api/notifications/${notifId}/snooze`, {
              method: 'POST',
              body: { preset, tz: new Date().getTimezoneOffset() },
            });
            openSnoozeId = null;
            const label = preset === '1h' ? '1 hour' : preset === '3h' ? '3 hours' : 'tomorrow at 9 AM';
            toast(`Snoozed until ${label}`);
            await fetchTab(activeTab);
          } catch (err) {
            toast((err as ApiError).message, 'error');
          }
        };
      });

      menu.querySelectorAll<HTMLButtonElement>('[data-notif-unsnooze]').forEach((btn) => {
        btn.onclick = async (ev: MouseEvent) => {
          ev.stopPropagation();
          try {
            await api(`/api/notifications/${btn.dataset.notifUnsnooze}/snooze`, {
              method: 'POST',
              body: { preset: 'clear' },
            });
            toast('Notification unsnoozed');
            await fetchTab(activeTab);
          } catch (err) {
            toast((err as ApiError).message, 'error');
          }
        };
      });

      menu.querySelectorAll<HTMLButtonElement>('[data-notif-mute-key]').forEach((btn) => {
        btn.onclick = async (ev: MouseEvent) => {
          ev.stopPropagation();
          const key = btn.dataset.notifMuteKey!;
          const muted = btn.dataset.muted === '1';
          try {
            await api(`/api/issues/${encodeURIComponent(key)}/mute`, { method: muted ? 'DELETE' : 'POST' });
            toast(muted ? `Unmuted ${key}` : `Muted ${key} (you will only receive @mentions)`);
            await fetchTab(activeTab);
          } catch (err) {
            toast((err as ApiError).message, 'error');
          }
        };
      });
    };

    const fetchTab = async (tab: 'active' | 'mentions' | 'snoozed') => {
      activeTab = tab;
      const order = beginUnreadRequest();
      try {
        const data = await api(`/api/notifications?tab=${encodeURIComponent(tab)}`);
        if (openDropdownId !== 'notif' || !menu.isConnected) return;
        latestData = data;
        currentMode = data.mode === 'mentions_only' ? 'mentions_only' : 'all';
        setUnreadNotifications(Number(data.unreadCount || 0), order);
        refreshCommentCount();
        renderPanel();
      } catch (err) {
        toast((err as ApiError).message, 'error');
      }
    };

    await fetchTab('active');
  };

  appEl.querySelector<HTMLElement>('#link-exit-btn')?.addEventListener('click', () => signOut());

  // Dropdown: User Menu
  appEl.querySelector<HTMLElement>('#nav-user-btn')!.onclick = (e: MouseEvent) => {
    e.stopPropagation();
    const anchor = (e.currentTarget as HTMLElement).parentElement!;
    if (openDropdownId === 'user') {
      closeDropdowns();
      return;
    }
    const menu = mountDropdown(
      'user',
      anchor,
      `
        <div class="dropdown-header"><span>${esc(state.user?.name || '')} (${esc(state.user?.user_id || '')})</span></div>
        <a href="/connect" data-nav="/connect" class="dropdown-item"><span class="dd-icon">${ICONS.link}</span>AI Connector</a>
        <a href="/space-settings?tab=api" data-nav="/space-settings?tab=api" class="dropdown-item"><span class="dd-icon">${ICONS.key}</span>Account Settings & API Keys</a>
        ${
          isSpaceAdmin()
            ? `<a href="/space-settings" data-nav="/space-settings" class="dropdown-item"><span class="dd-icon">${ICONS.settings}</span>Space Settings</a>
        <a href="/org" data-nav="/org" class="dropdown-item"><span class="dd-icon">${ICONS.building}</span>Organization & Security</a>`
            : ''
        }
        ${versionMenu()}
        <div class="dropdown-item" id="logout-btn" style="color:#d9383a;"><span class="dd-icon">${ICONS.logout}</span>Sign out</div>
      `,
      true
    );
    bindVersionMenu(menu);
    menu.querySelector<HTMLElement>('#logout-btn')!.onclick = signOut;
  };

  // Dropdown: 9-dot App Switcher
  appEl.querySelector<HTMLElement>('#nav-apps-btn')!.onclick = (e: MouseEvent) => {
    e.stopPropagation();
    const anchor = (e.currentTarget as HTMLElement).parentElement!;
    if (openDropdownId === 'apps') {
      closeDropdowns();
      return;
    }
    mountDropdown(
      'apps',
      anchor,
      `
        <div class="dropdown-header"><span>Tasklog Suite</span></div>
        <a href="/" data-nav="/" class="dropdown-item"><span class="dd-icon">${ICONS.issues}</span>Tasklog Dashboard</a>
        <a href="/gantt" data-nav="/gantt" class="dropdown-item"><span class="dd-icon">${ICONS.gantt}</span>Cross-Project Gantt Chart</a>
        ${
          isSpaceAdmin()
            ? `<a href="/org" data-nav="/org" class="dropdown-item"><span class="dd-icon">${ICONS.building}</span>Organization (SSO / SCIM / Audit Log)</a>
        <a href="/space-settings" data-nav="/space-settings" class="dropdown-item"><span class="dd-icon">${ICONS.settings}</span>Space Management & Storage</a>`
            : ''
        }
      `,
      true
    );
  };

  return appEl.querySelector<HTMLElement>('#page-content')!;
}

const PROJECT_LOADERS: Record<string, (content: HTMLElement, projKey: string, extra: string | null) => Promise<void>> = {
  home: async (c, k) => (await import('./views/project-home.ts')).renderProjectHome(c, k),
  add: async (c, k) => (await import('./views/issue-form.ts')).renderIssueForm(c, k, null),
  edit: async (c, k, extra) => (await import('./views/issue-form.ts')).renderIssueForm(c, k, extra),
  issues: async (c, k) => (await import('./views/issues.ts')).renderIssuesList(c, k),
  board: async (c, k) => (await import('./views/board.ts')).renderBoard(c, k),
  gantt: async (c, k) => (await import('./views/gantt.ts')).renderGantt(c, k),
  docs: async (c, k) => (await import('./views/documents.ts')).renderDocuments(c, k),
  wiki: async (c, k) => (await import('./views/wiki.ts')).renderWiki(c, k),
  files: async (c, k) => (await import('./views/files.ts')).renderFiles(c, k),
  releases: async (c, k) => (await import('./views/releases.ts')).renderReleases(c, k),
  git: async (c, k) => (await import('./views/git.ts')).renderGit(c, k),
};

const SHARE_TOKEN_RE = /^[a-zA-Z0-9_-]{16,128}$/;

function parsePublicShareToken(): { token: string; kind: 'issue' | 'project' | 'files' } | null {
  const hash = location.hash || '';
  const match = hash.match(/^#\/share\/(?:(project|files)\/)?([^/?#]+)/);
  if (!match) return null;
  try {
    const token = decodeURIComponent(match[2]).trim();
    return SHARE_TOKEN_RE.test(token) ? { token, kind: (match[1] as 'project' | 'files' | undefined) ?? 'issue' } : null;
  } catch {
    return null;
  }
}

async function renderPublicRoute(seq: number): Promise<boolean> {
  if (location.pathname === '/invite') {
    await renderInviteScreen();
    return true;
  }
  if (location.pathname === '/reset-password') {
    renderResetPasswordScreen();
    return true;
  }
  const share = parsePublicShareToken();
  if (share?.kind === 'files') {
    const { renderPublicFileShare } = await import('./views/public-file-share.ts');
    if (seq !== navSeq) return true;
    await renderPublicFileShare(appEl, share.token, () => seq !== navSeq);
    return true;
  }
  if (share?.kind === 'project') {
    const { renderProjectShareEntry } = await import('./views/public-project-share.ts');
    if (seq !== navSeq) return true;
    // Each visit draws into its own element, so a late answer for an earlier link lands outside the page.
    const page = document.createElement('div');
    appEl.replaceChildren(page);
    await renderProjectShareEntry(page, share.token, async (projectKey) => {
      if (seq !== navSeq) return;
      // The session now lives in a cookie, so the token leaves the address bar and the history.
      history.replaceState(null, '', `/projects/${encodeURIComponent(projectKey)}`);
      await bootstrap();
    });
    return true;
  }
  if (share) {
    const { renderPublicShare } = await import('./views/public-share.ts');
    if (seq !== navSeq) return true;
    await renderPublicShare(appEl, share.token);
    return true;
  }
  return false;
}

const RETURN_TO_KEY = 'tasklog_return_to';
const RETURN_TO_RE = /^\/(?:cli-auth(?:\?code=[A-Za-z0-9-]{1,16})?|connect(?:\?[^#\r\n]{1,8192})?)$/;

function takeReturnTo(): string | null {
  try {
    const target = sessionStorage.getItem(RETURN_TO_KEY);
    if (target !== null) sessionStorage.removeItem(RETURN_TO_KEY);
    return target && RETURN_TO_RE.test(target) ? target : null;
  } catch (err) {
    console.error('Failed to read return-to path:', err);
    return null;
  }
}

async function route() {
  const seq = ++navSeq;
  const view = disposeDiagrams;
  const leaving = view?.beforeLeave();
  if (view && leaving) {
    const allow = await leaving;
    if (seq !== navSeq) return;
    if (!allow) {
      history.replaceState(null, '', view.path);
      return;
    }
  }
  disposeDiagrams?.();
  disposeDiagrams = undefined;
  closeDropdowns();
  closeCommandPalette();
  if (mfaSetupRequired) {
    // Navigating while enrolment is on screen must not start it over with a new secret.
    if (!appEl.querySelector('#forced-mfa-enrolment')) await renderForcedMfaSetup();
    return;
  }
  if (await renderPublicRoute(seq)) {
    return;
  }
  if (!state.user) {
    const target = location.pathname + location.search;
    if (RETURN_TO_RE.test(target)) {
      try {
        sessionStorage.setItem(RETURN_TO_KEY, target);
      } catch (err) {
        console.error('Failed to save return-to path:', err);
      }
    }
    await renderAuthScreen();
    return;
  }
  if (location.pathname === '/') {
    const target = takeReturnTo();
    if (target) {
      // Reload the authorization page so its referrer and cache headers apply.
      location.replace(target);
      return;
    }
  }
  if (location.pathname === '/connect' && !state.user.link) {
    takeReturnTo();
    const { renderConnector } = await import('./views/connector.ts');
    if (seq !== navSeq) return;
    await renderConnector(appEl, () => seq === navSeq);
    return;
  }
  if (location.pathname === '/cli-auth') {
    takeReturnTo();
    const { renderCliAuth } = await import('./views/cli-auth.ts');
    if (seq !== navSeq) return;
    await renderCliAuth(appEl, () => seq === navSeq);
    return;
  }

  const linkKey = state.user.link?.project_key;
  const linkSections = 'home|issues|board|gantt|docs|wiki|files';
  if (linkKey && !new RegExp(`^(/projects/${linkKey}(/(${linkSections})(/|$)|/?$)|/view/${linkKey}-\\d+$)`).test(location.pathname)) {
    history.replaceState(null, '', `/projects/${linkKey}`);
  }
  const path = location.pathname;
  const sp = new URLSearchParams(location.search);

  try {
    // 1. Dashboard
    if (path === '/' || path === '/dashboard') {
      state.currentProject = null;
      state.projectMeta = null;
      const { renderDashboard } = await import('./views/dashboard.ts');
      if (seq !== navSeq) return;
      const content = buildShell(null, null);
      await renderDashboard(content);
      if (seq !== navSeq) return;
      if (isSpaceAdmin() && state.pendingUsers) {
        content.insertAdjacentHTML(
          'afterbegin',
          `<div class="approval-banner">${state.pendingUsers} user${state.pendingUsers === 1 ? ' is' : 's are'} waiting for approval. <a href="/org?section=users" data-nav="/org?section=users">Review in Organization settings</a></div>`
        );
      }
      return;
    }

    // 2. Cross-project Gantt
    if (path === '/gantt') {
      state.currentProject = null;
      state.projectMeta = null;
      const [projRes, { renderGantt }] = await Promise.all([
        state.projects.length === 0 ? api('/api/projects') : Promise.resolve(null),
        import('./views/gantt.ts'),
      ]);
      if (seq !== navSeq) return;
      if (projRes) state.projects = projRes.projects || [];
      const content = buildShell(null, null, { spaceSubnav: 'gantt' });
      await renderGantt(content, null);
      return;
    }

    const diagramMatch = path.match(/^\/diagrams(?:\/([A-Za-z0-9_-]+)(\/edit)?)?$/);
    if (diagramMatch) {
      state.currentProject = null;
      state.projectMeta = null;
      const content = buildShell(null, null);
      if (!diagramsEnabled) {
        content.innerHTML = forbiddenHtml('Diagrams are not available in this environment.');
        return;
      }
      const { renderDiagrams } = await import('./views/diagrams.ts');
      if (seq !== navSeq) return;
      disposeDiagrams = renderDiagrams(content, {
        id: diagramMatch[1],
        edit: Boolean(diagramMatch[2]),
        realtime: diagramsRealtime,
      });
      return;
    }

    // 3. Space Settings
    if (path === '/space-settings') {
      state.currentProject = null;
      state.projectMeta = null;
      const { renderSpaceSettings } = await import('./views/settings.ts');
      if (seq !== navSeq) return;
      const content = buildShell(null, null, { spaceSubnav: sp.get('tab') === 'users' ? 'members' : 'space-settings', flush: true });
      await renderSpaceSettings(content, sp.get('tab') || 'space');
      return;
    }

    // 3b. Organization Settings
    if (path === '/org' || path === '/org-settings') {
      state.currentProject = null;
      state.projectMeta = null;
      const content = buildShell(null, null, { spaceSubnav: 'org' });
      if (!isSpaceAdmin()) {
        content.innerHTML = forbiddenHtml('Organization settings are available only to space admins.');
        return;
      }
      const { renderOrgSettings } = await import('./views/org-settings.ts');
      if (seq !== navSeq) return;
      await renderOrgSettings(content, sp.get('section') || 'profile');
      return;
    }

    // 4. Cross-project issue search
    if (path === '/search') {
      state.currentProject = null;
      state.projectMeta = null;
      const { renderIssueSearch } = await import('./views/search.ts');
      if (seq !== navSeq) return;
      const content = buildShell(null, null, { spaceSubnav: 'search' });
      await renderIssueSearch(content);
      return;
    }

    // 5. Issue Detail (/view/:issueKey)
    const viewMatch = path.match(/^\/view\/([^/]+)$/);
    if (viewMatch) {
      const issueKey = decodeURIComponent(viewMatch[1]);
      const projKey = issueKey.split('-')[0];
      const [meta, { renderIssueDetail }] = await Promise.all([
        api(`/api/projects/${encodeURIComponent(projKey)}`),
        import('./views/issue-detail.ts'),
      ]);
      if (seq !== navSeq) return;
      state.projectMeta = meta;
      state.currentProject = meta.project;
      const content = buildShell(meta, 'issues');
      await renderIssueDetail(content, issueKey, Number(sp.get('comment')));
      return;
    }

    // 6. Project Routes (/projects/:key/...)
    const projMatch = path.match(/^\/projects\/([^/]+)(?:\/([^/]+)(?:\/([^/]+))?)?$/);
    if (projMatch) {
      const projKey = decodeURIComponent(projMatch[1]);
      const section = projMatch[2] || 'home';
      const extra = projMatch[3] ? decodeURIComponent(projMatch[3]) : null;
      const meta = await api(`/api/projects/${encodeURIComponent(projKey)}`);
      if (seq !== navSeq) return;
      state.projectMeta = meta;
      state.currentProject = meta.project;

      const sidebarMap: Record<string, string> = {
        home: 'home',
        add: 'add',
        edit: 'issues',
        issues: 'issues',
        board: 'board',
        gantt: 'gantt',
        docs: 'docs',
        diagrams: 'diagrams',
        wiki: 'wiki',
        files: 'files',
        git: 'git',
        releases: 'releases',
        settings: 'settings',
      };
      const content = buildShell(meta, sidebarMap[section] || 'home', { flush: section === 'settings' });

      const disabledFeature = { gantt: 'chart', wiki: 'wiki', files: 'files', git: 'git' }[section];
      if (section === 'diagrams') {
        if (!diagramsEnabled) {
          content.innerHTML = forbiddenHtml('Diagrams are not available in this environment.');
          return;
        }
        const { renderDiagrams } = await import('./views/diagrams.ts');
        if (seq !== navSeq) return;
        disposeDiagrams = renderDiagrams(content, {
          project: { key: projKey, id: Number(meta.project.id), name: String(meta.project.name) },
          realtime: diagramsRealtime,
        });
      } else if (disabledFeature && meta.project[`${disabledFeature}_enabled`] === 0) {
        content.innerHTML = forbiddenHtml('This feature is disabled in project settings.');
      } else if (section === 'settings' && !canManageProject(meta.project)) {
        content.innerHTML = forbiddenHtml('Only project admins can change project settings.');
      } else if (section === 'settings') {
        const { renderProjectSettings } = await import('./views/settings.ts');
        if (seq !== navSeq) return;
        await renderProjectSettings(
          content,
          projKey,
          meta.project.id,
          async () => {
            const refreshed = await api(`/api/projects/${encodeURIComponent(projKey)}`);
            state.projectMeta = refreshed;
            state.currentProject = refreshed.project;
            const shell = document.querySelector('.app-shell');
            if (shell && refreshed.project?.theme) {
              shell.setAttribute('data-project-theme', refreshed.project.theme);
            }
          },
          sp.get('tab') || 'general'
        );
      } else {
        const effective = section === 'edit' && !extra ? 'home' : section in PROJECT_LOADERS ? section : 'home';
        await PROJECT_LOADERS[effective](content, projKey, extra);
      }
      return;
    }

    navigate('/');
  } catch (err) {
    if (seq !== navSeq) return;
    const content = appEl.querySelector<HTMLElement>('#page-content') || appEl;
    if (recoverRouteAsset(err, content)) return;
    toast((err as ApiError).message || 'Failed to load page', 'error');
    content.innerHTML = `<div class="card"><div class="empty-state">${esc((err as ApiError).message)}</div></div>`;
  }
}

async function bootstrap() {
  if (parsePublicShareToken()) {
    await route();
    return;
  }
  try {
    const me = await api('/api/bootstrap');
    state.space = me.space;
    state.user = me.user;
    state.serverBuild = me.build ?? null;
    diagramsEnabled = me.diagramsEnabled === true;
    state.diagramsEnabled = diagramsEnabled && !state.user?.link;
    diagramsRealtime = me.diagramsRealtime === true;
    state.canUpdate = !!me.canUpdate;
    state.needsSetup = me.needsSetup;
    state.ssoEnabled = !!me.ssoEnabled;
    state.ssoProviderName = me.ssoProviderName || 'SSO';
    resetUnreadNotifications(me.unreadNotifications || 0);
    state.pendingUsers = me.pendingUsers || 0;
    document.body.dataset.ai = me.aiAvailable && !me.user?.link ? 'on' : 'off';
    passwordMinLength = me.passwordMinLength || 8;
    mfaSetupRequired = !!me.mfaSetupRequired;
    ssoEnforced = !!me.ssoEnforced;
    passwordResetByMail = !!me.passwordResetByMail;
    setupTokenRequired = !!me.setupTokenRequired;
    document.body.toggleAttribute('data-share-link', !!state.user?.link);
    if (state.user && !state.user.link && !mfaSetupRequired) {
      const projRes = await api('/api/projects');
      state.projects = projRes.projects || [];
    }
  } catch (err) {
    toast((err as ApiError).message, 'error');
  }
  await route();
}

// Global SPA link interception + image lightbox
// An API call a handler does not catch, such as a save the server refuses with 403, still tells the user why.
window.addEventListener('unhandledrejection', (e: PromiseRejectionEvent) => {
  const err = e.reason as Partial<ApiError> | undefined;
  if (typeof err?.status !== 'number') return;
  e.preventDefault();
  if (err.code === 'MFA_SETUP_REQUIRED') {
    void bootstrap();
    return;
  }
  toast(err.message || 'Request failed. Please try again.', 'error');
});

document.addEventListener('click', (e: MouseEvent) => {
  const lb = (e.target as HTMLElement).closest<HTMLElement>('[data-lightbox-src]');
  if (lb) {
    e.preventDefault();
    openImageLightbox(lb.dataset.lightboxSrc, lb.dataset.lightboxTitle || '');
    return;
  }
  const mdImg = (e.target as HTMLElement).closest<HTMLImageElement>('.md-body img');
  if (mdImg && mdImg.src) {
    e.preventDefault();
    openImageLightbox(mdImg.src, mdImg.alt || '');
    return;
  }
  const link = (e.target as HTMLElement).closest<HTMLElement>('a[data-nav]');
  if (link && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) {
    e.preventDefault();
    navigate(link.dataset.nav!);
    return;
  }
  if (!(e.target as HTMLElement).closest('.dropdown-menu')) {
    closeDropdowns();
  }
});

// Global IME composition guard prevents Safari post-compositionend Enter from submitting forms prematurely.
attachImeGuard(document);

// Keyboard Shortcuts (Cmd/Ctrl+K, /, p, c, ?)
document.addEventListener('keydown', (e: KeyboardEvent) => {
  if (!state.user || parsePublicShareToken() || isImeComposing(e)) return;
  if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    openCommandPalette();
    return;
  }
  const tag = ((e.target as HTMLElement).tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select' || (e.target as HTMLElement).isContentEditable) return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;

  if (e.key === '/') {
    e.preventDefault();
    document.getElementById('global-search-input')?.focus();
  } else if (state.user.link) {
    return;
  } else if (e.key === 'p') {
    e.preventDefault();
    document.getElementById('nav-projects-btn')?.click();
  } else if (e.key === 'c' && state.currentProject) {
    e.preventDefault();
    navigate(`/projects/${state.currentProject.project_key}/add`);
  } else if (e.key === '?') {
    e.preventDefault();
    openHelpShortcutsModal();
  }
});

async function refreshBellCount() {
  const order = beginUnreadRequest();
  try {
    const data = await api('/api/notifications?tab=active');
    setUnreadNotifications(Number(data.unreadCount || 0), order);
  } catch (err) {
    console.warn('Could not refresh unread notification count', (err as ApiError).status);
  }
}

async function markNotificationRead(id?: string) {
  const previous = state.unreadNotifications;
  const order = beginUnreadRequest();
  setUnreadNotifications(id ? previous - 1 : 0, order);
  try {
    await api(id ? `/api/notifications/${id}/read` : '/api/notifications/read-all', { method: 'POST' });
  } catch (err) {
    setUnreadNotifications(previous, order);
    throw err;
  } finally {
    // Navigation may replace the inbox trigger before the acknowledgement arrives.
    if (isCurrentUnreadSession(order)) {
      const trigger = document.getElementById('comment-inbox-trigger');
      if (trigger) trigger.dispatchEvent(new Event('refresh'));
      else void refreshBellCount();
    }
  }
}

function refreshCommentCount() {
  if (!document.querySelector('dialog.comment-inbox[open]')) {
    document.getElementById('comment-inbox-trigger')?.dispatchEvent(new Event('refresh'));
  }
}

window.addEventListener('focus', refreshCommentCount);
window.addEventListener('popstate', route);
window.addEventListener('hashchange', route);
window.addEventListener('tasklog:navigate', route);

void bootstrap();
