import { defineHandler } from 'void';
import { recordAuditLog } from '#server/audit.ts';
import { requireAdmin } from '#server/auth.ts';
import { apiNotFound, digitsParam } from '#server/context.ts';
import { error, json } from '#server/http.ts';
import { clearMfa, loadMfaAccount, mfaState, sessionOnlyError } from '#server/mfa.ts';

/**
 * Resets another user's two-step verification, for someone who lost their phone and their recovery codes.
 * They sign in with their password again, and set it up anew if the organization requires it.
 */
export const DELETE = defineHandler(async (c) => {
  const id = digitsParam(c, 'id');
  if (id === null) return apiNotFound(c);
  const { denied, user } = requireAdmin(c.get('currentUser'));
  if (denied) return denied;
  const notSession = await sessionOnlyError(c.req.raw, c.env.DB, user.id);
  if (notSession) return notSession;
  if (Number(id) === user.id) return error('Please manage your own Two-Factor Authentication (2FA) in account settings.', 400, 'USE_ACCOUNT_SETTINGS');
  const account = await loadMfaAccount(c.env.DB, Number(id));
  if (!account) return error('User not found', 404, 'NOT_FOUND');
  if (mfaState(account) === 'off') return error('This user does not have Two-Factor Authentication (2FA) enabled.', 409, 'MFA_NOT_SET');
  await clearMfa(c.env.DB, account.id);
  await recordAuditLog(c.env.DB, { user, action: 'Reset Two-Factor Authentication (2FA)', category: 'security', target: account.email, request: c.req.raw });
  return json({ ok: true });
});
