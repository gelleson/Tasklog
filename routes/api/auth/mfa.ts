import { and, eq } from 'drizzle-orm';
import { defineHandler } from 'void';
import { recordAuditLog } from '#server/audit.ts';
import { createSession } from '#server/auth.ts';
import { apiContext } from '#server/context.ts';
import { error, json, parseBody } from '#server/http.ts';
import { consumeMfaChallenge, MFA_PAUSED_MESSAGE, MFA_USER_COLUMNS, reserveMfaAttempt, useSecondFactor } from '#server/mfa.ts';
import { orm } from '#server/orm.ts';
import { users } from '#server/schema.ts';
import type { AuthUser } from '#server/types.ts';

const expired = () => error('Verification has expired. Please log in again.', 401, 'MFA_CHALLENGE_INVALID');

/** The code step of sign-in: a TOTP code or a recovery code for the challenge the password step issued. */
export const POST = defineHandler(async (c) => {
  const { request, env } = apiContext(c);
  const body = await parseBody(request);
  const reserved = await reserveMfaAttempt(env.DB, body.mfa_token);
  if (!reserved.ok) {
    return reserved.reason === 'locked' ? error(MFA_PAUSED_MESSAGE, 429, 'MFA_LOCKED') : expired();
  }
  const { challenge, attemptsLeft } = reserved;
  const { id, user_id, email, name, role, avatar_color, avatar_url, created_at } = users;
  const user = await orm(env.DB)
    .select({ id, user_id, email, name, role, avatar_color, avatar_url, created_at, ...MFA_USER_COLUMNS })
    .from(users)
    .where(and(eq(users.id, challenge.user_id), eq(users.status, 'active')))
    .get();
  if (!user) return expired();

  const method = await useSecondFactor(env.DB, user, String(body.code ?? '').trim());
  if (!method) {
    await recordAuditLog(env.DB, { user, action: 'Two-Factor Authentication (2FA) failed', category: 'security', target: user.email, request });
    if (attemptsLeft === 0) {
      return error('Too many incorrect verification codes (5 attempts). Please log in again.', 401, 'MFA_CHALLENGE_INVALID');
    }
    return error(`Invalid verification code (${attemptsLeft} attempts remaining)`, 401, 'MFA_CODE_INVALID');
  }
  if (!(await consumeMfaChallenge(env.DB, challenge))) return expired();

  const session = await createSession(env.DB, user.id);
  await recordAuditLog(env.DB, { user, action: 'Login succeeded', category: 'auth', target: user.email, details: { method }, request });
  const safeUser: AuthUser = {
    id: user.id,
    user_id: user.user_id,
    email: user.email,
    name: user.name,
    role: user.role,
    avatar_color: user.avatar_color,
    avatar_url: user.avatar_url,
    created_at: user.created_at,
  };
  return json({ user: safeUser, token: session.token }, 200, { 'Set-Cookie': session.cookie });
});
