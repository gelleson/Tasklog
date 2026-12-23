import { defineHandler } from 'void';
import { createColorOrderedResource, requireProjectAdmin } from '#server/projects.ts';

export const POST = defineHandler(async (c) =>
  createColorOrderedResource(c, await requireProjectAdmin(c, 'NOT_FOUND'), {
    table: 'issue_types',
    key: 'issueType',
    emptyNameError: 'Please enter an Issue Type name',
    defaultColor: '#1C7ED6',
  })
);
