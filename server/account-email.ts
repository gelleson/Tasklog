import { and, eq, gt, ne, sql } from 'drizzle-orm';
import { sqlTime } from './auth.ts';
import { sanitizeDisplayName, sendMail } from './email.ts';
import type { EmailSendResult } from './email.ts';
import { orm } from './orm.ts';
import { spaceSettings, users } from './schema.ts';
import type { Env, UserRow } from './types.ts';

type MailEnv = Parameters<typeof sendMail>[0] & Pick<Env, 'DB'>;
type Person = Pick<UserRow, 'name' | 'email'>;

const singleLine = (value: string): string => value.replace(/[\r\n\0]+/g, ' ').trim();
const PENDING_NOTIFY_WINDOW_MS = 5 * 60 * 1000;

async function spaceName(db: D1Database): Promise<string> {
  const row = await orm(db).select({ space_name: spaceSettings.space_name }).from(spaceSettings).where(eq(spaceSettings.id, 1)).get();
  return row?.space_name || 'Tasklog';
}

/** Mails an invite-pending user the link that lets them set a password and join. */
export async function sendInviteEmail(
  env: MailEnv,
  { origin, invitee, inviter, token }: { origin: string; invitee: Person; inviter: Pick<UserRow, 'name'>; token: string }
): Promise<EmailSendResult> {
  const space = await spaceName(env.DB);
  return sendMail(env, env.DB, {
    toEmail: invitee.email,
    subject: `[Tasklog] Invitation to ${space}`,
    text: [
      `Hi ${invitee.name},`,
      `${inviter.name} invited you to join "${space}" on Tasklog.`,
      `Open the link below to set your password and sign in with ${invitee.email}.\n${origin}/invite?token=${token}`,
      'This link expires in 7 days. If a new invitation link is issued, this link will stop working.',
    ].join('\n\n'),
  });
}

/** Tells someone an admin added that their account exists and where to sign in. The password stays out of mail. */
export async function sendAccountCreatedEmail(
  env: MailEnv,
  { origin, user, creator }: { origin: string; user: Person; creator: Pick<UserRow, 'name'> }
): Promise<EmailSendResult> {
  const space = await spaceName(env.DB);
  return sendMail(env, env.DB, {
    toEmail: user.email,
    subject: `[Tasklog] Your ${space} account has been created`,
    text: [
      `Hi ${user.name},`,
      `${creator.name} created an account for you in "${space}" on Tasklog.`,
      `Sign-in page: ${origin}/\nEmail: ${user.email}`,
      'Your initial password is not included in this email. Please obtain it from the admin who created your account.',
    ].join('\n\n'),
  });
}

/** Tells a self-registered user that an admin approved the signup, so they can sign in now. */
export async function sendSignupApprovedEmail(env: MailEnv, { origin, user }: { origin: string; user: Person }): Promise<EmailSendResult> {
  const space = await spaceName(env.DB);
  return sendMail(env, env.DB, {
    toEmail: user.email,
    subject: `[Tasklog] Your registration for ${space} has been approved`,
    text: [
      `Hi ${user.name},`,
      `Your registration for "${space}" on Tasklog has been approved. You can now sign in with your email address and password.`,
      `Sign-in page: ${origin}/`,
    ].join('\n\n'),
  });
}

/**
 * Tells every active admin who takes email notifications that a signup waits for approval.
 * For `routes/api/auth/register.ts` to call once it has stored a pending account.
 */
export async function notifyAdminsOfPendingSignup(
  env: MailEnv,
  origin: string,
  user: Pick<UserRow, 'name' | 'email' | 'user_id'>
): Promise<EmailSendResult[]> {
  const o = orm(env.DB);
  const recentPending = await o
    .select({ 1: sql`1` })
    .from(users)
    .where(
      and(
        eq(users.status, 'pending'),
        ne(sql`LOWER(${users.email})`, sql`LOWER(${user.email})`),
        gt(users.created_at, sqlTime(Date.now() - PENDING_NOTIFY_WINDOW_MS))
      )
    )
    .limit(1)
    .get();
  if (recentPending) return [];

  const admins = await o
    .select({ email: users.email })
    .from(users)
    .where(and(eq(users.role, 'admin'), eq(users.status, 'active'), eq(users.email_notifications, 1)))
    .orderBy(users.id);
  const space = await spaceName(env.DB);
  const safeName = sanitizeDisplayName(user.name);
  const results: EmailSendResult[] = [];
  for (const admin of admins) {
    results.push(
      await sendMail(env, env.DB, {
        toEmail: admin.email,
        subject: `[Tasklog] Pending registration approval for ${singleLine(space)}`,
        text: [
          `${safeName} (@${user.user_id}, ${user.email}) registered for "${space}" on Tasklog.`,
          'This user cannot sign in until approved.',
          `Approve or reject: ${origin}/org?section=users`,
        ].join('\n\n'),
      })
    );
  }
  return results;
}
