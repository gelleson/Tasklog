import { defineHandler } from 'void';
import { createColorOrderedResource, requireProject } from '#server/projects.ts';

export const POST = defineHandler(async (c) =>
  createColorOrderedResource(c, await requireProject(c, 'NOT_FOUND'), {
    table: 'categories',
    key: 'category',
    emptyNameError: 'Please enter a Category name',
    defaultColor: '',
  })
);
