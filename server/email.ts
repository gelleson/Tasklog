import { eq } from 'drizzle-orm';
import { sendEmail } from 'void/email';
import type { SendEmailError, SendEmailErrorCode, SendEmailResult } from 'void/email';
import { asText, safeJsonParse } from './http.ts';
import { orm } from './orm.ts';
import { orgSettings } from './schema.ts';
import type { Env, OrgSettingsRow } from './types.ts';

/**
 * Where a mail went. `sendEmail` from `void/email` picks the first three by itself: the local inbox of a dev server,
 * the Worker's `SEND_EMAIL` binding on the deployer's own Cloudflare account, or the Void platform's mail proxy.
 * `resend` is the HTTP API an organization can choose instead in its email settings.
 */
export type MailProvider = 'dev-inbox' | 'cloudflare-email' | 'void-platform' | 'resend';

export type MailSkipReason = 'not_pending' | 'missing_recipient' | 'domain_blocked' | 'no_provider_configured' | 'no_sender_configured';

/** A skipped mail was never handed to a provider; `detail` says why, in words an admin can act on. */
export type EmailSendResult =
  { skipped: true; reason: MailSkipReason; detail: string } | { sent: boolean; provider: MailProvider; error?: string; rejected?: boolean };

type MailEnv = Pick<Env, 'RESEND_API_KEY' | 'SEND_EMAIL'>;
type MailOrgSettings = Pick<OrgSettingsRow, 'email_provider' | 'resend_api_key' | 'resend_from'>;

/**
 * The sender when nothing configures one. Only a dev server's inbox or a test harness takes such mail, and both
 * store it without delivering, so the domain does not have to exist.
 */
const LOCAL_SENDER = 'Tasklog <noreply@tasklog.localhost>';

const VOID_EMAIL_SETUP_STEPS =
  'Configure a sender from your Cloudflare zone in void.config.ts, e.g. email: { from: "Tasklog <noreply@mail.example.com>" }, and approve the email settings shown during bun run deploy. Sending to arbitrary recipients requires Workers Paid and Email Sending enabled (void email setup --platform cloudflare).';

const PROVIDER_SUMMARIES: Record<MailProvider, string> = {
  'dev-inbox': 'Stores mail in the dev server local inbox (does not deliver externally). The inbox URL is shown in the dev server startup log.',
  'cloudflare-email': 'Sends via Cloudflare Email Service (the Worker SEND_EMAIL binding) from email.from in void.config.ts.',
  'void-platform': 'Sends via Void platform email delivery from the project sender address.',
  resend: 'Sends via the Resend API.',
};

export type MailTransport =
  | { ready: true; provider: MailProvider; from: string | undefined; summary: string }
  | { ready: false; provider: MailProvider | null; reason: 'no_provider_configured' | 'no_sender_configured'; problem: string };

/**
 * Which provider the next mail would go through, and from which sender, or why none would take it.
 * `sendMail` follows exactly this answer, so the status the email settings show is the one sending uses.
 */
export async function resolveMailTransport(env: MailEnv, org: MailOrgSettings | null): Promise<MailTransport> {
  if (org?.email_provider === 'resend') {
    if (!(org.resend_api_key || env.RESEND_API_KEY)) {
      return {
        ready: false,
        provider: 'resend',
        reason: 'no_provider_configured',
        problem: 'Resend API key is not configured. Enter it on this screen or set it with bunx void secret put RESEND_API_KEY.',
      };
    }
    if (!org.resend_from.includes('@')) {
      return {
        ready: false,
        provider: 'resend',
        reason: 'no_sender_configured',
        problem: 'Resend sender address is not configured. Enter an address from a domain verified in Resend.',
      };
    }
    return { ready: true, provider: 'resend', from: org.resend_from, summary: `Sends via the Resend API from ${org.resend_from}.` };
  }

  // Void keeps its own bindings and variables out of app code, so ask `sendEmail` itself. A message without recipients
  // fails validation before any transport is used, which makes this a probe that sends nothing. Its error tells
  // whether a transport is missing (BINDING_MISSING) or a transport has no default sender (INVALID_FROM).
  const probe = await sendEmail({ to: [], subject: 'probe', text: 'probe' });
  const missing = probe.ok ? null : firstFailure(probe).code;
  if (missing === 'BINDING_MISSING') {
    return {
      ready: false,
      provider: null,
      reason: 'no_provider_configured',
      problem: `Email sending is not configured. ${VOID_EMAIL_SETUP_STEPS} If you are not using Cloudflare, select Resend as the mail provider.`,
    };
  }
  if (env.SEND_EMAIL) {
    return missing === 'INVALID_FROM'
      ? {
          ready: false,
          provider: 'cloudflare-email',
          reason: 'no_sender_configured',
          problem: `The SEND_EMAIL binding is present, but no sender (email.from) is configured. ${VOID_EMAIL_SETUP_STEPS}`,
        }
      : { ready: true, provider: 'cloudflare-email', from: undefined, summary: PROVIDER_SUMMARIES['cloudflare-email'] };
  }
  if (missing === 'INVALID_FROM') {
    // Only a dev server's inbox or a test harness takes mail without a sender. A built Worker sends for real.
    if (import.meta.env.PROD) {
      return {
        ready: false,
        provider: 'void-platform',
        reason: 'no_sender_configured',
        problem: `An email transport is available, but no sender address is configured. ${VOID_EMAIL_SETUP_STEPS}`,
      };
    }
    return {
      ready: true,
      provider: 'dev-inbox',
      from: LOCAL_SENDER,
      summary: `${PROVIDER_SUMMARIES['dev-inbox']} From: ${LOCAL_SENDER}`,
    };
  }
  const provider = import.meta.env.DEV ? 'dev-inbox' : 'void-platform';
  return { ready: true, provider, from: undefined, summary: PROVIDER_SUMMARIES[provider] };
}

export async function readMailSettings(db: D1Database): Promise<OrgSettingsRow | null> {
  return (await orm(db).select().from(orgSettings).where(eq(orgSettings.id, 1)).get()) ?? null;
}

export interface MailInput {
  toEmail: string | null | undefined;
  subject: string;
  text: string;
}

type MailClaim = (provider: MailProvider, message: string) => Promise<false | { idempotencyKey?: string }>;

const sanitizeHeader = (value: string): string => value.replace(/[\r\n\0]+/g, ' ').trim();

/**
 * Sends one plain-text mail through the provider `resolveMailTransport` names. Every outgoing mail goes through here,
 * so the organization's allowed-recipient-domain list applies to all of them. Never throws: the result says what happened.
 */
export async function sendMail(
  env: MailEnv,
  db: D1Database,
  { toEmail, subject, text }: MailInput,
  preloadedOrg?: OrgSettingsRow | null,
  claim?: MailClaim
): Promise<EmailSendResult> {
  if (!toEmail) return { skipped: true, reason: 'missing_recipient', detail: 'Missing recipient email address.' };
  const safeSubject = sanitizeHeader(subject);

  const org = preloadedOrg === undefined ? await readMailSettings(db) : preloadedOrg;
  const allowedDomains: string[] = safeJsonParse(org?.email_allowed_domains_json, []);
  const domain = toEmail.split('@')[1]?.toLowerCase() || '';
  if (allowedDomains.length > 0 && !allowedDomains.some((d) => d.toLowerCase() === domain)) {
    return {
      skipped: true,
      reason: 'domain_blocked',
      detail: `Recipient domain ${domain || '(none)'} is not in the organization's allowed email recipient domains list.`,
    };
  }

  const transport = await resolveMailTransport(env, org);
  if (!transport.ready) return { skipped: true, reason: transport.reason, detail: transport.problem };
  const delivery = claim ? await claim(transport.provider, JSON.stringify([transport.from, toEmail, safeSubject, text])) : {};
  if (!delivery) return { skipped: true, reason: 'not_pending', detail: 'No pending notification to send.' };
  if (transport.provider === 'resend') {
    return sendViaResend(
      org?.resend_api_key || env.RESEND_API_KEY || '',
      transport.from!,
      { toEmail, subject: safeSubject, text },
      delivery.idempotencyKey
    );
  }

  const result = await sendEmail({ from: transport.from, to: toEmail, subject: safeSubject, text, ...delivery });
  if (result.ok) return { sent: true, provider: transport.provider };
  const failure = firstFailure(result);
  if (failure.code === 'BINDING_MISSING') {
    return { skipped: true, reason: 'no_provider_configured', detail: `Email sending is not configured. ${VOID_EMAIL_SETUP_STEPS}` };
  }
  console.error(`sendEmail failed for ${toEmail}: ${failure.code} ${failure.message}`);
  return {
    sent: false,
    provider: transport.provider,
    rejected: failure.code === 'QUOTA_EXCEEDED',
    error: `${VOID_ERROR_HINTS[failure.code]} (${failure.code}: ${failure.message})`,
  };
}

function firstFailure(result: Exclude<SendEmailResult, { ok: true }>): SendEmailError {
  if ('error' in result) return result.error;
  for (const delivery of result.deliveries) if (!delivery.ok) return delivery.error;
  return { code: 'UPSTREAM_ERROR', message: 'email: the send failed without naming a recipient' };
}

const VOID_ERROR_HINTS: Record<SendEmailErrorCode, string> = {
  BINDING_MISSING: 'Email sending is not configured.',
  INVALID_FROM: 'The sender address cannot be used with this account. Check email.from in void.config.ts.',
  INVALID_TO: 'The recipient email address is invalid.',
  UNVERIFIED_DESTINATION:
    'The recipient is not a verified destination. Verify the address in Cloudflare Email Routing or enable Email Sending on Workers Paid.',
  MIME_ERROR: 'Could not construct the email message.',
  QUOTA_EXCEEDED: 'Email sending quota exceeded.',
  IDEMPOTENCY_CONFLICT: 'A different message was already sent with the same idempotency key.',
  OUTCOME_UNKNOWN: 'Could not confirm whether the email was sent. Check delivery logs before retrying to avoid duplicates.',
  UPSTREAM_ERROR: 'The email service rejected the send request.',
};

async function sendViaResend(
  apiKey: string,
  from: string,
  { toEmail, subject, text }: MailInput & { toEmail: string },
  idempotencyKey?: string
): Promise<EmailSendResult> {
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      },
      body: JSON.stringify({ from, to: [toEmail], subject, text }),
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) return { sent: true, provider: 'resend' };
    const detail = await res.text().catch(() => '');
    return {
      sent: false,
      provider: 'resend',
      rejected: res.status === 429,
      error: `Resend rejected the send request (HTTP ${res.status}): ${detail.slice(0, 180)}`,
    };
  } catch (err) {
    return { sent: false, provider: 'resend', error: `Could not connect to Resend: ${(err as Error).message}` };
  }
}

/** One line for an API response or a toast: whether the mail went out, and if not, why. */
export function describeMailResult(result: EmailSendResult, toEmail: string): { sent: boolean; message: string } {
  if ('skipped' in result) return { sent: false, message: result.detail };
  if (!result.sent) return { sent: false, message: result.error || 'Failed to send email.' };
  return {
    sent: true,
    message:
      result.provider === 'dev-inbox'
        ? `Saved email for ${toEmail} to the dev server local inbox.`
        : `Sent email to ${toEmail}.`,
  };
}

type EmailContentSettings = Pick<OrgSettingsRow, 'email_restrict_content' | 'email_hide_issue_body' | 'email_hide_comment_body'>;

export interface MailChange {
  field?: string;
  label: string;
  old: unknown;
  new: unknown;
}

export interface NotificationEmailInput {
  toEmail: string | null | undefined;
  /** Origin of the request that triggered the mail, so links open the host the users work on. */
  origin: string;
  issueKey: string;
  summary?: string;
  description?: string;
  commentText?: string;
  changes?: MailChange[];
  actorName?: string;
  reason?: string;
}

const ACTION_LABELS: Record<string, string> = {
  mention: 'mentioned you',
  assign: 'assigned this issue to you',
  review: 'requested your review',
  ball: 'passed the ball to you',
  create: 'created this issue',
  comment: 'added a comment',
  test: 'sent a test email',
};

/** A name someone chose, for the body of a mail: one line, no link a mail client would make clickable, `max` characters at most. */
export function sanitizeDisplayName(value: string, max = 60): string {
  return (
    value
      .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ')
      .trim()
      .replace(/(?:https?:)?\/\/\S+|\bwww\.\S+/gi, '[url]')
      .slice(0, max)
      // The cut can fall inside an emoji, which leaves half of it.
      .replace(/[\uD800-\uDBFF]$/, '')
  );
}

/** Long text fields appear in the change list as changed, not with their old and new text. */
const TEXT_FIELDS = new Set(['summary', 'description']);

/** Markdown links to attachments are relative; a mail client needs the host in front. */
const absoluteLinks = (text: string, origin: string) => text.replace(/\]\(\/(?!\/)/g, `](${origin}/`);

/** The subject and body of an issue notification, with the organization's email security settings applied. */
export function buildNotificationEmail(
  settings: EmailContentSettings | null,
  {
    origin,
    issueKey,
    summary = '',
    description = '',
    commentText = '',
    changes = [],
    actorName = 'Tasklog',
    reason = 'update',
  }: Omit<NotificationEmailInput, 'toEmail'>
): { subject: string; text: string } {
  const restrict = settings ? !!settings.email_restrict_content : true;
  const hideIssue = restrict || (settings ? !!settings.email_hide_issue_body : true);
  const hideComment = restrict || (settings ? !!settings.email_hide_comment_body : true);
  const action = ACTION_LABELS[reason] ?? 'updated this issue';

  const sections: string[] = [`${sanitizeDisplayName(actorName) || 'Tasklog'} ${action} on ${issueKey}.`];
  if (restrict) {
    sections.push('(Issue details are omitted due to email security settings.)');
  } else {
    sections.push(hideIssue ? '(Issue summary and description are omitted due to email security settings.)' : `Summary: ${summary}`);
    const changeLines = changes.map((c) =>
      c.field && (TEXT_FIELDS.has(c.field) || (hideIssue && c.field === 'custom_fields_json'))
        ? `${c.label}: changed`
        : `${c.label}: ${asText(c.old)} → ${asText(c.new)}`
    );
    if (changeLines.length > 0) sections.push(`Changes:\n${changeLines.join('\n')}`);
    if (description && !hideIssue) sections.push(`Description:\n${absoluteLinks(description.slice(0, 2000), origin)}`);
    if (commentText) {
      sections.push(
        hideComment
          ? '(Comment text is omitted due to email security settings.)'
          : `Comment:\n${absoluteLinks(commentText.slice(0, 2000), origin)}`
      );
    }
  }
  sections.push(`Open issue: ${origin}/view/${issueKey}`);

  return { subject: `[Tasklog] ${issueKey} ${hideIssue ? action : sanitizeHeader(summary)}`, text: sections.join('\n\n') };
}

export async function sendNotificationEmail(
  env: MailEnv,
  db: D1Database,
  input: NotificationEmailInput,
  preloadedOrg?: OrgSettingsRow | null,
  claim?: MailClaim
): Promise<EmailSendResult> {
  if (!input.toEmail) return { skipped: true, reason: 'missing_recipient', detail: 'Missing recipient email address.' };
  const org = preloadedOrg === undefined ? await readMailSettings(db) : preloadedOrg;
  const { subject, text } = buildNotificationEmail(org, input);
  return sendMail(env, db, { toEmail: input.toEmail, subject, text }, org, claim);
}
