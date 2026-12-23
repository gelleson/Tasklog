import { defineHandler } from 'void';
import { recordAuditLog } from '#server/audit.ts';
import { accountPolicy, requireAuth } from '#server/auth.ts';
import { error, json, parseBody } from '#server/http.ts';
import { clearMfa, loadMfaAccount, mfaState, sessionOnlyError } from '#server/mfa.ts';
import { recheckPassword } from '#server/password-recheck.ts';

/** Turns two-step verification off after re-checking the password. Refused while the organization requires it. */
export const POST = defineHandler(async (c) => {
  const { denied, user } = requireAuth(c.get('currentUser'));
  if (denied) return denied;
  const notSession = await sessionOnlyError(c.req.raw, c.env.DB, user.id);
  if (notSession) return notSession;
  const body = await parseBody(c.req.raw);
  const account = await loadMfaAccount(c.env.DB, user.id);
  if (!account) return error('User not found', 404, 'NOT_FOUND');
  const wasOn = mfaState(account) === 'on';
  if (wasOn && (await accountPolicy(c.env.DB)).requireMfa) {
    return error('Two-Factor Authentication (2FA) is required by Organization settings and cannot be disabled.', 403, 'MFA_REQUIRED_BY_ORG');
  }
  const wrong = await recheckPassword(c.env.DB, c.req.raw, user, String(body.password ?? ''), account.password_hash, {
    purpose: 'Disable Two-Factor Authentication (2FA)',
    message: 'Invalid password',
  });
  if (wrong) return wrong;
  await clearMfa(c.env.DB, user.id);
  if (wasOn) {
    await recordAuditLog(c.env.DB, { user, action: 'Disabled Two-Factor Authentication (2FA)', category: 'security', target: user.email, request: c.req.raw });
  }
  return json({ enabled: false });
});
