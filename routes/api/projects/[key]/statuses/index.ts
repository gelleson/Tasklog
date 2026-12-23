import { defineHandler } from 'void';
import { createColorOrderedResource, requireProjectAdmin } from '#server/projects.ts';

export const POST = defineHandler(async (c) =>
  createColorOrderedResource(c, await requireProjectAdmin(c, 'NOT_FOUND'), {
    table: 'statuses',
    key: 'status',
    emptyNameError: 'Please enter a Status name',
    defaultColor: '#3E63DD',
    withClosed: true,
  })
);
