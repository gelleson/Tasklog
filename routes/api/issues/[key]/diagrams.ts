import { defineHandler } from 'void';
import { apiContext } from '#server/context.ts';
import { diagramsEnabled } from '#server/diagrams/access.ts';
import { readIssueDiagrams } from '#server/diagrams/links.ts';
import { error, json } from '#server/http.ts';
import { requireIssue } from '#server/issues.ts';

export const GET = defineHandler(async (c) => {
  const { env } = apiContext(c);
  const { denied, user, issue, role } = await requireIssue(c);
  if (denied) return denied;
  if (!diagramsEnabled(env) || user.link) return error('Diagrams are not available', 404);
  return json(await readIssueDiagrams(env.DB, issue.id, user, role), 200, { 'Cache-Control': 'private, no-store' });
});
