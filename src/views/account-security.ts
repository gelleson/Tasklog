import { renderSVG } from 'uqr';
import { api, copyText, esc, formatDateTime, openModal, toast, type ApiData, type ApiError } from '../api.ts';
import '../css/mfa.css';

function showError(err: unknown): void {
  toast((err as ApiError).message, 'error');
}

/** The base32 key in groups of four, the way authenticator apps show keys typed in by hand. */
function groupedKey(secret: string): string {
  return secret.replace(/(.{4})/g, '$1 ').trim();
}

function recoveryCodesHtml(codes: string[]): string {
  return `
    <div class="mfa-recovery">
      <div class="mfa-recovery-title">Recovery Codes</div>
      <p class="text-sm">If you cannot use your authenticator app (for example, if you lose your phone), you can sign in with a recovery code instead of a verification code. Each code can only be used once.</p>
      <p class="text-sm mfa-warning">These codes are only shown once. Print or download them and store them in a safe place.</p>
      <ul class="mfa-recovery-list">${codes.map((code) => `<li><code>${esc(code)}</code></li>`).join('')}</ul>
      <div class="flex gap-2 mfa-recovery-actions">
        <button type="button" class="btn btn-sm" id="mfa-codes-copy">Copy</button>
        <button type="button" class="btn btn-sm" id="mfa-codes-download">Download</button>
        <button type="button" class="btn btn-primary btn-sm" id="mfa-codes-done">I've saved them</button>
      </div>
    </div>
  `;
}

/** Shows freshly issued recovery codes once, with ways to keep them, until the user confirms they stored them. */
function showRecoveryCodes(container: HTMLElement, codes: string[], onDone: () => void): void {
  container.innerHTML = recoveryCodesHtml(codes);
  const text = `Tasklog Recovery Codes\n\n${codes.join('\n')}\n`;
  container.querySelector<HTMLElement>('#mfa-codes-copy')!.onclick = () => {
    void copyText(text, 'Recovery codes copied');
  };
  container.querySelector<HTMLElement>('#mfa-codes-download')!.onclick = () => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    link.download = 'tasklog-recovery-codes.txt';
    link.click();
    URL.revokeObjectURL(link.href);
  };
  container.querySelector<HTMLElement>('#mfa-codes-done')!.onclick = onDone;
}

/**
 * Enrolment: a QR code and the key for the authenticator app, then the first code from it, then the
 * recovery codes once. `onDone` runs after the user has seen the codes.
 */
export async function renderMfaEnrolment(container: HTMLElement, onDone: () => void, onCancel?: () => void): Promise<void> {
  let setup: ApiData;
  try {
    setup = await api('/api/users/me/mfa/setup', { method: 'POST' });
  } catch (err) {
    container.innerHTML = `<div class="auth-notice" role="alert">${esc((err as ApiError).message)}</div>`;
    return;
  }
  container.innerHTML = `
    <ol class="mfa-steps">
      <li>
        <div class="mfa-step-title">Scan the QR code with your authenticator app</div>
        <p class="text-sm text-muted">Scan the QR code below using an authenticator app such as Google Authenticator or Microsoft Authenticator.</p>
        <div class="mfa-qr" role="img" aria-label="QR code for authenticator app">${renderSVG(setup.otpauth_uri, { pixelSize: 4, border: 2 })}</div>
        <details class="mfa-manual">
          <summary>Can't scan the QR code?</summary>
          <p class="text-xs text-muted">In your authenticator app, choose to enter a setup key and add the following time-based key.</p>
          <code class="mfa-secret">${esc(groupedKey(setup.secret))}</code>
        </details>
      </li>
      <li>
        <div class="mfa-step-title">Enter the 6-digit verification code from your authenticator app</div>
        <form id="mfa-enable-form" class="mfa-code-form">
          <input class="form-control mfa-code-input" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required placeholder="123456" aria-label="Verification code" />
          <button type="submit" class="btn btn-primary">Enable 2FA</button>
          ${onCancel ? '<button type="button" class="btn" id="mfa-enrol-cancel">Cancel</button>' : ''}
        </form>
      </li>
    </ol>
  `;
  const form = container.querySelector<HTMLFormElement>('#mfa-enable-form')!;
  form.onsubmit = async (e: SubmitEvent) => {
    e.preventDefault();
    try {
      const res = await api('/api/users/me/mfa/enable', { method: 'POST', body: { code: form.code.value } });
      toast('Two-Factor Authentication enabled');
      showRecoveryCodes(container, res.recovery_codes, onDone);
    } catch (err) {
      showError(err);
      form.code.select();
    }
  };
  const cancel = container.querySelector<HTMLElement>('#mfa-enrol-cancel');
  if (cancel && onCancel) cancel.onclick = onCancel;
}

/** Asks for the password in a dialog, then runs `action` with it. The dialog stays open on failure. */
function askPassword(title: string, note: string, submitLabel: string, action: (password: string) => Promise<void>): void {
  openModal(
    title,
    `
      <form id="mfa-password-form">
        <p class="text-sm">${esc(note)}</p>
        <div class="form-group">
          <label class="form-label" for="mfa-password-input">Password</label>
          <input class="form-control" id="mfa-password-input" name="password" type="password" required autocomplete="current-password" />
        </div>
        <div class="flex gap-2" style="justify-content:flex-end;">
          <button type="submit" class="btn btn-primary">${esc(submitLabel)}</button>
        </div>
      </form>
    `,
    (dlg, close) => {
      const form = dlg.querySelector<HTMLFormElement>('#mfa-password-form')!;
      form.password.focus();
      form.onsubmit = async (e: SubmitEvent) => {
        e.preventDefault();
        try {
          await action(form.password.value);
          close();
        } catch (err) {
          showError(err);
        }
      };
    }
  );
}

/** The Two-Factor Authentication tab of Account Settings. */
export async function renderMfaTab(pane: HTMLElement): Promise<void> {
  const status = await api('/api/users/me/mfa');
  const reload = () => renderMfaTab(pane);
  if (!status.enabled) {
    pane.innerHTML = `
      <h2 class="account-security-title">Two-Factor Authentication</h2>
      <p class="text-sm">Enable Two-Factor Authentication to strengthen your account security.</p>
      ${status.required ? '<div class="auth-notice" role="status">Your organization requires Two-Factor Authentication to be enabled.</div>' : ''}
      <div class="card card-body mfa-status-card">
        <div class="mfa-status mfa-status-off">Two-Factor Authentication is disabled.</div>
        <p class="text-xs text-muted">When signing in, you will enter a verification code from your authenticator app in addition to your password.</p>
        <button type="button" class="btn btn-primary" id="mfa-start">Set up 2FA</button>
      </div>
      <div id="mfa-enrolment"></div>
    `;
    pane.querySelector<HTMLElement>('#mfa-start')!.onclick = () => {
      pane.querySelector<HTMLElement>('.mfa-status-card')!.hidden = true;
      void renderMfaEnrolment(pane.querySelector<HTMLElement>('#mfa-enrolment')!, reload, reload);
    };
    return;
  }
  pane.innerHTML = `
    <h2 class="account-security-title">Two-Factor Authentication</h2>
    <div class="card card-body mfa-status-card">
      <div class="mfa-status mfa-status-on">Two-Factor Authentication is enabled.</div>
      <dl class="mfa-facts">
        <dt>Enabled on</dt><dd>${esc(formatDateTime(status.enabled_at))}</dd>
        <dt>Unused recovery codes</dt><dd>${status.recovery_codes_remaining}</dd>
      </dl>
      <div class="flex gap-2">
        <button type="button" class="btn btn-sm" id="mfa-regenerate">Regenerate Recovery Codes</button>
        <button type="button" class="btn btn-sm" id="mfa-disable" ${status.required ? 'disabled' : ''}>Disable 2FA</button>
      </div>
      ${status.required ? '<p class="text-xs text-muted mt-2">Two-Factor Authentication is required by your organization and cannot be disabled.</p>' : ''}
    </div>
    <div id="mfa-new-codes"></div>
  `;
  pane.querySelector<HTMLElement>('#mfa-regenerate')!.onclick = () =>
    askPassword('Regenerate Recovery Codes', 'All of your previous recovery codes will stop working.', 'Regenerate', async (password) => {
      const res = await api('/api/users/me/mfa/recovery-codes', { method: 'POST', body: { password } });
      pane.querySelector<HTMLElement>('.mfa-status-card')!.hidden = true;
      showRecoveryCodes(pane.querySelector<HTMLElement>('#mfa-new-codes')!, res.recovery_codes, reload);
    });
  const disable = pane.querySelector<HTMLButtonElement>('#mfa-disable')!;
  if (!disable.disabled) {
    disable.onclick = () =>
      askPassword('Disable Two-Factor Authentication', 'You will no longer be asked for a verification code when signing in.', 'Disable', async (password) => {
        await api('/api/users/me/mfa/disable', { method: 'POST', body: { password } });
        toast('Two-Factor Authentication disabled');
        await reload();
      });
  }
}

/** The Password tab of Account Settings. */
export function renderPasswordTab(pane: HTMLElement, minLength: number): void {
  pane.innerHTML = `
    <h2 class="account-security-title">Password</h2>
    <form id="password-change-form" class="account-security-form">
      <div class="form-group">
        <label class="form-label" for="pw-current">Current Password</label>
        <input class="form-control" id="pw-current" name="current_password" type="password" required autocomplete="current-password" />
      </div>
      <div class="form-group">
        <label class="form-label" for="pw-new">New Password</label>
        <input class="form-control" id="pw-new" name="password" type="password" required minlength="${minLength}" autocomplete="new-password" placeholder="At least ${minLength} characters" />
      </div>
      <div class="form-group">
        <label class="form-label" for="pw-confirm">New Password (confirm)</label>
        <input class="form-control" id="pw-confirm" name="password_confirm" type="password" required minlength="${minLength}" autocomplete="new-password" />
      </div>
      <p class="text-xs text-muted">Changing your password will sign you out of all other browsers.</p>
      <button type="submit" class="btn btn-primary">Change Password</button>
    </form>
  `;
  const form = pane.querySelector<HTMLFormElement>('#password-change-form')!;
  form.onsubmit = async (e: SubmitEvent) => {
    e.preventDefault();
    if (form.password.value !== form.password_confirm.value) {
      toast('New password and confirmation do not match', 'error');
      return;
    }
    try {
      await api('/api/users/me', {
        method: 'PATCH',
        body: { current_password: form.current_password.value, password: form.password.value },
      });
      form.reset();
      toast('Password changed');
    } catch (err) {
      showError(err);
    }
  };
}

const OPERATING_SYSTEMS: [RegExp, string][] = [
  [/iPhone|iPad|iPod/, 'iOS'],
  [/Android/, 'Android'],
  [/Windows/, 'Windows'],
  [/Mac OS X|Macintosh/, 'Mac OS X'],
  [/CrOS/, 'Chrome OS'],
  [/Linux/, 'Linux'],
];

// Order matters: Edge and Opera also say Chrome, and Chrome also says Safari.
const BROWSERS: [RegExp, string][] = [
  [/Edg\//, 'Edge'],
  [/OPR\/|Opera/, 'Opera'],
  [/Firefox\/|FxiOS/, 'Firefox'],
  [/Chrome\/|CriOS/, 'Chrome'],
  [/Safari\//, 'Safari'],
];

/** "Mac OS X (Chrome)" from a User-Agent header, the way login histories usually name the browser. */
export function describeUserAgent(ua: string | null | undefined): string {
  if (!ua) return '-';
  const os = OPERATING_SYSTEMS.find(([pattern]) => pattern.test(ua))?.[1];
  const browser = BROWSERS.find(([pattern]) => pattern.test(ua))?.[1];
  if (os && browser) return `${os} (${browser})`;
  return os || browser || ua.slice(0, 60);
}

/** The Login History tab of Account Settings. */
export async function renderLoginHistoryTab(pane: HTMLElement): Promise<void> {
  const { events } = await api('/api/users/me/login-history');
  pane.innerHTML = `
    <h2 class="account-security-title">Login History</h2>
    <p class="text-sm">Shows activity from the past month. Locations are approximate based on IP address.</p>
    <p class="text-sm">If you see a sign-in you don't recognize, <a href="/space-settings?tab=password" data-nav="/space-settings?tab=password">change your password</a> to protect your account.</p>
    <table class="data-table login-history-table">
      <thead><tr><th>Event</th><th>Browser</th><th>Location</th><th>Date</th></tr></thead>
      <tbody>
        ${
          events.length
            ? events
                .map(
                  (e: ApiData) => `
              <tr>
                <td>${esc(e.action)}</td>
                <td>${esc(describeUserAgent(e.user_agent))}</td>
                <td title="${esc(e.ip_address || '')}">${esc(e.location || '-')}</td>
                <td>${esc(formatDateTime(e.created_at))}</td>
              </tr>`
                )
                .join('')
            : '<tr><td colspan="4" class="text-muted">No sign-ins in the past month</td></tr>'
        }
      </tbody>
    </table>
  `;
}
