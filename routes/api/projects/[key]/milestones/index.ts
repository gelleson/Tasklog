import { defineHandler } from 'void';
import { error, json } from '#server/http.ts';
import { MAX_LIST_ROWS_PER_PROJECT, MAX_NAME_LENGTH, requireProject, withProjectBody } from '#server/projects.ts';
import { isIssueDate } from '#server/time-of-day.ts';

const MAX_DESCRIPTION_LENGTH = 1000;

export const POST = defineHandler(async (c) =>
  withProjectBody(c, await requireProject(c, 'NOT_FOUND'), async ({ env, project, body }) => {
    if (!body.name) return error('Please enter a Milestone name', 400);
    const name = String(body.name).trim();
    if (name.length > MAX_NAME_LENGTH) return error(`Milestone name must be ${MAX_NAME_LENGTH} characters or fewer`, 400);
    const description = String(body.description || '');
    if (description.length > MAX_DESCRIPTION_LENGTH) return error(`Description must be ${MAX_DESCRIPTION_LENGTH} characters or fewer`, 400);
    const startDate = body.start_date || '';
    const releaseDueDate = body.release_due_date || '';
    if (![startDate, releaseDueDate].every((date) => date === '' || isIssueDate(date))) {
      return error('Date must be in YYYY-MM-DD format', 400);
    }
    // Counting in the INSERT itself keeps parallel requests from passing the limit together.
    const res = await env.DB.prepare(
      `INSERT INTO milestones (project_id, name, description, start_date, release_due_date)
         SELECT ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM milestones WHERE project_id = ?) < ?`
    )
      .bind(project.id, name, description, startDate, releaseDueDate, project.id, MAX_LIST_ROWS_PER_PROJECT)
      .run();
    if (!res.meta.changes) {
      return error(`A Project can have up to ${MAX_LIST_ROWS_PER_PROJECT} Milestones`, 400, 'LIMIT_EXCEEDED');
    }
    return json(
      {
        milestone: {
          id: res.meta.last_row_id,
          project_id: project.id,
          name: body.name,
          start_date: startDate,
          release_due_date: releaseDueDate,
        },
      },
      201
    );
  })
);
