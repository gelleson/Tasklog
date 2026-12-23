import { eq } from 'drizzle-orm';
import * as v from 'valibot';
import { defineHandler } from 'void';
import { diagramPromptSchema } from '../../../spec/diagrams/ai-plan.ts';
import { aiAvailable, callCloudflareOrExternalLLM, handleLlmFailure, spendAiRequest } from '#server/ai.ts';
import { requireSession } from '#server/auth.ts';
import { diagramsEnabled } from '#server/diagrams/access.ts';
import { diagramInstructions, readDiagramPlan } from '#server/diagrams/ai.ts';
import { error, json, parseBody } from '#server/http.ts';
import { orm } from '#server/orm.ts';
import { orgSettings } from '#server/schema.ts';

export const POST = defineHandler(async (c) => {
  const { denied, user } = requireSession(c.get('currentUser'), c.req.raw);
  if (denied) return denied;
  if (!diagramsEnabled(c.env) || user.link) return error('Diagram board is not available', 404);
  if (user.role === 'guest') return error('You do not have permission to create diagrams', 403);
  const input = v.safeParse(diagramPromptSchema, await parseBody(c.req.raw));
  if (!input.success) return error('Please check the diagram type and description. Enter between 1 and 2,000 characters.', 422);
  const { prompt, kind } = input.output;
  const org = (await orm(c.env.DB).select().from(orgSettings).where(eq(orgSettings.id, 1)).get()) ?? null;
  if (!aiAvailable(c.env, org)) return handleLlmFailure(org?.ai_enabled === 0 ? { disabled: true } : null)!;
  const spent = await spendAiRequest(c.env.DB, user.id);
  if (spent) return spent;
  // No project, document or diagram data is needed to generate a preview.
  const result = await callCloudflareOrExternalLLM(c.env, org, diagramInstructions(kind, prompt), prompt, {
    json: true,
    maxTokens: 2048,
  }).catch(() => null);
  if (!result?.text) return error('Could not connect to AI. Please try again later.', 502, 'AI_UPSTREAM_ERROR');
  const plan = readDiagramPlan(result.text, kind);
  if (!plan)
    return error('Could not interpret the diagram connections. Describe the steps and branches more specifically and regenerate.', 502, 'INVALID_DIAGRAM_PLAN');
  return json({ plan, provider: result.provider }, 200, { 'Cache-Control': 'private, no-store' });
});
