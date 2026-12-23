import { and, eq } from 'drizzle-orm';
import { defineHandler } from 'void';
import { apiNotFound, digitsParam } from '#server/context.ts';
import { json, error } from '#server/http.ts';
import { orm } from '#server/orm.ts';
import { projectFallback, requireProjectAdmin } from '#server/projects.ts';
import { projectWebhooks } from '#server/schema.ts';
import { deliverSingleWebhook } from '#server/webhooks.ts';

export const POST = defineHandler(async (c) => {
  const id = digitsParam(c, 'id');
  // Only digits name a webhook; anything else is an unknown path under the project.
  if (id === null) return projectFallback(c);
  const { denied, user, project } = await requireProjectAdmin(c);
  if (denied) return denied;
  const whId = Number(id);
  // Id 0 is not an id, and this path needs one.
  if (!whId) return apiNotFound(c);

  const hook = await orm(c.env.DB)
    .select()
    .from(projectWebhooks)
    .where(and(eq(projectWebhooks.id, whId), eq(projectWebhooks.project_id, project.id)))
    .get();
  if (!hook) return error('Webhook not found', 404);
  const delivery = await deliverSingleWebhook(c.env, hook, {
    event: 'webhook.test',
    project,
    actor: user,
    payload: {
      issue_key: `${project.project_key}-0`,
      summary: `Test webhook notification from ${project.name}`,
      comment: 'This is a webhook connectivity test from Tasklog.',
    },
  });
  return json({ delivery });
});
