import { api, bindSelectOnClick, state, esc, refreshView, toast, navigate, formatDateTime, ICONS } from '../api.ts';
import type { ApiData } from '../api.ts';
import '../css/email.css';
import '../css/org.css';
import { showUpdates } from '../updates.ts';
import { workersAiModels } from '../../spec/workers-ai.ts';

const PROVIDER_LABELS: Record<string, string> = {
  'dev-inbox': 'Local Inbox (Dev Server)',
  'cloudflare-email': 'Cloudflare Email Service',
  'void-platform': 'Void Platform',
  resend: 'Resend',
};

function toggleSwitch(name: string, checked: unknown, label: string, hint = '') {
  return `
    <div class="toggle-row">
      <div>
        <div style="font-weight:600;color:#222;">${esc(label)}</div>
        ${hint ? `<div class="text-xs text-muted">${esc(hint)}</div>` : ''}
      </div>
      <label class="toggle-switch">
        <input type="checkbox" name="${esc(name)}" ${checked ? 'checked' : ''} />
        <span class="toggle-slider"></span>
      </label>
    </div>
  `;
}

export async function renderOrgSettings(container: HTMLElement, initialSection = 'access') {
  const navItems = [
    { id: 'access', label: 'Access Control' },
    { id: 'sso', label: 'Single Sign-On' },
    { id: 'users', label: 'Users' },
    { id: 'provisioning', label: 'Provisioning' },
    { id: 'audit', label: 'Audit Log' },
    { id: 'email', label: 'Email Security' },
    { id: 'ai', label: 'AI Assistant' },
    ...(state.canUpdate ? [{ id: 'updates', label: 'Version & Updates' }] : []),
  ];
  let section = navItems.some((n) => n.id === initialSection) ? initialSection : 'access';

  async function saveOrgPatch(payload: Record<string, unknown>) {
    try {
      const res = await api('/api/org', { method: 'PATCH', body: payload });
      toast('Organization settings saved');
      return res.org;
    } catch (err) {
      toast((err as Error).message, 'error');
      return null;
    }
  }

  async function load() {
    const [orgRes, spaceRes, usersRes, pendingRes, invitedRes, suspendedRes, emailStatus] = await Promise.all([
      api('/api/org'),
      section === 'access' ? api('/api/space') : Promise.resolve({ space: state.space }),
      section === 'users' ? api('/api/users') : Promise.resolve({ users: [] }),
      api('/api/users?status=pending'),
      section === 'users' ? api('/api/users?status=invited') : Promise.resolve({ users: [] }),
      section === 'users' ? api('/api/users?status=suspended') : Promise.resolve({ users: [] }),
      section === 'email' ? api('/api/org/email-status') : Promise.resolve(null),
    ]);
    const org = orgRes.org;
    const space = spaceRes.space;
    const users = usersRes.users || [];
    const pendingUsers = pendingRes.users || [];
    const invitedUsers = invitedRes.users || [];
    const suspendedUsers = suspendedRes.users || [];
    state.pendingUsers = pendingUsers.length;

    let contentHtml = '';

    if (section === 'access') {
      contentHtml = `
        <h2 class="org-section-title">Access Control</h2>
        <form id="org-access-form" class="card">
          <div class="card-header"><span>Access Control and Password Policy</span></div>
          <div class="card-body">
            ${toggleSwitch('ip_restriction_enabled', org.ip_restriction_enabled, 'Enable IP address restriction', 'Block sign-in and API access from IP addresses not in the allowlist')}
            <div class="form-group mt-2">
              <label class="form-label">Allowed IP Addresses / CIDR (one per line, IPv4/IPv6)</label>
              <textarea class="form-control" name="allowed_ips" style="min-height:80px;font-family:monospace;" placeholder="203.0.113.0/24&#10;198.51.100.42&#10;2001:db8::/32">${esc((org.allowed_ips || []).join('\n'))}</textarea>
              <div class="text-xs text-muted mt-2">Your current IP: <code>${esc(orgRes.client_ip || '')}</code>. You cannot save an allowlist that excludes your current IP.</div>
            </div>
            ${toggleSwitch('require_mfa', org.require_mfa, 'Require Two-Factor Authentication (2FA) for all members', 'Members without 2FA configured cannot use Tasklog until setup is complete (SSO sign-in and API keys are exempt)')}
            ${toggleSwitch('allow_signup', space.allow_signup, 'Allow self-service account signup', 'When disabled, only admin invitations or SCIM provisioning are allowed')}
            <div class="flex gap-3 mt-3" style="flex-wrap:wrap;">
              <div class="form-group" style="width:200px;">
                <label class="form-label">Minimum Password Length</label>
                <input class="form-control" type="number" min="6" max="32" name="password_min_length" value="${org.password_min_length || 8}" />
              </div>
              <div class="form-group" style="width:200px;">
                <label class="form-label">Session Timeout (days)</label>
                <input class="form-control" type="number" min="1" max="365" name="session_timeout_days" value="${org.session_timeout_days || 30}" />
              </div>
            </div>
            <button type="submit" class="btn btn-primary btn-sm">Save Access Settings</button>
          </div>
        </form>
      `;
    } else if (section === 'sso') {
      contentHtml = `
        <h2 class="org-section-title">Single Sign-On</h2>
        <form id="org-sso-form" class="card">
          <div class="card-header"><span>OpenID Connect (SSO)</span></div>
          <div class="card-body">
            ${toggleSwitch('sso_enabled', org.sso_enabled, 'Enable Single Sign-On (SSO)', 'Show an IdP sign-in button on the login screen. Only active accounts matching a verified email from the IdP can sign in.')}
            ${toggleSwitch('sso_enforce', org.sso_enforce, 'Enforce SSO sign-in (non-admins)', 'Non-admin users can no longer sign in with a password. Admins can still use password sign-in as a fallback for IdP outages.')}
            <div class="auth-hint mt-3 mb-3">
              <div><strong>Redirect URI (register with your IdP):</strong> <code>${esc(location.origin)}/api/auth/sso/callback</code></div>
              <div class="text-xs text-muted mt-2">Uses the Authorization Code flow with PKCE and nonce. Scopes: openid email profile.</div>
            </div>
            <div class="form-group">
              <label class="form-label">IdP Provider Name (shown on login button)</label>
              <input class="form-control" name="sso_provider_name" value="${esc(org.sso_provider_name)}" placeholder="e.g., Google Workspace / Okta / Entra ID" />
            </div>
            <div class="form-group">
              <label class="form-label">Issuer (must match the ID token iss claim) *</label>
              <input class="form-control" name="sso_issuer" value="${esc(org.sso_issuer)}" placeholder="https://accounts.google.com" />
            </div>
            <div class="form-group">
              <label class="form-label">Authorization Endpoint *</label>
              <input class="form-control" name="sso_login_url" value="${esc(org.sso_login_url)}" placeholder="https://accounts.google.com/o/oauth2/v2/auth" />
            </div>
            <div class="flex gap-3" style="flex-wrap:wrap;">
              <div class="form-group" style="flex:1;min-width:220px;">
                <label class="form-label">Token Endpoint *</label>
                <input class="form-control" name="sso_token_url" value="${esc(org.sso_token_url)}" placeholder="https://oauth2.googleapis.com/token" />
              </div>
              <div class="form-group" style="flex:1;min-width:220px;">
                <label class="form-label">UserInfo Endpoint (only if ID token omits email)</label>
                <input class="form-control" name="sso_userinfo_url" value="${esc(org.sso_userinfo_url)}" placeholder="https://openidconnect.googleapis.com/v1/userinfo" />
              </div>
            </div>
            <div class="flex gap-3" style="flex-wrap:wrap;">
              <div class="form-group" style="flex:1;min-width:200px;">
                <label class="form-label">Client ID *</label>
                <input class="form-control" name="sso_client_id" value="${esc(org.sso_client_id)}" placeholder="client_id..." />
              </div>
              <div class="form-group" style="flex:1;min-width:200px;">
                <label class="form-label">Client Secret ${org.has_sso_client_secret ? '(Configured)' : ''}</label>
                <input class="form-control" name="sso_client_secret" type="password" placeholder="${org.has_sso_client_secret ? 'Enter only to change' : 'client_secret...'}" />
              </div>
            </div>
            <button type="submit" class="btn btn-primary btn-sm">Save SSO Settings</button>
          </div>
        </form>
      `;
    } else if (section === 'users') {
      const queueCard = (
        title: string,
        desc: string,
        list: ApiData[],
        extraCol: string,
        actionWidth: string,
        renderRow: (u: ApiData) => string
      ) =>
        list.length
          ? `<div class="card mb-3">
              <div class="card-header"><span>${esc(title)} (${list.length})</span></div>
              <div class="card-body">
                <p class="text-xs text-muted mb-3">${esc(desc)}</p>
                <table class="data-table">
                  <thead><tr><th>Name</th><th>User ID</th><th>Email</th>${extraCol}<th style="width:${actionWidth};">Actions</th></tr></thead>
                  <tbody>
                    ${list
                      .map(
                        (u: ApiData) => `
                      <tr>
                        <td><strong>${esc(u.name)}</strong></td>
                        <td>@${esc(u.user_id)}</td>
                        <td class="text-muted">${esc(u.email)}</td>
                        ${renderRow(u)}
                      </tr>`
                      )
                      .join('')}
                  </tbody>
                </table>
              </div>
            </div>`
          : '';
      contentHtml = `
        <h2 class="org-section-title">Users (${users.length})</h2>
        ${queueCard(
          'Pending Approval',
          'Self-registered users cannot sign in until approved.',
          pendingUsers,
          '<th>Registered</th>',
          '140px',
          (u) => `<td class="text-muted">${esc(formatDateTime(u.created_at))}</td>
            <td class="flex gap-2">
              <button type="button" class="btn btn-primary btn-xs" data-approve-user="${u.id}">Approve</button>
              <button type="button" class="btn btn-xs" data-reject-user="${u.id}" style="color:#D9534F;">Reject</button>
            </td>`
        )}
        ${queueCard(
          'Invited Users',
          'Issuing an invite link sends it to their email and copies the same link. They can sign in after setting a password via the link. Links expire in 7 days, and reissuing invalidates the previous link.',
          invitedUsers,
          '',
          '220px',
          (u) => `<td class="flex gap-2">
            <button type="button" class="btn btn-primary btn-xs" data-invite-user="${u.id}">Send & Copy Invite Link</button>
            <button type="button" class="btn btn-xs" data-del-user="${u.id}" style="color:#D9534F;">Delete</button>
          </td>`
        )}
        ${queueCard(
          'Suspended Users',
          'These users were deactivated by the IdP via SCIM. They cannot sign in or use API keys. Re-enable them in the IdP or unsuspend them here.',
          suspendedUsers,
          '',
          '160px',
          (u) => `<td class="flex gap-2">
            <button type="button" class="btn btn-primary btn-xs" data-resume-user="${u.id}">Unsuspend</button>
            <button type="button" class="btn btn-xs" data-del-user="${u.id}" style="color:#D9534F;">Delete</button>
          </td>`
        )}
        <div class="card">
          <div class="card-header"><span>Organization Members</span></div>
          <div class="card-body">
            <form id="org-invite-form" class="flex gap-2 mb-3" style="flex-wrap:wrap;">
              <input class="form-control" name="name" placeholder="Name" required style="max-width:150px;" />
              <input class="form-control" name="email" type="email" placeholder="Email address" required style="max-width:210px;" />
              <input class="form-control" name="password" type="password" placeholder="Initial password" required style="max-width:140px;" />
              <select class="form-control" name="role" style="width:120px;">
                <option value="member">Member</option>
                <option value="admin">Admin</option>
                <option value="guest">Guest</option>
              </select>
              <button type="submit" class="btn btn-primary btn-sm">+ Add User</button>
            </form>
            <table class="data-table">
              <thead><tr><th>Name</th><th>User ID</th><th>Email</th><th>Role</th><th style="width:150px;">2FA</th><th style="width:80px;">Actions</th></tr></thead>
              <tbody>
                ${users
                  .map(
                    (u: ApiData) => `
                  <tr>
                    <td><strong>${esc(u.name)}</strong></td>
                    <td>@${esc(u.user_id)}</td>
                    <td class="text-muted">${esc(u.email)}</td>
                    <td>
                      <select class="form-control" data-user-role="${u.id}" ${u.id === state.user.id ? 'disabled title="You cannot change your own role"' : ''} style="width:110px;padding:3px 26px 3px 6px;">
                        <option value="admin" ${u.role === 'admin' ? 'selected' : ''}>Admin</option>
                        <option value="member" ${u.role === 'member' ? 'selected' : ''}>Member</option>
                        <option value="guest" ${u.role === 'guest' ? 'selected' : ''}>Guest</option>
                      </select>
                    </td>
                    <td>${
                      u.two_step
                        ? `Enabled${u.id !== state.user.id ? ` <button type="button" class="btn btn-xs" data-reset-mfa="${u.id}" data-user-name="${esc(u.name)}">Reset</button>` : ''}`
                        : '<span class="text-muted">Not set</span>'
                    }</td>
                    <td>${u.id !== state.user.id ? `<button class="btn btn-xs" data-del-user="${u.id}" style="color:#D9534F;">Delete</button>` : '<span class="text-xs text-muted">You</span>'}</td>
                  </tr>
                `
                  )
                  .join('')}
              </tbody>
            </table>
          </div>
        </div>
      `;
    } else if (section === 'provisioning') {
      const scimUrl = `${location.origin}/api/scim/v2`;
      contentHtml = `
        <h2 class="org-section-title">Provisioning (SCIM 2.0)</h2>
        <div class="card">
          <div class="card-header"><span>User Provisioning Settings</span></div>
          <div class="card-body">
            <form id="org-scim-form">
              ${toggleSwitch('scim_enabled', org.scim_enabled, 'Enable SCIM 2.0 user provisioning', 'Sync user creation, updates, deactivation, and deletion from Okta, Microsoft Entra ID, and similar IdPs')}
              <div class="auth-hint mt-3">
                <div>Map the IdP userName attribute to the email address. Tasklog identifies users by email address.</div>
                <div class="mt-2">Supported operations: <code>GET /Users</code> (<code>filter=userName eq "..."</code>), <code>GET /Users/{id}</code>, <code>POST /Users</code>, <code>PUT</code> / <code>PATCH /Users/{id}</code>, <code>DELETE /Users/{id}</code></div>
                <div class="mt-2">Setting <code>active: false</code> revokes the user's sessions and blocks sign-in and API keys. Users created via SCIM sign in with SSO.</div>
              </div>
              <div class="form-group mt-3">
                <label class="form-label">SCIM Base URL</label>
                <input class="form-control" readonly value="${esc(scimUrl)}" data-select-on-click style="font-family:monospace;" />
              </div>
              <div class="form-group">
                <label class="form-label">SCIM Bearer Token</label>
                <div class="flex gap-2 items-center">
                  <input class="form-control" id="scim-token-display" readonly value="${org.has_scim_token ? esc(org.scim_token_prefix) : 'Not issued'}" style="max-width:320px;font-family:monospace;" />
                  <button type="button" class="btn btn-primary btn-sm" id="gen-scim-token-btn">Issue / Reissue Token</button>
                </div>
                <div class="text-xs text-muted mt-2">Issuing a token enables SCIM and invalidates the previous token. The token is shown only once on this screen.</div>
              </div>
              <button type="submit" class="btn btn-sm">Save Setting</button>
            </form>
          </div>
        </div>
      `;
    } else if (section === 'audit') {
      contentHtml = `
        <h2 class="org-section-title">Audit Log</h2>
        <div id="org-audit-root"><div class="empty-state">Loading...</div></div>
      `;
    } else if (section === 'email') {
      const { transport, preview } = emailStatus;
      const restricted = !!org.email_restrict_content;
      contentHtml = `
        <h2 class="org-section-title">Email Notifications &amp; Security</h2>
        <div class="card mb-3">
          <div class="card-header"><span>Delivery Status</span></div>
          <div class="card-body">
            <div class="email-status ${transport.ready ? 'is-ready' : 'is-blocked'}">
              <strong>${transport.ready ? 'Email delivery is ready' : 'Email delivery is unavailable'}</strong>
              ${transport.provider ? `<span class="email-status-provider">${esc(PROVIDER_LABELS[transport.provider] || transport.provider)}</span>` : ''}
            </div>
            <p class="text-sm" style="margin:8px 0 12px;">${esc(transport.ready ? transport.summary : transport.problem)}</p>
            <button type="button" class="btn btn-sm" id="send-test-email-btn">${ICONS.send} Send test email to me (${esc(state.user?.email || '')})</button>
          </div>
        </div>
        <form id="org-email-form" class="card">
          <div class="card-header"><span>Provider &amp; Data Protection</span></div>
          <div class="card-body">
            <div class="flex gap-3 mb-3" style="flex-wrap:wrap;">
              <div class="form-group" style="flex:1;min-width:200px;">
                <label class="form-label">Email Provider</label>
                <select class="form-control" name="email_provider">
                  <option value="cloudflare" ${org.email_provider !== 'resend' ? 'selected' : ''}>Cloudflare Email (email.from in void.config.ts; local inbox in dev)</option>
                  <option value="resend" ${org.email_provider === 'resend' ? 'selected' : ''}>Resend HTTP API</option>
                </select>
              </div>
              <div class="form-group" style="flex:1;min-width:220px;">
                <label class="form-label">Resend API Key ${org.has_resend_api_key ? '(Configured)' : '(for Resend)'}</label>
                <input class="form-control" name="resend_api_key" type="password" autocomplete="off" placeholder="${org.has_resend_api_key ? 'Enter only to change' : 're_...'}" />
              </div>
              <div class="form-group" style="flex:1;min-width:220px;">
                <label class="form-label">Resend From Address</label>
                <input class="form-control" name="resend_from" value="${esc(org.resend_from || '')}" placeholder="Tasklog &lt;noreply@mail.example.com&gt;" />
              </div>
            </div>
            ${toggleSwitch('email_restrict_content', org.email_restrict_content, 'Restrict notification email content to minimum', 'When enabled, issue summaries, descriptions, changes, and comments are omitted regardless of the two settings below. Only the issue key and link are sent.')}
            ${toggleSwitch('email_hide_issue_body', org.email_hide_issue_body, 'Exclude issue summary and description from emails', 'Email subjects will only include the issue key and action.')}
            ${toggleSwitch('email_hide_comment_body', org.email_hide_comment_body, 'Exclude comment bodies from emails')}
            <div class="form-group mt-3">
              <label class="form-label">Allowed Recipient Domains (one exact domain per line; blank for unrestricted)</label>
              <textarea class="form-control" name="email_allowed_domains" style="min-height:70px;font-family:monospace;" placeholder="example.co.jp&#10;partner.co.jp">${esc((org.email_allowed_domains || []).join('\n'))}</textarea>
              <div class="text-xs text-muted mt-1">No emails (including notifications, invites, and account notices) are sent to addresses outside these domains.</div>
            </div>
            <div class="email-preview mb-3">
              <div class="text-xs text-muted">Preview of an issue comment notification with your saved settings${restricted ? ' (Content restricted)' : ''}.</div>
              <pre><strong>Subject: ${esc(preview.subject)}</strong>\n\n${esc(preview.text)}</pre>
            </div>
            <button type="submit" class="btn btn-primary btn-sm">Save Email Settings</button>
          </div>
        </form>
      `;
    } else if (section === 'ai') {
      const isOpenAi = org.ai_provider === 'openai';
      const defaultModel =
        workersAiModels.find((entry) => entry.id === orgRes.default_workers_ai_model)?.name ?? orgRes.default_workers_ai_model;
      contentHtml = `
        <h2 class="org-section-title">AI Assistant</h2>
        <form id="org-ai-form" class="card">
          <div class="card-header"><span style="display:inline-flex;align-items:center;gap:6px;">${ICONS.sparkle} AI Assistant Settings</span></div>
          <div class="card-body">
            ${toggleSwitch('ai_enabled', org.ai_enabled, 'Enable AI Assistant', 'Enables AI issue summaries, AI reviews, AI chat, and AI diagram generation. When disabled, these features are hidden from the UI.')}
            <div class="auth-hint mt-3">Status: <strong>${orgRes.ai_available ? 'Available' : 'Unavailable'}</strong>${
              orgRes.ai_available || !org.ai_enabled
                ? ''
                : isOpenAi
                  ? ' (Please configure an API key)'
                  : ' (Workers AI only runs when deployed on Cloudflare)'
            }</div>
            <div class="form-group mt-3" style="max-width:420px;">
              <label class="form-label" for="org-ai-provider">AI Provider</label>
              <select class="form-control" name="ai_provider" id="org-ai-provider">
                <option value="cloudflare" ${isOpenAi ? '' : 'selected'}>Cloudflare Workers AI (AI binding)</option>
                <option value="openai" ${isOpenAi ? 'selected' : ''}>OpenAI-compatible Chat Completions API</option>
              </select>
            </div>
            <div data-ai-cloudflare ${isOpenAi ? 'hidden' : ''}>
              <div class="form-group" style="max-width:420px;">
                <label class="form-label" for="workers-ai-model">Workers AI Model</label>
                <select class="form-control" name="workers_ai_model" id="workers-ai-model" aria-describedby="workers-ai-price workers-ai-help">
                  <option value="">Environment default (${esc(defaultModel)})</option>
                  ${workersAiModels.map(({ id, name }) => `<option value="${esc(id)}" ${org.workers_ai_model === id ? 'selected' : ''}>${esc(name)}</option>`).join('')}
                </select>
              </div>
              <p class="text-sm" id="workers-ai-price" aria-live="polite"></p>
              <p class="text-xs text-muted" id="workers-ai-help">Applies to chat, diagrams, issue summaries, and reviews in this space.<br>
                <a href="https://developers.cloudflare.com/workers-ai/platform/pricing/" target="_blank" rel="noopener noreferrer">Check latest Cloudflare pricing</a>
              </p>
            </div>
            <div data-ai-openai ${isOpenAi ? '' : 'hidden'}>
              <div class="form-group">
                <label class="form-label">Endpoint URL (blank for OpenAI)</label>
                <input class="form-control" name="ai_api_url" value="${esc(org.ai_api_url)}" placeholder="https://api.openai.com/v1/chat/completions" />
                <div class="text-xs text-muted mt-2">Uses the Chat Completions format (<code>POST {model, messages}</code> with Bearer auth). OpenAI-compatible endpoints such as Gemini or Cloudflare AI Gateway are also supported.</div>
              </div>
              <div class="flex gap-3" style="flex-wrap:wrap;">
                <div class="form-group" style="flex:1;min-width:180px;">
                  <label class="form-label">Model Name</label>
                  <input class="form-control" name="ai_model" value="${esc(org.ai_model || 'gpt-4o-mini')}" />
                </div>
                <div class="form-group" style="flex:1;min-width:180px;">
                  <label class="form-label">API Key (${org.has_ai_api_key ? 'Configured' : 'Not set'})</label>
                  <input class="form-control" type="password" name="ai_api_key" placeholder="${org.has_ai_api_key ? 'Enter only to change' : 'sk-...'}" />
                </div>
              </div>
            </div>
            <button type="submit" class="btn btn-primary btn-sm">Save AI Settings</button>
          </div>
        </form>
      `;
    }

    container.innerHTML = `
      <div class="org-layout">
        <aside class="org-sidebar card">
          <div class="org-sidebar-title">Organization Settings</div>
          ${navItems
            .map(
              (n) =>
                `<button class="org-nav-item ${section === n.id ? 'active' : ''}" data-org-nav="${n.id}">${esc(n.label)}${
                  n.id === 'users' && pendingUsers.length ? ` <span class="nav-count-badge">${pendingUsers.length}</span>` : ''
                }</button>`
            )
            .join('')}
        </aside>
        <div class="org-main">${contentHtml}</div>
      </div>
    `;

    container.querySelectorAll<HTMLElement>('[data-org-nav]').forEach((b) => {
      b.onclick = () => {
        section = b.dataset.orgNav!;
        void load();
      };
    });

    if (section === 'updates') showUpdates(container.querySelector<HTMLElement>('.org-main')!, true);

    // Bind forms per section
    const aiForm = container.querySelector<HTMLFormElement>('#org-ai-form');
    if (aiForm) {
      const providerSel = aiForm.querySelector<HTMLSelectElement>('[name="ai_provider"]')!;
      const modelSel = aiForm.querySelector<HTMLSelectElement>('[name="workers_ai_model"]')!;
      const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 4 });
      const showPrice = () => {
        const model = workersAiModels.find((entry) => entry.id === (modelSel.value || orgRes.default_workers_ai_model));
        aiForm.querySelector<HTMLElement>('#workers-ai-price')!.textContent = model
          ? `Per 1M tokens: input ${usd.format(model.input)} / output ${usd.format(model.output)} (reference pricing excluding free tier, Dec 2026)`
          : 'Check pricing for the model configured in your environment.';
      };
      showPrice();
      modelSel.onchange = showPrice;
      providerSel.onchange = () => {
        aiForm.querySelector<HTMLElement>('[data-ai-openai]')!.hidden = providerSel.value !== 'openai';
        aiForm.querySelector<HTMLElement>('[data-ai-cloudflare]')!.hidden = providerSel.value !== 'cloudflare';
      };
      aiForm.onsubmit = async (e: SubmitEvent) => {
        e.preventDefault();
        const fd: Record<string, unknown> = Object.fromEntries(new FormData(aiForm).entries());
        fd.ai_enabled = aiForm.ai_enabled.checked;
        if (providerSel.value === 'cloudflare') {
          delete fd.ai_model;
          delete fd.ai_api_url;
          delete fd.ai_api_key;
        } else delete fd.workers_ai_model;
        if (await saveOrgPatch(fd)) {
          document.body.dataset.ai = (await api('/api/bootstrap')).aiAvailable ? 'on' : 'off';
          await load();
        }
      };
    }

    const accessForm = container.querySelector<HTMLFormElement>('#org-access-form');
    if (accessForm) {
      accessForm.onsubmit = async (e: SubmitEvent) => {
        e.preventDefault();
        const fd: Record<string, unknown> = Object.fromEntries(new FormData(accessForm).entries());
        fd.ip_restriction_enabled = accessForm.ip_restriction_enabled.checked;
        fd.require_mfa = accessForm.require_mfa.checked;
        delete fd.allow_signup;
        // The organization settings can be refused; self-signup is saved only once they are in, so the form saves as one.
        if (!(await saveOrgPatch(fd))) return;
        try {
          await api('/api/space', { method: 'PATCH', body: { allow_signup: accessForm.allow_signup.checked } });
        } catch (err) {
          toast((err as Error).message, 'error');
        }
        await load();
      };
    }

    const ssoForm = container.querySelector<HTMLFormElement>('#org-sso-form');
    if (ssoForm) {
      ssoForm.onsubmit = async (e: SubmitEvent) => {
        e.preventDefault();
        const fd: Record<string, unknown> = Object.fromEntries(new FormData(ssoForm).entries());
        fd.sso_enabled = ssoForm.sso_enabled.checked;
        fd.sso_enforce = ssoForm.sso_enforce.checked;
        if (await saveOrgPatch(fd)) await load();
      };
    }

    container.querySelectorAll<HTMLElement>('[data-invite-user]').forEach((btn) => {
      btn.onclick = () => {
        const issued: Promise<ApiData> = api(`/api/org/users/${btn.dataset.inviteUser}/invite`, { method: 'POST' });
        const link = issued.then((res) => `${location.origin}/invite?token=${res.token}`);
        // The clipboard write starts inside the click and waits for the link, so Safari still counts it as the user's action.
        const copied = window.isSecureContext
          ? navigator.clipboard.write([new ClipboardItem({ 'text/plain': link.then((url) => new Blob([url], { type: 'text/plain' })) })])
          : Promise.reject(new Error('clipboard unavailable'));
        copied
          .then(async () => toast(`Invite link copied. ${(await issued).mail.message}`))
          .catch(async () => window.prompt(`Invite link (${(await issued).mail.message})`, await link));
      };
    });
    container.querySelectorAll<HTMLElement>('[data-approve-user]').forEach((btn) => {
      btn.onclick = async () => {
        const res = await api(`/api/org/users/${btn.dataset.approveUser}`, { method: 'PATCH', body: { status: 'active' } });
        toast(`User approved. ${res.mail?.message ?? ''}`);
        state.pendingUsers = Math.max(0, state.pendingUsers - 1);
        navigate('/org?section=users');
      };
    });
    container.querySelectorAll<HTMLElement>('[data-resume-user]').forEach((btn) => {
      btn.onclick = async () => {
        await api(`/api/org/users/${btn.dataset.resumeUser}`, { method: 'PATCH', body: { status: 'active' } });
        toast('User unsuspended.');
        navigate('/org?section=users');
      };
    });
    container.querySelectorAll<HTMLElement>('[data-reject-user]').forEach((btn) => {
      btn.onclick = async () => {
        if (!confirm('Reject this user registration? Rejecting deletes the account.')) return;
        await api(`/api/org/users/${btn.dataset.rejectUser}`, { method: 'DELETE' });
        toast('Registration rejected and account deleted.');
        state.pendingUsers = Math.max(0, state.pendingUsers - 1);
        navigate('/org?section=users');
      };
    });

    const invForm = container.querySelector<HTMLFormElement>('#org-invite-form');
    if (invForm) {
      invForm.onsubmit = async (e: SubmitEvent) => {
        e.preventDefault();
        let res: ApiData;
        try {
          res = await api('/api/users', { method: 'POST', body: Object.fromEntries(new FormData(invForm).entries()) });
        } catch (err) {
          toast((err as Error).message, 'error');
          return;
        }
        toast(`User added. ${res.mail.message}`);
        invForm.reset();
        await refreshView(load);
      };
    }
    container.querySelectorAll<HTMLSelectElement>('[data-user-role]').forEach((sel) => {
      sel.onchange = async () => {
        try {
          await api(`/api/org/users/${sel.dataset.userRole}`, { method: 'PATCH', body: { role: sel.value } });
          toast('Role updated');
        } catch (err) {
          toast((err as Error).message, 'error');
          await refreshView(load);
        }
      };
    });
    container.querySelectorAll<HTMLElement>('[data-reset-mfa]').forEach((btn) => {
      btn.onclick = async () => {
        const message = `Reset Two-Factor Authentication (2FA) for ${btn.dataset.userName}?\nTheir authenticator app and recovery codes will be invalidated, and they will sign in with password only next time.`;
        if (!confirm(message)) return;
        try {
          await api(`/api/org/users/${btn.dataset.resetMfa}/mfa`, { method: 'DELETE' });
        } catch (err) {
          toast((err as Error).message, 'error');
          return;
        }
        toast('Two-Factor Authentication reset');
        await refreshView(load);
      };
    });
    container.querySelectorAll<HTMLElement>('[data-del-user]').forEach((btn) => {
      btn.onclick = async () => {
        if (!confirm('Delete this user?')) return;
        const path = '/api/org/users/' + btn.dataset.delUser;
        try {
          await api(path, { method: 'DELETE' });
        } catch (err) {
          if (!(err instanceof Error && 'code' in err && err.code === 'DIAGRAM_SPACE_OWNER')) {
            toast((err as Error).message, 'error');
            return;
          }
          if (
            !confirm(
              'This user owns diagram spaces. Personal diagrams will be moved to a private team visible only to you, and shared teams will keep their members. Transfer all ownership to you and delete this user?'
            )
          )
            return;
          try {
            await api(path + '?transfer_diagrams_to=' + state.user.id, { method: 'DELETE' });
          } catch (retry) {
            toast((retry as Error).message, 'error');
            return;
          }
        }
        toast('User deleted');
        await load();
      };
    });

    const scimForm = container.querySelector<HTMLFormElement>('#org-scim-form');
    if (scimForm) {
      bindSelectOnClick(scimForm);
      scimForm.onsubmit = async (e: SubmitEvent) => {
        e.preventDefault();
        if (await saveOrgPatch({ scim_enabled: scimForm.scim_enabled.checked })) await load();
      };
      container.querySelector<HTMLElement>('#gen-scim-token-btn')!.onclick = async () => {
        const res = await api('/api/org/scim-token', { method: 'POST' });
        container.querySelector<HTMLInputElement>('#scim-token-display')!.value = res.token;
        (scimForm.scim_enabled as HTMLInputElement).checked = true;
        toast('SCIM token issued (copy it now from this screen)');
      };
    }

    const auditRoot = container.querySelector<HTMLElement>('#org-audit-root');
    if (auditRoot) {
      const { renderAuditLog } = await import('./org-audit.ts');
      await renderAuditLog(auditRoot);
    }

    const emailForm = container.querySelector<HTMLFormElement>('#org-email-form');
    if (emailForm) {
      const restrictBox = emailForm.email_restrict_content as HTMLInputElement;
      const syncDependents = () => {
        emailForm.email_hide_issue_body.disabled = restrictBox.checked;
        emailForm.email_hide_comment_body.disabled = restrictBox.checked;
      };
      restrictBox.onchange = syncDependents;
      syncDependents();
      emailForm.onsubmit = async (e: SubmitEvent) => {
        e.preventDefault();
        const fd: Record<string, unknown> = Object.fromEntries(new FormData(emailForm).entries());
        fd.email_restrict_content = restrictBox.checked;
        fd.email_hide_issue_body = emailForm.email_hide_issue_body.checked;
        fd.email_hide_comment_body = emailForm.email_hide_comment_body.checked;
        await saveOrgPatch(fd);
        await load();
      };
    }
    const testEmailBtn = container.querySelector<HTMLElement>('#send-test-email-btn');
    if (testEmailBtn) {
      testEmailBtn.onclick = async () => {
        toast('Sending test email...');
        try {
          const res = await api('/api/org/email-test', { method: 'POST', body: { to: state.user?.email } });
          toast(res.message);
        } catch (err) {
          toast((err as Error).message, 'error');
        }
      };
    }
  }

  await load();
}
