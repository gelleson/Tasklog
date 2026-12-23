import type { CloudContext } from 'void';
import { recordAuditLog } from './audit.ts';
import type { AuditCategory } from './audit.ts';
import { parseBody } from './http.ts';
import type { RequestBody } from './types.ts';

/** What an entry builds its target from. */
export interface AuditSource {
  /** Route parameters, decoded. */
  params: Partial<Record<string, string>>;
  /** The JSON request body when the entry sets `readsBody`; empty otherwise. */
  body: RequestBody;
  /** The JSON response body, untyped like every API payload; empty for any other response. */
  result: any;
}

export interface AuditEntry {
  category: AuditCategory;
  action: string | ((source: AuditSource) => string);
  /** A readable name for what changed, such as `TASK-12` or `TASK / Member #3`, never a URL. */
  target: (source: AuditSource) => string;
  /** The handler consumes the request body, so the middleware keeps a copy only for the entries that set this. */
  readsBody?: true;
}

function text(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
}

/** `label #id`, or the bare label when the id is unknown. */
function numbered(label: string, id: unknown): string {
  return text(id) ? `${label} #${text(id)}` : label;
}

/** `label name` when the name is known, otherwise `label #id`. */
function named(label: string, name: unknown, id: unknown): string {
  return text(name) ? `${label} ${text(name)}` : numbered(label, id);
}

function projectOf(s: AuditSource): string {
  return text(s.result?.project?.project_key) || (s.params.key ?? '').toUpperCase();
}

function inProject(s: AuditSource, item: string): string {
  return `${projectOf(s)} / ${item}`;
}

function issueOf(s: AuditSource): string {
  return text(s.result?.issue?.issue_key) || (s.params.key ?? '').toUpperCase();
}

function wikiOf(s: AuditSource): string {
  const ref = s.params.wiki ?? '';
  return named('Wiki', s.result?.wiki?.name ?? (/^\d+$/.test(ref) ? '' : ref), ref);
}

function importedProjects(s: AuditSource): string {
  const results: unknown[] = Array.isArray(s.result?.projects) ? s.result.projects : [s.result];
  return results.map((r: any) => text(r?.project?.project_key)).join(', ');
}

/** A project setting list (categories, statuses, ...) gains an item; `field` names the item in the response. */
function settingAdded(action: string, label: string, field: string): AuditEntry {
  return { category: 'project', action, target: (s) => inProject(s, named(label, s.result?.[field]?.name, s.result?.[field]?.id)) };
}

function settingUpdated(action: string, label: string, field: string): AuditEntry {
  return { category: 'project', action, target: (s) => inProject(s, named(label, s.result?.[field]?.name, s.params.id)) };
}

function settingRemoved(action: string, label: string): AuditEntry {
  return { category: 'project', action, target: (s) => inProject(s, numbered(label, s.params.id)) };
}

const proj = (action: AuditEntry['action'], target = projectOf, readsBody?: true): AuditEntry => ({
  category: 'project',
  action,
  target,
  ...(readsBody ? { readsBody } : {}),
});
const issueEntry = (action: AuditEntry['action'], target = issueOf): AuditEntry => ({ category: 'issue', action, target });

const PROJECT_SETTINGS: [string, string, string, string, string][] = [
  ['categories', 'Add category', 'Delete category', 'Category', 'category'],
  ['custom-fields', 'Add custom field', 'Delete custom field', 'Custom field', 'customField'],
  ['issue-types', 'Add issue type', 'Delete issue type', 'Issue type', 'issueType'],
  ['statuses', 'Add status', 'Delete status', 'Status', 'status'],
  ['milestones', 'Add milestone', 'Delete milestone', 'Milestone', 'milestone'],
  ['templates', 'Add issue template', 'Delete issue template', 'Template', 'template'],
];

const projectUpdated = proj('Update project settings');
const projectDeleted = proj('Delete project');

/**
 * The audit log entry of every state-changing API route that does not record its own, keyed by `METHOD pattern`
 * with the pattern Void derives from the route file: `routes/api/issues/[key]/index.ts` is `/api/issues/:key`,
 * `[...wiki]` is `:wiki{.+}` and `[...]` is `*`. `middleware/01.api.ts` records one row when such a route
 * answers 2xx. tests/unit/audit.test.ts fails for any POST, PUT, PATCH or DELETE handler that is neither
 * listed here nor exempt below.
 */
export const AUDIT_ROUTES: Readonly<Partial<Record<string, AuditEntry>>> = {
  'POST /api/diagrams': proj('Create diagram', (s) => numbered('Diagram', s.params.id ?? s.result?.diagram?.id)),
  'POST /api/diagrams/compose': proj('Create diagram', (s) => numbered('Diagram', s.result?.diagram?.id)),
  'POST /api/diagrams/:id/content': proj('Save diagram revision', (s) => numbered('Diagram', s.params.id)),
  'PATCH /api/diagrams/:id': proj('Update diagram settings', (s) => numbered('Diagram', s.params.id ?? s.result?.diagram?.id)),
  'POST /api/diagrams/:id/anchors': proj('Add diagram anchor', (s) => numbered('Diagram', s.params.id ?? s.result?.diagram?.id)),
  'POST /api/diagrams/:id/blobs': proj('Save diagram data', (s) => numbered('Diagram', s.params.id ?? s.result?.diagram?.id)),
  'POST /api/diagrams/:id/copy': proj('Copy diagram', (s) => numbered('Diagram', s.params.id ?? s.result?.diagram?.id)),
  'POST /api/diagrams/:id/preview': proj('Finalize diagram preview', (s) => numbered('Diagram', s.params.id ?? s.result?.diagram?.id)),
  'POST /api/diagrams/:id/restore': proj('Restore diagram revision', (s) => numbered('Diagram', s.params.id ?? s.result?.diagram?.id)),
  'PUT /api/diagrams/:id/revisions/:rev/votes/:anchor': proj(
    'Update diagram vote',
    (s) => `${numbered('Diagram', s.params.id)} / ${numbered('Rev', s.params.rev)} / ${numbered('Anchor', s.params.anchor)}`
  ),
  'POST /api/diagrams/:id/revisions': proj('Save diagram revision', (s) => numbered('Diagram', s.params.id ?? s.result?.diagram?.id)),
  'PATCH /api/diagram-spaces/:id': proj('Update diagram space owner', (s) => numbered('Diagram space', s.params.id)),
  'POST /api/diagram-spaces': proj('Create shared diagram space', (s) => numbered('Diagram space', s.result?.space?.id)),
  'PUT /api/diagram-spaces/:id/members/:userId': proj(
    'Update diagram member role',
    (s) => `${numbered('Diagram space', s.params.id)} / ${numbered('Member', s.params.userId)}`
  ),
  'DELETE /api/diagram-spaces/:id/members/:userId': proj(
    'Remove diagram member role',
    (s) => `${numbered('Diagram space', s.params.id)} / ${numbered('Member', s.params.userId)}`
  ),
  'POST /api/diagrams/:id/public-crops': proj('Share fixed diagram region', (s) => numbered('Diagram', s.params.id)),
  'DELETE /api/diagrams/:id/public-crops/:cropId': proj('Revoke shared diagram region', (s) => numbered('Diagram', s.params.id)),
  'POST /api/diagrams/:id/issues': issueEntry('Add issue from diagram'),
  'POST /api/diagrams/:id/links': proj('Link issue to diagram', (s) => numbered('Diagram', s.params.id)),
  'PATCH /api/diagrams/:id/links/:link': proj('Update diagram issue link anchor', (s) => numbered('Diagram', s.params.id)),
  'DELETE /api/diagrams/:id/links/:link': proj('Unlink issue from diagram', (s) => numbered('Diagram', s.params.id)),
  'POST /api/diagrams/:id/threads': proj('Add diagram review comment', (s) => numbered('Diagram', s.params.id)),
  'POST /api/diagrams/:id/threads/:thread/messages': proj('Reply to diagram review comment', (s) => numbered('Diagram', s.params.id)),
  'PATCH /api/diagrams/:id/threads/:thread': proj('Update diagram review thread status', (s) => numbered('Diagram', s.params.id)),

  'POST /api/connector/grants': {
    category: 'auth',
    action: (s) => (s.result?.decision === 'allow' ? 'Allow AI connection' : 'Deny AI connection'),
    target: (s) => text(s.result?.client),
  },
  'PATCH /api/connector/grants/:id': { category: 'auth', action: 'Update AI connection scope', target: (s) => numbered('Connection', s.params.id) },
  'DELETE /api/connector/grants/:id': { category: 'auth', action: 'Revoke AI connection', target: (s) => numbered('Connection', s.params.id) },
  'POST /api/projects': proj('Create project'),
  'PATCH /api/projects/:key': projectUpdated,
  'DELETE /api/projects/:key': projectDeleted,
  // The catch-all forwards `/api/projects/:key/` (trailing slash) to the project handlers and answers 404 otherwise.
  'PATCH /api/projects/:key/*': projectUpdated,
  'DELETE /api/projects/:key/*': projectDeleted,
  'POST /api/projects/:key/members': proj(
    (s) => (s.body.team_id === undefined ? 'Add project member' : 'Add team members to project'),
    (s) =>
      inProject(s, s.body.team_id === undefined ? numbered('Member', s.body.user_id) : named('Team', s.result?.team, s.body.team_id)),
    true
  ),
  'DELETE /api/projects/:key/members/:id': proj('Remove project member', (s) => inProject(s, numbered('Member', s.params.id))),
  ...Object.fromEntries(
    PROJECT_SETTINGS.flatMap(([slug, addAction, delAction, label, field]) => [
      [`POST /api/projects/:key/${slug}`, settingAdded(addAction, label, field)],
      [`DELETE /api/projects/:key/${slug}/:id`, settingRemoved(delAction, label)],
    ])
  ),

  'PATCH /api/projects/:key/statuses/:id': settingUpdated('Update status', 'Status', 'status'),
  'PATCH /api/projects/:key/categories/:id': settingUpdated('Update category', 'Category', 'category'),
  'PUT /api/projects/:key/statuses/order': proj('Reorder statuses'),
  'PUT /api/projects/:key/categories/order': proj('Reorder categories'),
  'POST /api/projects/:key/shares': proj('Create project share link', (s) => inProject(s, numbered('Share link', s.result?.link?.id))),
  'DELETE /api/projects/:key/shares/:id': proj('Delete project share link', (s) => inProject(s, numbered('Share link', s.params.id))),

  'POST /api/projects/:key/issues': issueEntry('Add issue'),
  'PATCH /api/issues/:key': issueEntry('Update issue'),
  'PATCH /api/issues/:key/ball': issueEntry('Change ball holder'),
  'DELETE /api/issues/:key': issueEntry('Delete issue'),
  'POST /api/issues/:key/comments': issueEntry('Add comment', (s) => `${issueOf(s)} / ${numbered('Comment', s.result?.commentId)}`),
  'PATCH /api/issues/:key/comments/:id': issueEntry('Edit comment', (s) => `${issueOf(s)} / ${numbered('Comment', s.params.id)}`),
  'DELETE /api/issues/:key/comments/:id': issueEntry('Delete comment', (s) => `${issueOf(s)} / ${numbered('Comment', s.params.id)}`),
  'POST /api/issues/:key/relations': issueEntry('Add related issue', (s) => `${issueOf(s)} / Related ${text(s.result?.related?.issue_key)}`),
  'DELETE /api/issues/:key/relations/:id': issueEntry('Remove related issue', (s) => `${issueOf(s)} / ${numbered('Relation', s.params.id)}`),
  'POST /api/issues/:key/checklists': issueEntry(
    'Add checklist',
    (s) => `${issueOf(s)} / ${numbered('Checklist', s.result?.checklist?.id)}`
  ),
  'PATCH /api/issues/:key/checklists/:id': issueEntry(
    'Edit checklist',
    (s) => `${issueOf(s)} / ${numbered('Checklist', s.params.id)}`
  ),
  'DELETE /api/issues/:key/checklists/:id': issueEntry(
    'Delete checklist',
    (s) => `${issueOf(s)} / ${numbered('Checklist', s.params.id)}`
  ),
  'POST /api/issues/:key/checklists/:id/items': issueEntry(
    'Add checklist item',
    (s) => `${issueOf(s)} / ${numbered('Item', s.result?.item?.id)}`
  ),
  'PATCH /api/issues/:key/checklist-items/:id': issueEntry(
    'Update checklist item',
    (s) => `${issueOf(s)} / ${numbered('Item', s.params.id)}`
  ),
  'DELETE /api/issues/:key/checklist-items/:id': issueEntry(
    'Delete checklist item',
    (s) => `${issueOf(s)} / ${numbered('Item', s.params.id)}`
  ),
  'POST /api/issues/:key/share': issueEntry('Set external share link'),
  'DELETE /api/issues/:key/share': issueEntry('Delete external share link'),
  'POST /api/projects/:key/issues/batch': issueEntry('Batch create issues', (s) => inProject(s, `${text(s.result?.created)} items`)),
  'POST /api/projects/:key/issues/bulk': issueEntry(
    (s) => (s.result?.deleted === undefined ? 'Bulk update issues' : 'Bulk delete issues'),
    (s) => inProject(s, `${text(s.result?.deleted ?? s.result?.updated)} items`)
  ),

  'POST /api/projects/:key/wikis': { category: 'wiki', action: 'Create Wiki page', target: (s) => inProject(s, wikiOf(s)) },
  'PATCH /api/projects/:key/wikis/:wiki{.+}': { category: 'wiki', action: 'Update Wiki page', target: (s) => inProject(s, wikiOf(s)) },
  'DELETE /api/projects/:key/wikis/:wiki{.+}': { category: 'wiki', action: 'Delete Wiki page', target: (s) => inProject(s, wikiOf(s)) },
  'POST /api/projects/:key/documents': {
    category: 'wiki',
    action: 'Create document',
    target: (s) => inProject(s, named('Document', s.result?.document?.title, s.result?.document?.id)),
  },
  'PATCH /api/projects/:key/documents/:id': {
    category: 'wiki',
    action: 'Update document',
    target: (s) => inProject(s, named('Document', s.result?.document?.title, s.params.id)),
  },
  'DELETE /api/projects/:key/documents/:id': {
    category: 'wiki',
    action: 'Delete document',
    target: (s) => inProject(s, numbered('Document', s.params.id)),
  },

  'POST /api/projects/:key/files/folder': {
    category: 'file',
    action: 'Create folder',
    target: (s) => {
      const parent = text(s.result?.folder?.folder_path);
      return inProject(s, `Folder ${parent === '/' ? '' : parent}/${text(s.result?.folder?.filename)}`);
    },
  },
  'POST /api/projects/:key/files/upload': {
    category: 'file',
    action: 'Upload file',
    target: (s) => inProject(s, named('File', s.result?.attachment?.filename, s.result?.attachment?.id)),
  },
  'PATCH /api/attachments/:id': {
    category: 'file',
    action: 'Update file',
    target: (s) => named('File', s.result?.attachment?.filename, s.params.id),
  },
  'DELETE /api/attachments/:id': { category: 'file', action: 'Delete file', target: (s) => numbered('File', s.params.id) },
  'POST /api/projects/:key/files/shares': {
    category: 'file',
    action: 'Create file share link',
    target: (s) => inProject(s, `${numbered('Share link', s.result?.link?.id)} (${text(s.result?.link?.filenames?.join(', '))})`),
  },
  'DELETE /api/projects/:key/files/shares/:id': {
    category: 'file',
    action: 'Delete file share link',
    target: (s) => inProject(s, numbered('Share link', s.params.id)),
  },

  'POST /api/projects/:key/releases': proj('Register release', (s) => inProject(s, text(s.result?.release?.tag))),
  'PATCH /api/projects/:key/releases/:id': proj('Change release milestone', (s) => inProject(s, text(s.result?.release?.tag))),
  'DELETE /api/projects/:key/releases/:id': proj('Delete release', (s) => inProject(s, text(s.result?.release?.tag))),
  'POST /api/projects/:key/git/repos': {
    category: 'git',
    action: 'Connect Git repository',
    target: (s) => inProject(s, `${text(s.result?.repo?.owner)}/${text(s.result?.repo?.repo)}`),
  },
  'PATCH /api/projects/:key/git/repos/:id': {
    category: 'git',
    action: 'Update Git repository settings',
    target: (s) => {
      const owner = text(s.result?.repo?.owner);
      const repo = text(s.result?.repo?.repo);
      return inProject(s, owner && repo ? `${owner}/${repo}` : numbered('Repository', s.params.id));
    },
  },
  'DELETE /api/projects/:key/git/repos/:id': {
    category: 'git',
    action: 'Disconnect Git repository',
    target: (s) => inProject(s, numbered('Repository', s.params.id)),
  },

  'POST /api/projects/:key/webhooks': {
    category: 'webhook',
    action: 'Add Webhook',
    target: (s) => inProject(s, named('Webhook', s.result?.webhook?.name, s.result?.webhook?.id)),
  },
  'PATCH /api/projects/:key/webhooks/:id': {
    category: 'webhook',
    action: 'Update Webhook',
    target: (s) => inProject(s, numbered('Webhook', s.params.id)),
  },
  'DELETE /api/projects/:key/webhooks/:id': {
    category: 'webhook',
    action: 'Delete Webhook',
    target: (s) => inProject(s, numbered('Webhook', s.params.id)),
  },

  'POST /api/projects/:key/recurring-issues': {
    category: 'project',
    action: 'Add recurring issue',
    target: (s) => inProject(s, named('Recurring issue', s.result?.rule?.name, s.result?.rule?.id)),
  },
  'PATCH /api/projects/:key/recurring-issues/:id': {
    category: 'project',
    action: 'Update recurring issue',
    target: (s) => inProject(s, named('Recurring issue', s.result?.rule?.name, s.params.id)),
  },
  'DELETE /api/projects/:key/recurring-issues/:id': {
    category: 'project',
    action: 'Delete recurring issue',
    target: (s) => inProject(s, numbered('Recurring issue', s.params.id)),
  },
  'POST /api/projects/:key/recurring-issues/:id/run': {
    category: 'issue',
    action: 'Run recurring issue manually',
    target: (s) => text(s.result?.issue?.issue_key) || inProject(s, numbered('Recurring issue', s.params.id)),
  },

  'POST /api/projects/:key/import/csv': {
    category: 'import',
    action: 'Import issues from CSV',
    target: (s) => inProject(s, `${text(s.result?.imported)} items`),
  },
  'POST /api/migration/json/import': { category: 'import', action: 'Import projects from JSON', target: importedProjects },

  'POST /api/teams': { category: 'team', action: 'Create team', target: (s) => text(s.result?.team?.name) },
  'DELETE /api/teams/:id': { category: 'team', action: 'Delete team', target: (s) => numbered('Team', s.params.id) },
  'POST /api/teams/:id/members': {
    category: 'team',
    action: 'Add team member',
    target: (s) => `${numbered('Team', s.params.id)} / ${numbered('Member', s.body.user_id)}`,
    readsBody: true,
  },
  'DELETE /api/teams/:id/members/:userId': {
    category: 'team',
    action: 'Remove team member',
    target: (s) => `${numbered('Team', s.params.id)} / ${numbered('Member', s.params.userId)}`,
  },

  'POST /api/users': { category: 'user', action: 'Add user', target: (s) => text(s.result?.user?.email) },
  'POST /api/ai/diagram': { category: 'ai', action: 'Generate diagram with AI', target: () => 'Diagram board' },
  'POST /api/ai/review': {
    category: 'ai',
    action: 'Run AI text review',
    target: (s) => (s.body.target === 'issue' ? 'Issue description' : 'Comment'),
    readsBody: true,
  },
};

const RECORDS_ITS_OWN = 'the handler records its own audit log row';
const NOT_FOUND_ONLY = 'only ever answers 404';

/** State-changing routes the middleware does not log, each with the reason. */
export const AUDIT_EXEMPT_ROUTES: Readonly<Record<string, string>> = {
  'PUT /api/diagrams/:id/subscription': 'personal bookkeeping: subscribes the current user only',
  'PATCH /api/diagrams/:id/subscription': 'personal bookkeeping: marks revisions read for the current user only',
  'POST /api/diagrams/resolve': 'read-only batch: resolves previews without changing diagrams',
  'POST /api/issues/:key/comments/:id/reply': RECORDS_ITS_OWN,
  'POST /api/issues/:key/comments/:id/reaction': RECORDS_ITS_OWN,
  'PATCH /api/org': RECORDS_ITS_OWN,
  'PATCH /api/space': RECORDS_ITS_OWN,
  'POST /api/org/scim-token': RECORDS_ITS_OWN,
  'POST /api/org/updates/apply': RECORDS_ITS_OWN,
  'POST /api/org/updates/notice': 'personal bookkeeping: claims a release notice once',
  'POST /api/ai/chat': RECORDS_ITS_OWN,
  'POST /api/ai/summarize-issue': RECORDS_ITS_OWN,
  'POST /api/stars': 'personal bookkeeping: starring',
  'POST /api/projects/:key/pin': "personal bookkeeping: pins a project in the user's own list",
  'POST /api/issues/:key/watch': 'personal bookkeeping: watch toggle',
  'POST /api/issues/:key/mute': 'personal bookkeeping: mutes notifications for an issue',
  'DELETE /api/issues/:key/mute': 'personal bookkeeping: unmutes notifications for an issue',
  'PATCH /api/dashboard/work': 'personal bookkeeping: updates private work items',
  'POST /api/notifications/:id/state': 'personal bookkeeping: changes a notification and private pin',
  'POST /api/notifications/:id/read': 'personal bookkeeping: marks a notification read',
  'POST /api/notifications/:id/unread': 'personal bookkeeping: marks a notification unread',
  'POST /api/notifications/:id/snooze': 'personal bookkeeping: snoozes or unsnoozes a notification',
  'POST /api/notifications/read-filtered': 'personal bookkeeping: marks a filtered set of notifications read',
  'POST /api/notifications/read-all': 'personal bookkeeping: marks notifications read',
  'PATCH /api/notifications/preferences': 'personal bookkeeping: updates notification mode',
  'POST /api/filters': 'personal bookkeeping: a saved search only its owner sees',
  'DELETE /api/filters/:id': 'personal bookkeeping: a saved search only its owner sees',
  'POST /api/ai/prompts': 'personal bookkeeping: a saved prompt only its owner sees',
  'DELETE /api/ai/prompts/:id': 'personal bookkeeping: a saved prompt only its owner sees',
  'POST /api/projects/:key/webhooks/:id/test': 'connection test: sends a sample delivery',
  'POST /api/org/email-test': 'connection test: sends a test mail',
  'POST /api/connector/register': 'stateless public OAuth client registration',
  'POST /api/connector/token': 'exchanges a grant approved and audited in the browser',
  'POST /api/connector/mcp': 'individual operations and event subscriptions are audited by their handlers',
  'DELETE /api/connector/mcp': 'only answers 405 Method Not Allowed',
  'POST /api/mcp': 'in-process MCP router; each tool call is audited as the route it reaches (routes/api/mcp.ts)',
  'DELETE /api/mcp': 'only answers 405 Method Not Allowed',
  'POST /api/webhooks/github':
    "inbound GitHub delivery, signed with the webhook secret rather than made by a Tasklog user; the comments and status changes it makes are kept in each issue's GitHub events",
  'POST /api/share/:token/comments':
    'public client share portal comment authenticated by a share link token rather than a Tasklog user; recorded as a public comment and activity on the issue',
  'POST /api/share/:token/approve':
    'public client share portal review decision authenticated by a share link token rather than a Tasklog user; recorded on the share link and as a public comment on the issue',
  'POST /api/share/files/:token/unlock':
    'public file share password check authenticated by a share link token rather than a Tasklog user; attempts are rate limited',
  'POST /api/projects/:key/*': NOT_FOUND_ONLY,
  'PUT /api/projects/:key/*': NOT_FOUND_ONLY,
  'PUT /api/projects/:key/wikis': NOT_FOUND_ONLY,
  'PATCH /api/projects/:key/wikis': NOT_FOUND_ONLY,
  'DELETE /api/projects/:key/wikis': NOT_FOUND_ONLY,
  'POST /api/projects/:key/wikis/:wiki{.+}': NOT_FOUND_ONLY,
  'PUT /api/projects/:key/wikis/:wiki{.+}': NOT_FOUND_ONLY,
};

/** Route patterns exempt with every method, together with every pattern below them. */
export const AUDIT_EXEMPT_TREES: Readonly<Record<string, string>> = {
  '/api/auth': 'sign-in, sign-out, registration, invitation and SSO handlers record their own rows',
  '/api/users/me': "the signed-in user's own profile, password, MFA and API key handlers record their own rows",
  '/api/cli-auth': 'CLI sign-in: the approval and the key issue record their own rows',
  '/api/org/users': RECORDS_ITS_OWN,
  '/api/scim': RECORDS_ITS_OWN,
  '/api/health': 'health check',
  '/api/:path{.+}': 'answers 404 for every unknown API path',
};

/** Why `METHOD pattern` stays out of the audit log, or null when it is not exempt. */
export function auditExemption(method: string, pattern: string): string | null {
  const exact = AUDIT_EXEMPT_ROUTES[`${method} ${pattern}`] as string | undefined;
  if (exact !== undefined) return exact;
  for (const [tree, reason] of Object.entries(AUDIT_EXEMPT_TREES)) {
    if (pattern === tree || pattern.startsWith(`${tree}/`)) return reason;
  }
  return null;
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
// The entries that read the body take small JSON; a larger body is an upload or an import, which no such entry handles.
const BODY_COPY_LIMIT = 64 * 1024;

/**
 * Before the handler runs: a copy of the JSON body, when the route about to answer has an entry that reads it.
 * Hono matches every route for the URL up front, and the first one registered for the method answers.
 */
export function captureAuditBody(c: CloudContext): Promise<RequestBody> | null {
  const request = c.req.raw;
  if (!MUTATING_METHODS.has(request.method)) return null;
  const route = c.req.matchedRoutes.find((r) => r.method === request.method);
  if (!route || !AUDIT_ROUTES[`${request.method} ${route.path}`]?.readsBody) return null;
  if (Number(request.headers.get('Content-Length')) > BODY_COPY_LIMIT) return null;
  return parseBody(request.clone()).catch((err: unknown) => {
    console.error('Failed to read the request body for the audit log:', err);
    return {};
  });
}

async function jsonResult(response: Response): Promise<unknown> {
  if (!(response.headers.get('Content-Type') ?? '').includes('application/json')) return {};
  try {
    return await response.clone().json();
  } catch (err) {
    console.error('Failed to read the response body for the audit log:', err);
    return {};
  }
}

/** After the handler: one audit log row when a route with an entry answered 2xx. */
export async function recordApiAudit(c: CloudContext, body: Promise<RequestBody> | null): Promise<void> {
  const request = c.req.raw;
  const { status } = c.res;
  if (!MUTATING_METHODS.has(request.method) || c.error || status < 200 || status > 299) return;
  const pattern = c.req.routePath;
  const entry = AUDIT_ROUTES[`${request.method} ${pattern}`];
  if (!entry) {
    if (auditExemption(request.method, pattern) === null) console.error(`Audit registry has no entry for ${request.method} ${pattern}`);
    return;
  }
  try {
    const source: AuditSource = { params: c.req.param(), body: (await body) ?? {}, result: await jsonResult(c.res) };
    const user = c.get('currentUser');
    await recordAuditLog(c.env.DB, {
      user,
      category: entry.category,
      ...(user?.connector ? { details: { connector: user.connector.name } } : {}),
      action: typeof entry.action === 'string' ? entry.action : entry.action(source),
      target: entry.target(source),
      request,
    });
  } catch (err) {
    console.error(`Failed to audit ${request.method} ${pattern}:`, err);
  }
}
