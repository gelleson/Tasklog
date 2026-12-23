import * as v from 'valibot';
import { defineHandler } from 'void';
import { rawParam } from '#server/context.ts';
import { error, json, parseBody } from '#server/http.ts';
import { hidesInternal, requireProject, requireProjectAdmin } from '#server/projects.ts';
import { changeReleasePlan, getRelease, releaseDetail } from '#server/releases.ts';

function missing() {
  return error('Release not found', 404, 'NOT_FOUND');
}

export const GET = defineHandler(async (c) => {
  const { denied, project, role, user } = await requireProject(c);
  if (denied) return denied;
  if (user.link || hidesInternal(user, role)) return error('You do not have permission to view releases', 403, 'FORBIDDEN');
  const row = await getRelease(c.env.DB, project.id, rawParam(c, 'id'), Boolean(project.git_enabled));
  if (!row) return missing();
  return releaseDetail(c.env.DB, row, Boolean(project.chart_enabled));
});

const editSchema = v.strictObject({ milestone_id: v.pipe(v.number(), v.safeInteger(), v.minValue(0)) });
export const PATCH = defineHandler(async (c) => {
  const { denied, project, user } = await requireProjectAdmin(c);
  if (denied) return denied;
  if (user.link || user.connector) return error('You do not have permission to modify releases', 403, 'FORBIDDEN');
  const parsed = v.safeParse(editSchema, await parseBody(c.req.raw));
  if (!parsed.success) return error('Please specify a Milestone');
  const row = await getRelease(c.env.DB, project.id, rawParam(c, 'id'), Boolean(project.git_enabled));
  if (!row) return missing();
  return changeReleasePlan(c.env.DB, row, parsed.output.milestone_id || null);
});

export const DELETE = defineHandler(async (c) => {
  const { denied, project, user } = await requireProjectAdmin(c);
  if (denied) return denied;
  if (user.link || user.connector) return error('You do not have permission to delete releases', 403, 'FORBIDDEN');
  const deleted = await c.env.DB.prepare(
    'DELETE FROM project_releases WHERE project_id=? AND id=? AND (? OR repo_id IS NULL) RETURNING id,tag'
  )
    .bind(project.id, rawParam(c, 'id'), Number(Boolean(project.git_enabled)))
    .first();
  return deleted ? json({ release: deleted }) : missing();
});
