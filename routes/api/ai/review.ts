import { eq } from 'drizzle-orm';
import { defineHandler } from 'void';
import { callCloudflareOrExternalLLM, handleLlmFailure, spendAiRequest } from '#server/ai.ts';
import { requireAuth } from '#server/auth.ts';
import { json, error, parseBody } from '#server/http.ts';
import { orm } from '#server/orm.ts';
import { orgSettings } from '#server/schema.ts';

const TARGET_LABELS: Partial<Record<string, string>> = {
  issue: 'issue description',
  comment: 'comment',
  wiki: 'wiki page',
  document: 'document',
};
const MAX_TEXT_LENGTH = 50_000;

export const POST = defineHandler(async (c) => {
  const { denied, user } = requireAuth(c.get('currentUser'));
  if (denied) return denied;
  const body = await parseBody(c.req.raw);
  const text = String(body.text || '').trim();
  const targetLabel = TARGET_LABELS[String(body.target || 'comment')];
  if (!targetLabel) return error('Invalid review target type', 400);
  if (!text) return error('Please enter the text to review', 400);
  if (text.length > MAX_TEXT_LENGTH) return error(`Text to review must be ${MAX_TEXT_LENGTH} characters or fewer`, 400);
  const spent = await spendAiRequest(c.env.DB, user.id);
  if (spent) return spent;

  const org = await orm(c.env.DB).select().from(orgSettings).where(eq(orgSettings.id, 1)).get();
  const llm = await callCloudflareOrExternalLLM(
    c.env,
    org ?? null,
    `You are a project management AI assistant. Proofread and improve the provided ${targetLabel} so it is clear, polite, thorough, and natural in English. Return only the improved text.`,
    text
  );
  const failed = handleLlmFailure(llm);
  if (failed) return failed;

  return json({
    suggestion: llm!.text,
    provider: llm!.provider,
  });
});
