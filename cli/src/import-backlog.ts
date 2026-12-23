import { mkdirSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sumBy, uniq } from 'es-toolkit';
import * as v from 'valibot';
import { ApiError, UsageError, callOperation, send } from '../../spec/client.ts';
import { OPERATIONS } from '../../spec/operations.ts';
import { asText, isRecord } from '../../spec/values.ts';
import { VERSION } from '../../spec/version.ts';
import { flagOn, flagValue, parseArgs } from './args.ts';
import type { FlagSpec } from './args.ts';
import { requireConnection } from './config.ts';
import { ConnectionError, isHttpsOrLocal, isLoopback } from './http.ts';
import { writeAtomicChunks } from './import-output.ts';
import type { Io } from './io.ts';
import { renderTable } from './output.ts';

const HELP = [
  'Fetch data from Backlog API v2 (read-only) and save portable JSON or import it directly into Tasklog.',
  '',
  'Usage: tasklog import backlog [options]',
  '  -d, --domain <domain>       Backlog domain (defaults to BACKLOG_DOMAIN)',
  '      --api-key <key>         API key (- for stdin; defaults to BACKLOG_API_KEY or interactive prompt)',
  '  -p, --project <key>         Source project key(s) to migrate (repeatable or comma-separated; defaults to BACKLOG_PROJECT_KEY)',
  '      --all-projects          Include all joined projects (use --include-archived to include archived ones)',
  '      --list-projects         List joined projects only',
  '      --target-key <key>      Override target project key (single project only)',
  '      --target-name <name>    Override target project name (single project only)',
  '      --[no-]comments         Include comments and change logs (default: included)',
  '      --include-reporters     Include reporters (roleType 3 / 5) as project guests',
  '      --include-viewers       Include viewers (roleType 4 / 6) as project guests',
  '      --invite-role <role>    Role for newly invited roleType 2 users (guest / member, default: guest; admins are always member)',
  '      --allow-partial         Continue direct import even if some data is missing',
  '  -o, --out <file>            Save JSON without pushing (- for stdout; combine with --push to save and push)',
  '      --dry-run               Show counts and warnings only without saving or pushing',
  '      --json / -h, --help     Output JSON / show help',
  '',
  'Note: Only GET requests are made from your machine; your Backlog API key is never sent to Tasklog. Attachment/shared file contents and related issue links are excluded.',
  'Backlog formatting is imported verbatim without conversion. Backlog is a registered trademark of Nulab Inc. and is not affiliated with Tasklog.',
].join('\n');

const BOOL_FLAGS = new Set([
  'all-projects',
  'include-archived',
  'list-projects',
  'comments',
  'include-reporters',
  'include-viewers',
  'allow-partial',
  'push',
  'dry-run',
  'json',
  'help',
]);
const SHORT_FLAGS: Record<string, string | undefined> = { domain: 'd', project: 'p', out: 'o', help: 'h' };
const FLAGS: readonly FlagSpec[] = ['domain', 'api-key', 'project', 'target-key', 'target-name', 'invite-role', 'out', ...BOOL_FLAGS].map(
  (name) => ({
    name,
    ...(SHORT_FLAGS[name] ? { short: SHORT_FLAGS[name] } : undefined),
    ...(BOOL_FLAGS.has(name) ? { boolean: true } : undefined),
  })
);

const CHANGE_LOG_FIELDS: Record<string, readonly [string, string] | undefined> = {
  status: ['status_id', 'Status'],
  assigner: ['assignee_id', 'Assignee'],
  issueType: ['issue_type_id', 'Issue Type'],
  priority: ['priority_id', 'Priority'],
  resolution: ['resolution_id', 'Resolution'],
  summary: ['summary', 'Summary'],
  description: ['description', 'Description'],
  component: ['category_id', 'Category'],
  milestone: ['milestone_id', 'Milestone'],
  version: ['version', 'Version'],
  startDate: ['start_date', 'Start Date'],
  limitDate: ['due_date', 'Due Date'],
  estimatedHours: ['estimated_hours', 'Estimated Hours'],
  actualHours: ['actual_hours', 'Actual Hours'],
  parentIssue: ['parent_issue_id', 'Parent Issue'],
  attachment: ['attachment', 'Attachment'],
  notification: ['notification', 'Notification'],
  commit: ['commit', 'Commit'],
};
const PRIORITY_NAMES = new Map([
  ['2', 'High'],
  ['3', 'Normal'],
  ['4', 'Low'],
]);
const RESOLUTION_NAMES = new Map([
  ['0', 'Fixed'],
  ['1', "Won't Fix"],
  ['2', 'Invalid'],
  ['3', 'Duplicate'],
  ['4', 'Cannot Reproduce'],
]);
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

export type BacklogFetch = (input: string, init?: RequestInit) => Promise<Response>;
/** Runtime hooks so unit tests can substitute network calls, timers, and clock readings. */
export interface BacklogImportDeps {
  fetch: BacklogFetch;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}
const defaultDeps: BacklogImportDeps = {
  fetch: (i, init) => globalThis.fetch(i, init),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => Date.now(),
};
type BacklogGet = (apiPath: string) => Promise<unknown>;
type ProjectBundle = NonNullable<Awaited<ReturnType<typeof exportProject>>>;

const asArray = (val: unknown): unknown[] => (Array.isArray(val) ? val : []);
const asNumber = (val: unknown): number | null => (typeof val === 'number' && Number.isFinite(val) ? val : null);
const named = (val: unknown): string => asText(isRecord(val) ? val.name : val).trim();
const displayName = (u: Record<string, unknown>, fb = ''): string => asText(u.name).trim() || asText(u.userId).trim() || fb;
const bTime = (val: unknown): string =>
  typeof val === 'string' ? (/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})/.exec(val)?.slice(1, 3).join(' ') ?? '') : '';
const bDate = (val: unknown): string => (typeof val === 'string' ? (/^\d{4}-\d{2}-\d{2}/.exec(val)?.[0] ?? '') : '');
const safeHex = (val: unknown, fb: string): string =>
  typeof val === 'string' && /^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(val) ? val : fb;
const requireArr = (val: unknown, p: string): unknown[] => {
  if (!Array.isArray(val)) throw new ApiError(502, 'BACKLOG_API_ERROR', `Backlog API (${p}): expected an array response`);
  return val;
};

/** Masks raw and URL-encoded API keys before printing or throwing text. */
export function redactSecret(text: string, apiKey: string): string {
  let masked = text.replace(/([?&]apiKey=)[^&\s)'"]+/gi, '$1***');
  if (!apiKey) return masked;
  masked = masked.replaceAll(apiKey, '***');
  const enc = encodeURIComponent(apiKey);
  return enc === apiKey ? masked : masked.replaceAll(enc, '***');
}

const isStdHost = (h: string): boolean =>
  ['backlog.com', 'backlog.jp', 'backlogtool.com'].some((d) => h === d || h.endsWith(`.${d}`)) || isLoopback(h);

/** Validates and normalizes a Backlog space domain or origin URL. */
export function normalizeBacklogOrigin(raw: string): { origin: string; host: string; hostname: string } {
  const trimmed = raw.trim();
  if (!trimmed) throw new UsageError('Specify the Backlog domain with --domain (e.g. example.backlog.com) or BACKLOG_DOMAIN');
  let url: URL;
  try {
    url = new URL(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    throw new UsageError(`Invalid Backlog domain format: ${trimmed}`);
  }
  if (!isHttpsOrLocal(url)) throw new UsageError('Backlog domain must use https:// (or localhost)');
  if (url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== ''))
    throw new UsageError('Specify the domain without paths or query strings, e.g. example.backlog.com');
  return { origin: url.origin, host: url.host, hostname: url.hostname };
}

function createBacklogClient(origin: string, apiKey: string, io: Io, deps: BacklogImportDeps): BacklogGet {
  let nextSearchAt = 0;
  const isSearch = (p: string) => p.startsWith('/issues?') || p.startsWith('/issues/count?') || p.startsWith('/wikis?');
  const rateWaitMs = (h: Headers): number => {
    const ra = Number(h.get('Retry-After'));
    if (Number.isFinite(ra) && ra > 0) return Math.min(Math.max(ra * 1000, 1_000), 120_000);
    const rs = Number(h.get('X-RateLimit-Reset'));
    if (Number.isFinite(rs) && rs > 0) return Math.min(Math.max(rs * 1000 - deps.now() + 1000, 1_000), 120_000);
    return 60_000;
  };
  return async (apiPath: string): Promise<unknown> => {
    const url = `${origin}/api/v2${apiPath}`;
    const search = isSearch(apiPath);
    for (let retries = 0, rateWaits = 0; ;) {
      if (search) {
        const wait = nextSearchAt - deps.now();
        if (wait > 0) await deps.sleep(wait);
        nextSearchAt = deps.now() + 1_000;
      }
      let res: Response;
      let text: string;
      try {
        res = await deps.fetch(url, {
          method: 'GET',
          redirect: 'manual',
          headers: { Accept: 'application/json', 'Backlog-API-Key': apiKey, 'User-Agent': `tasklog-cli/${VERSION}` },
          signal: AbortSignal.timeout(30_000),
        });
        if (res.status >= 300 && res.status < 400)
          throw new ConnectionError(origin, new Error(`Redirects from Backlog API are not allowed (${res.status})`));
        text = await res.text();
      } catch (err) {
        if (err instanceof ConnectionError) throw err;
        if (retries >= 7) {
          const msg =
            err instanceof Error && err.cause instanceof Error && err.cause.message !== err.message
              ? `${err.message}: ${err.cause.message}`
              : err instanceof Error
                ? err.message
                : String(err);
          throw new ConnectionError(origin, new Error(redactSecret(msg, apiKey)));
        }
        await deps.sleep(Math.min(1_000 * 2 ** retries++, 30_000));
        continue;
      }
      if (res.status === 429 && rateWaits++ < 6) {
        const waitMs = rateWaitMs(res.headers);
        io.err(`Backlog API rate limit reached; waiting ${Math.ceil(waitMs / 1000)}s...`);
        await deps.sleep(waitMs);
        continue;
      }
      if ([502, 503, 504].includes(res.status) && retries < 7) {
        await deps.sleep(Math.min(1_000 * 2 ** retries++, 30_000));
        continue;
      }
      if (!res.ok) {
        let msg = '';
        try {
          const parsed: unknown = JSON.parse(text);
          const first = isRecord(parsed) ? asArray(parsed.errors).at(0) : undefined;
          if (isRecord(first)) msg = asText(first.message).trim();
        } catch {
          msg = '';
        }
        throw new ApiError(
          res.status,
          'BACKLOG_API_ERROR',
          `Backlog API (${apiPath}): ${redactSecret((msg || text).replace(/\s+/g, ' ').trim(), apiKey).slice(0, 200) || `HTTP ${res.status}`}`
        );
      }
      try {
        return JSON.parse(text);
      } catch {
        throw new ApiError(res.status, 'BACKLOG_API_ERROR', `Backlog API (${apiPath}): received a non-JSON response`);
      }
    }
  };
}

function buildCustomFieldMapper(rawDefs: unknown[], projectKey: string, notes: string[]) {
  type FieldType = 'text' | 'textarea' | 'number' | 'date' | 'select';
  const definitions: { name: string; field_type: FieldType; options: string[]; required: number }[] = [];
  const byId = new Map<string, (typeof definitions)[number]>();
  const byName = new Map<string, (typeof definitions)[number]>();
  for (const item of rawDefs.filter(isRecord)) {
    const [id, name, t] = [asNumber(item.id), asText(item.name).trim(), asNumber(item.typeId) ?? 1];
    if (id === null || !name) continue;
    if (byName.has(name)) {
      notes.push(`${projectKey}: Skipped duplicate custom field definition "${name}" (ID ${id})`);
      continue;
    }
    const fieldType: FieldType =
      t === 2 ? 'textarea' : t === 3 ? 'number' : t === 4 ? 'date' : (t === 5 || t === 8) && !item.allowInput ? 'select' : 'text';
    // Tasklog applies required custom fields to every issue type, so type-scoped fields stay optional.
    const def = {
      name,
      field_type: fieldType,
      options: fieldType === 'select' ? uniq(asArray(item.items).map(named).filter(Boolean)) : [],
      required: Boolean(item.required) && asArray(item.applicableIssueTypes).length === 0 ? 1 : 0,
    };
    definitions.push(def);
    byId.set(String(id), def);
    byName.set(name, def);
  }
  return { definitions, byId, byName };
}

function extractCustomFields(rawFields: unknown[], mapper: ReturnType<typeof buildCustomFieldMapper>): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const raw of rawFields.filter(isRecord)) {
    const id = asNumber(raw.id);
    const def = id !== null ? mapper.byId.get(String(id)) : mapper.byName.get(asText(raw.name).trim());
    if (!def) continue;
    if (def.field_type === 'number') {
      const n = asNumber(raw.value) ?? (typeof raw.value === 'string' && raw.value.trim() ? Number(raw.value) : Number.NaN);
      if (Number.isFinite(n)) out[def.name] = n;
    } else if (def.field_type === 'date') {
      const d = bDate(raw.value);
      if (d) out[def.name] = d;
    } else if (def.field_type === 'select') {
      const selected = named(raw.value);
      if (selected) {
        if (!def.options.includes(selected)) def.options.push(selected);
        out[def.name] = selected;
      }
    } else {
      const other = asText(raw.otherValue).trim();
      if (!Array.isArray(raw.value) && typeof raw.value === 'string' && !other) {
        if (raw.value.length > 0) out[def.name] = raw.value;
      } else {
        const parts = (Array.isArray(raw.value) ? raw.value.map(named) : [named(raw.value)]).filter(Boolean);
        if (other && !parts.includes(other)) parts.push(other);
        if (parts.length > 0) out[def.name] = parts.join(', ');
      }
    }
  }
  return out;
}

function mapNamedItems<T>(
  raw: unknown[],
  build: (row: Record<string, unknown>, name: string, id: number | null, index: number) => T,
  sort = false
) {
  const rows = raw.filter(isRecord);
  if (sort) rows.sort((a, b) => (asNumber(a.displayOrder) ?? 0) - (asNumber(b.displayOrder) ?? 0));
  const items: T[] = [];
  const nameById = new Map<string, string>();
  for (const row of rows) {
    const name = asText(row.name).trim();
    if (!name) continue;
    const id = asNumber(row.id);
    if (id !== null) nameById.set(String(id), name);
    items.push(build(row, name, id, items.length));
  }
  return { items, nameById };
}

function buildMembers(
  rawMembers: unknown[],
  rawAdmins: unknown[],
  actualKey: string,
  inviteRole: 'guest' | 'member',
  includeReporters: boolean,
  includeViewers: boolean,
  notes: string[]
) {
  const adminRefs = new Set(rawAdmins.filter(isRecord).flatMap((a) => (asNumber(a.id) !== null ? [String(a.id)] : [])));
  const users = new Map<
    string,
    { ref: string; name: string; email: string; role: 'member' | 'guest'; project_role: 'admin' | 'member' | 'guest' }
  >();
  const userNameById = new Map<string, string>();
  const seen = new Set<string>();
  const stats = { includedReporter: 0, includedViewer: 0, excludedReporter: 0, excludedViewer: 0, unknown: 0 };
  const role2Refs = new Set<string>();
  const recordName = (u: unknown): void => {
    const uid = isRecord(u) ? asNumber(u.id) : null;
    if (uid !== null && isRecord(u) && !userNameById.has(String(uid))) userNameById.set(String(uid), displayName(u, String(uid)));
  };
  for (const [fromAdmin, list] of [
    [false, rawMembers],
    [true, rawAdmins],
  ] as const) {
    for (const u of list.filter(isRecord)) {
      const uid = asNumber(u.id);
      if (uid === null) continue;
      const ref = String(uid);
      recordName(u);
      if (seen.has(ref)) continue;
      seen.add(ref);
      const [name, email, rt] = [
        displayName(u, ref),
        asText(u.mailAddress).trim().toLowerCase(),
        asNumber(u.roleType) ?? (fromAdmin ? 1 : null),
      ];
      if (rt === 1 || adminRefs.has(ref))
        users.set(ref, { ref, name, email, role: 'member', project_role: adminRefs.has(ref) ? 'admin' : 'member' });
      else if (rt === 2) {
        if (email) role2Refs.add(ref);
        users.set(ref, { ref, name, email, role: inviteRole, project_role: 'member' });
      } else if (((rt === 3 || rt === 5) && includeReporters) || ((rt === 4 || rt === 6) && includeViewers)) {
        if (email) stats[rt === 3 || rt === 5 ? 'includedReporter' : 'includedViewer']++;
        users.set(ref, { ref, name, email, role: 'guest', project_role: 'guest' });
      } else if (email) {
        stats[rt === 3 || rt === 5 ? 'excludedReporter' : rt === 4 || rt === 6 ? 'excludedViewer' : 'unknown']++;
      }
    }
  }
  const roleNotes: [number, string][] = [
    [
      stats.includedReporter,
      `${actualKey}: Adding ${stats.includedReporter} reporter(s) (roleType 3 / 5) as project guests (in Tasklog, guests can also edit and delete issues)`,
    ],
    [
      stats.includedViewer,
      `${actualKey}: Adding ${stats.includedViewer} viewer(s) (roleType 4 / 6) as project guests (Tasklog has no read-only role; guests can edit and delete issues)`,
    ],
    [
      stats.excludedReporter,
      `${actualKey}: Excluded ${stats.excludedReporter} reporter(s) (roleType 3 / 5) by default because Tasklog allows deleting issues (pass --include-reporters to include)`,
    ],
    [
      stats.excludedViewer,
      `${actualKey}: Excluded ${stats.excludedViewer} viewer(s) (roleType 4 / 6) by default because Tasklog has no read-only role (pass --include-viewers to include)`,
    ],
    [stats.unknown, `${actualKey}: Excluded ${stats.unknown} user(s) with unknown roleType from project members`],
  ];
  for (const [n, text] of roleNotes) if (n > 0) notes.push(text);
  const memberRef = (u: unknown) => {
    const uid = isRecord(u) ? asNumber(u.id) : null;
    return uid !== null && users.has(String(uid)) ? String(uid) : null;
  };
  const nonMemberLabel = (u: unknown) => {
    if (!isRecord(u)) return null;
    const uid = asNumber(u.id);
    const member = uid !== null ? users.get(String(uid)) : undefined;
    return member && member.email ? null : displayName(u, uid !== null ? String(uid) : '') || null;
  };
  return { users, userNameById, recordName, memberRef, nonMemberLabel, role2Refs };
}

async function exportProject(
  bGet: BacklogGet,
  origin: string,
  sourceKey: string,
  opts: {
    includeComments: boolean;
    includeReporters: boolean;
    includeViewers: boolean;
    inviteRole: 'guest' | 'member';
    targetKey?: string;
    targetName?: string;
  },
  io: Io,
  seenProjIds: Set<number>,
  warnings: string[],
  notes: string[],
  role2Trackers: { key: string; refs: ReadonlySet<string> }[]
) {
  const encKey = encodeURIComponent(sourceKey);
  io.err(`${sourceKey}: Fetching project settings...`);
  const getArr = async (p: string) => requireArr(await bGet(p), p);
  const getOptArr = async (p: string, msg: string): Promise<unknown[]> => {
    try {
      return await getArr(p);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
        warnings.push(`${msg} (${err.message})`);
        return [];
      }
      throw err;
    }
  };
  const rawProj = await bGet(`/projects/${encKey}`);
  const projId = isRecord(rawProj) ? asNumber(rawProj.id) : null;
  if (!isRecord(rawProj) || projId === null)
    throw new ApiError(502, 'BACKLOG_API_ERROR', `Backlog API (/projects/${encKey}): failed to fetch project details`);
  const actualKey = asText(rawProj.projectKey).trim() || sourceKey;
  if (seenProjIds.has(projId)) {
    notes.push(`${sourceKey}: Skipped duplicate project ${actualKey} (ID: ${projId})`);
    return null;
  }
  seenProjIds.add(projId);

  const reqLists: unknown[][] = [];
  for (const suffix of ['issueTypes', 'statuses', 'categories', 'versions', 'users'])
    reqLists.push(await getArr(`/projects/${encKey}/${suffix}`));
  const [rawTypes, rawStatuses, rawCategories, rawVersions, rawMembers] = reqLists;
  const rawAdmins = await getOptArr(`/projects/${encKey}/administrators`, `${actualKey}: Could not fetch administrators; treating as member`);
  const rawCustomFields = await getOptArr(
    `/projects/${encKey}/customFields`,
    `${actualKey}: Could not fetch custom field definitions; skipping custom fields`
  );
  const rawWikiList =
    rawProj.useWiki === false
      ? []
      : await getOptArr(`/wikis?projectIdOrKey=${encKey}`, `${actualKey}: Could not fetch wiki list; skipping wikis`);

  let expectedTotal: number | null = null;
  try {
    const countRes = await bGet(`/issues/count?projectId[]=${projId}`);
    expectedTotal = isRecord(countRes) ? asNumber(countRes.count) : null;
  } catch (err) {
    if (!(err instanceof ApiError && (err.status === 403 || err.status === 404))) throw err;
  }

  const members = buildMembers(rawMembers, rawAdmins, actualKey, opts.inviteRole, opts.includeReporters, opts.includeViewers, notes);
  role2Trackers.push({ key: actualKey, refs: members.role2Refs });
  const { items: issueTypes, nameById: typeNameById } = mapNamedItems(
    rawTypes,
    (t, name, _id, i) => ({ name, color: safeHex(t.color, '#7EA800'), display_order: i + 1 }),
    true
  );
  const { items: statuses, nameById: statusNameById } = mapNamedItems(
    rawStatuses,
    (s, name, id, i) => ({
      name,
      color: safeHex(s.color, '#4488C5'),
      display_order: i + 1,
      is_closed: id === 4 || name === '完了' || name === 'Closed' ? 1 : 0,
    }),
    true
  );
  const { items: categories, nameById: categoryNameById } = mapNamedItems(rawCategories, (_c, name) => ({ name }));
  let archivedMilestones = 0;
  const { items: milestones, nameById: milestoneNameById } = mapNamedItems(rawVersions, (ver, name) => {
    if (ver.archived === true) archivedMilestones++;
    return { name, description: asText(ver.description), start_date: bDate(ver.startDate), release_due_date: bDate(ver.releaseDueDate) };
  });

  if (archivedMilestones > 0) notes.push(`${actualKey}: Importing ${archivedMilestones} archived milestone(s) as active`);
  if (rawProj.useResolvedForChart === true)
    notes.push(`${actualKey}: "Treat Resolved as Closed" maps only closed statuses (is_closed=1) as done`);
  if (asText(rawProj.textFormattingRule) === 'backlog')
    notes.push(`${actualKey}: Project uses Backlog text formatting; imported verbatim without conversion, so rendering may differ`);

  const cfMapper = buildCustomFieldMapper(rawCustomFields, actualKey, notes);
  const allIssues: { id: number; row: Record<string, unknown> }[] = [];
  const seenIssues = new Set<number>();
  let hitGuard = false;
  for (let page = 0; page < 10_000; page++) {
    const rows = await getArr(`/issues?projectId[]=${projId}&count=100&offset=${page * 100}&sort=created&order=asc`);
    if (rows.length === 0) break;
    let added = 0;
    for (const row of rows.filter(isRecord)) {
      const id = asNumber(row.id);
      if (id !== null && !seenIssues.has(id)) {
        seenIssues.add(id);
        allIssues.push({ id, row });
        added++;
      }
    }
    if (allIssues.length % 500 === 0 || rows.length < 100) io.err(`${actualKey}: Fetching issues (${allIssues.length})...`);
    if (rows.length < 100) break;
    if (added === 0 || page === 9_999) {
      hitGuard = true;
      break;
    }
  }
  if (hitGuard || (expectedTotal !== null && expectedTotal > allIssues.length))
    warnings.push(`${actualKey}: Only fetched ${allIssues.length} / ${expectedTotal ?? `${allIssues.length}+`} issue(s)`);

  const idToKey = new Map<string, string>();
  for (const { id, row } of allIssues) {
    const ikey = asText(row.issueKey).trim();
    if (ikey) idToKey.set(String(id), ikey);
    members.recordName(row.assignee);
    members.recordName(row.createdUser);
    for (const f of asArray(row.customFields).filter(isRecord)) {
      const def = asNumber(f.id) !== null ? cfMapper.byId.get(String(f.id)) : undefined;
      if (def?.field_type === 'select' && asText(f.otherValue).trim()) {
        def.field_type = 'text';
        def.options = [];
      }
    }
  }

  const lookups: Record<string, ReadonlyMap<string, string> | undefined> = {
    status: statusNameById,
    assigner: members.userNameById,
    issueType: typeNameById,
    priority: PRIORITY_NAMES,
    resolution: RESOLUTION_NAMES,
    component: categoryNameById,
    milestone: milestoneNameById,
    version: milestoneNameById,
    parentIssue: idToKey,
  };
  const resolveVal = (raw: string, field: string) =>
    !raw ? '(unset)' : field === 'startDate' || field === 'limitDate' ? bDate(raw) || raw : (lookups[field]?.get(raw) ?? raw);

  if (opts.includeComments && allIssues.length > 0) io.err(`${actualKey}: Fetching comments (${allIssues.length} issues)...`);
  const counts = { unresolvedParents: 0, attachments: 0, shared: 0, multiCat: 0, multiMs: 0, unlinkedUsers: 0 };
  const issues = [];

  for (let idx = 0; idx < allIssues.length; idx++) {
    const { id: issueId, row: issue } = allIssues[idx];
    const issueKey = asText(issue.issueKey).trim() || `${actualKey}-${asNumber(issue.keyId) ?? idx + 1}`;
    const comments: {
      content: string;
      change_log: { field: string; label: string; old: string; new: string }[];
      author: string;
      author_ref: string | null;
      created_at: string;
    }[] = [];

    if (opts.includeComments) {
      if ((idx + 1) % 25 === 0) io.err(`${actualKey}: Fetching comments (${idx + 1}/${allIssues.length})...`);
      try {
        for (let lastId = 0; ;) {
          const page = await getArr(`/issues/${issueId}/comments?count=100&order=asc&minId=${lastId}`);
          const fresh = page.filter(isRecord).filter((c) => (asNumber(c.id) ?? 0) > lastId);
          for (const c of fresh) {
            const authorUser = isRecord(c.createdUser) ? c.createdUser : null;
            members.recordName(authorUser);
            const authorName = authorUser ? displayName(authorUser, String(asNumber(authorUser.id) ?? '')) : '';
            const authorRef = members.memberRef(authorUser);
            const changeLog = asArray(c.changeLog)
              .filter(isRecord)
              .map((entry) => {
                const rawField = asText(entry.field).trim();
                const attrId = isRecord(entry.attributeInfo) ? asNumber(entry.attributeInfo.id) : null;
                const mapped = attrId === null ? CHANGE_LOG_FIELDS[rawField] : undefined;
                const valField = attrId === null ? rawField : '';
                const [rawOld, rawNew] = [asText(entry.originalValue).trim(), asText(entry.newValue).trim()];
                const info =
                  (isRecord(entry.attachmentInfo) ? asText(entry.attachmentInfo.name).trim() : '') ||
                  (isRecord(entry.notificationInfo) ? asText(entry.notificationInfo.type).trim() : '');
                return {
                  field: mapped?.[0] ?? 'custom_fields_json',
                  label: mapped?.[1] ?? (attrId !== null ? `${rawField || 'Custom Field'} (ID:${attrId})` : rawField || 'Change'),
                  old: resolveVal(rawOld, valField),
                  new: !rawOld && !rawNew && info ? info : resolveVal(rawNew, valField),
                };
              });
            const hasLinkableEmail = authorRef !== null && Boolean(members.users.get(authorRef)?.email);
            const rawContent = asText(c.content);
            const content =
              !hasLinkableEmail && authorName
                ? rawContent
                  ? `[Author: ${authorName}]\n${rawContent}`
                  : `[Updated by: ${authorName}]`
                : rawContent;
            if (content.length > 0 || changeLog.length > 0)
              comments.push({
                content,
                change_log: changeLog,
                author: hasLinkableEmail ? authorName : '',
                author_ref: authorRef,
                created_at: bTime(c.created),
              });
          }
          const tail = fresh.at(-1);
          const tailId = tail ? asNumber(tail.id) : null;
          if (fresh.length === 0 || tailId === null || tailId <= lastId) {
            if (page.length >= 100)
              warnings.push(`${issueKey}: Comment pagination stopped early; some comments may be missing`);
            break;
          }
          if (page.length < 100) break;
          lastId = tailId;
        }
      } catch (err) {
        if (err instanceof ApiError && (err.status === 403 || err.status === 404))
          warnings.push(`${issueKey}: Could not fetch comments (${err.message})`);
        else throw err;
      }
    }

    const parentId = asNumber(issue.parentIssueId);
    const parentIssueKey = parentId !== null ? (idToKey.get(String(parentId)) ?? null) : null;
    if (parentId !== null && parentIssueKey === null) counts.unresolvedParents++;
    if (asArray(issue.attachments).length > 0) counts.attachments++;
    if (asArray(issue.sharedFiles).length > 0) counts.shared++;
    const [cats, mss] = [asArray(issue.category), asArray(issue.milestone)];
    if (cats.length > 1) counts.multiCat++;
    if (mss.length > 1) counts.multiMs++;
    const assigneeLabel = members.nonMemberLabel(issue.assignee);
    const creatorLabel = members.nonMemberLabel(issue.createdUser);
    const extTags = [assigneeLabel ? `Original assignee: ${assigneeLabel}` : '', creatorLabel ? `Original creator: ${creatorLabel}` : ''].filter(Boolean);
    if (extTags.length > 0) counts.unlinkedUsers++;
    const rawDesc = asText(issue.description);
    const resId = isRecord(issue.resolution) ? asNumber(issue.resolution.id) : null;

    issues.push({
      key_id: asNumber(issue.keyId) ?? idx + 1,
      issue_key: issueKey,
      parent_issue_key: parentIssueKey,
      summary: asText(issue.summary) || '(no summary)',
      description: extTags.length > 0 ? (rawDesc ? `[${extTags.join(' / ')}]\n\n${rawDesc}` : `[${extTags.join(' / ')}]`) : rawDesc,
      issue_type_name: named(issue.issueType) || null,
      status_name: named(issue.status) || null,
      priority_id: (isRecord(issue.priority) ? asNumber(issue.priority.id) : null) ?? 3,
      category_name: named(cats.at(0)) || null,
      milestone_name: named(mss.at(0)) || null,
      resolution_id: resId !== null && [0, 1, 2, 3, 4].includes(resId) ? resId : null,
      start_date: bDate(issue.startDate),
      due_date: bDate(issue.dueDate),
      estimated_hours: asNumber(issue.estimatedHours),
      actual_hours: asNumber(issue.actualHours),
      custom_fields: extractCustomFields(asArray(issue.customFields), cfMapper),
      assignee_ref: members.memberRef(issue.assignee),
      created_by_ref: members.memberRef(issue.createdUser),
      created_at: bTime(issue.created),
      comments,
    });
  }

  if (counts.unresolvedParents > 0)
    warnings.push(`${actualKey}: Cleared parent link on ${counts.unresolvedParents} issue(s) whose parent is outside the imported set`);
  const issueNotes: [number, string][] = [
    [
      counts.unlinkedUsers,
      `${actualKey}: Recorded original names at the top of the description for ${counts.unlinkedUsers} issue(s) assigned to or created by non-members`,
    ],
    [counts.attachments, `${actualKey}: ${counts.attachments} issue(s) have attachments (file contents are not included in JSON)`],
    [counts.shared, `${actualKey}: ${counts.shared} issue(s) have shared files (file contents are not included in JSON)`],
    [counts.multiCat, `${actualKey}: Only the first category is migrated for ${counts.multiCat} issue(s) with multiple categories`],
    [counts.multiMs, `${actualKey}: Only the first milestone is migrated for ${counts.multiMs} issue(s) with multiple milestones`],
  ];
  for (const [n, text] of issueNotes) if (n > 0) notes.push(text);

  const wikiItems = rawWikiList.filter(isRecord);
  if (wikiItems.length > 0) io.err(`${actualKey}: Fetching wikis (${wikiItems.length} pages)...`);
  const wikis: { name: string; content: string; tags: string[]; created_at: string; updated_at: string }[] = [];
  let wikiFiles = 0;
  for (const w of wikiItems) {
    const wid = asNumber(w.id);
    if (wid === null) throw new ApiError(502, 'BACKLOG_API_ERROR', 'Backlog API (/wikis): invalid wiki ID');
    try {
      const detail = await bGet(`/wikis/${wid}`);
      const name = isRecord(detail) ? asText(detail.name).trim() : '';
      if (!isRecord(detail) || !name || typeof detail.content !== 'string')
        throw new ApiError(502, 'BACKLOG_API_ERROR', `Backlog API (/wikis/${wid}): invalid wiki detail format`);
      if (asArray(detail.attachments).length > 0 || asArray(detail.sharedFiles).length > 0) wikiFiles++;
      wikis.push({
        name,
        content: asText(detail.content),
        tags: asArray(detail.tags).map(named).filter(Boolean),
        created_at: bTime(detail.created),
        updated_at: bTime(detail.updated),
      });
    } catch (err) {
      if (err instanceof ApiError && (err.status === 403 || err.status === 404))
        warnings.push(`${actualKey}: Could not fetch wiki "${asText(w.name).trim() || wid}" (${err.message})`);
      else throw err;
    }
  }
  if (wikiFiles > 0) notes.push(`${actualKey}: ${wikiFiles} wiki page(s) have attached or shared files (file contents excluded)`);

  const projectKey = opts.targetKey ?? actualKey;
  return {
    format: 'tasklog-export-v1' as const,
    exported_at: '',
    source: origin,
    project: {
      project_key: projectKey,
      name: opts.targetName ?? (asText(rawProj.name).trim() || projectKey),
      description: `Imported from Backlog (${origin}/${actualKey})`,
      icon_color: '#4655C4',
      chart_enabled: rawProj.chartEnabled === false ? 0 : 1,
      subtasking_enabled: rawProj.subtaskingEnabled === false ? 0 : 1,
      wiki_enabled: rawProj.useWiki === false ? 0 : 1,
      files_enabled: rawProj.useFileSharing === false ? 0 : 1,
      git_enabled: rawProj.useGit === false ? 0 : 1,
    },
    customFields: cfMapper.definitions,
    relations: [],
    issueTypes,
    statuses,
    categories,
    milestones,
    users: [...members.users.values()],
    issues,
    wikis,
  };
}

function serializeBundles(bundles: readonly ProjectBundle[], exportedAt: string, origin: string, pretty: boolean): string {
  const payload =
    bundles.length === 1
      ? bundles[0]
      : { format: 'tasklog-space-export-v1' as const, exported_at: exportedAt, source: origin, projects: bundles };
  return JSON.stringify(payload, null, pretty ? 2 : undefined);
}

function writeAtomicFile(outPath: string, content: string): void {
  writeAtomicChunks(outPath, [content]);
}

function saveRecovery(bundles: readonly ProjectBundle[], exportedAt: string, origin: string, io: Io, nowMs: number): string | null {
  const dir = io.env.TMPDIR || os.tmpdir();
  const singlePath = path.join(dir, `tasklog-backlog-recovery-${nowMs}.json`);
  try {
    let totalBytes = 0;
    if (bundles.length > 1) {
      for (const b of bundles) {
        totalBytes += Buffer.byteLength(JSON.stringify(b), 'utf8');
        if (totalBytes > MAX_UPLOAD_BYTES) break;
      }
    }
    if (bundles.length > 1 && totalBytes > MAX_UPLOAD_BYTES) {
      const pattern = path.join(dir, `tasklog-backlog-recovery-${nowMs}-<KEY>.json`);
      bundles.forEach((b, idx) => {
        const safeKey = b.project.project_key.replace(/[^A-Za-z0-9_-]/g, '_') || String(idx);
        writeAtomicFile(path.join(dir, `tasklog-backlog-recovery-${nowMs}-${safeKey}.json`), JSON.stringify(b));
      });
      io.err(`Saved unimported data captured before the error per project: ${pattern}`);
      return dir;
    }
    writeAtomicFile(singlePath, serializeBundles(bundles, exportedAt, origin, false));
    io.err(`Saved unimported data captured before the error: ${singlePath}`);
    return singlePath;
  } catch (err) {
    io.err(`Failed to save recovery file: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

const ImportResultSchema = v.object({
  ok: v.literal(true),
  project: v.object({ id: v.number(), project_key: v.string(), name: v.optional(v.unknown()) }),
  counts: v.object({ issues: v.number(), comments: v.number(), wikis: v.number() }),
  users: v.optional(v.unknown()),
});

function parseImportResult(res: unknown) {
  const parsed = v.safeParse(ImportResultSchema, res);
  if (!parsed.success) {
    throw new ApiError(502, 'INVALID_RESPONSE', 'Received an invalid response from the Tasklog server (check the URL and login state)');
  }
  const { project, counts, users } = parsed.output;
  const u = isRecord(users) ? users : {};
  return {
    project: { id: project.id, project_key: project.project_key, name: asText(project.name) },
    counts,
    users: { linked: asNumber(u.linked) ?? 0, invited: asNumber(u.invited) ?? 0 },
  };
}

function prependTag(tag: string, body: string): string {
  return body ? `${tag}\n\n${body}` : tag;
}

function toImportBody(b: ProjectBundle, nonAdminImporterEmail?: string) {
  let issues = b.issues;
  if (nonAdminImporterEmail !== undefined) {
    const usersByRef = new Map(b.users.map((u) => [u.ref, u]));
    issues = b.issues.map((issue) => {
      const creator = issue.created_by_ref ? usersByRef.get(issue.created_by_ref) : undefined;
      const keepCreatorTag = creator && creator.email && creator.email !== nonAdminImporterEmail ? `[Original creator: ${creator.name}]` : '';
      return {
        ...issue,
        description: keepCreatorTag ? prependTag(keepCreatorTag, issue.description) : issue.description,
        comments: issue.comments.map((cm) => {
          const authorUser = cm.author_ref ? usersByRef.get(cm.author_ref) : undefined;
          const keepCommentAuthor = Boolean(cm.author) && authorUser?.email !== nonAdminImporterEmail;
          return {
            ...cm,
            content: keepCommentAuthor ? (cm.content ? `[Author: ${cm.author}]\n${cm.content}` : `[Updated by: ${cm.author}]`) : cm.content,
          };
        }),
      };
    });
  }
  return {
    format: b.format,
    project: b.project,
    users: b.users,
    issueTypes: b.issueTypes,
    statuses: b.statuses,
    categories: b.categories,
    milestones: b.milestones,
    customFields: b.customFields,
    issues,
    wikis: b.wikis,
  };
}

function parseProjectKeys(raw = ''): string[] {
  const keys = raw.split(',').map((key) => key.trim());
  return uniq(keys.filter(Boolean));
}

/** Runs `tasklog import backlog`. Returns 0 on success, or throws UsageError/ApiError/ConnectionError. */
export async function importBacklog(argv: readonly string[], io: Io, deps: BacklogImportDeps = defaultDeps): Promise<number> {
  const parsed = parseArgs(argv, FLAGS, { strict: true });
  if (flagOn(parsed, 'help')) {
    io.out(HELP);
    return 0;
  }
  if (parsed.positionals.length > 0)
    throw new UsageError(
      `Unexpected positional argument(s) (${parsed.positionals.length}). Check option syntax (--flag=value or --flag value)`
    );

  const on = (n: string) => flagOn(parsed, n);
  const [listProjects, allProjects, includeArchived, includeReporters, includeViewers, allowPartial, dryRun, pushFlag, jsonMode] = [
    'list-projects',
    'all-projects',
    'include-archived',
    'include-reporters',
    'include-viewers',
    'allow-partial',
    'dry-run',
    'push',
    'json',
  ].map(on);
  const [outPath, rawTargetKey, rawTargetName] = [
    flagValue(parsed, 'out'),
    flagValue(parsed, 'target-key'),
    flagValue(parsed, 'target-name'),
  ];
  const inviteRole = (flagValue(parsed, 'invite-role') ?? 'guest').trim().toLowerCase();
  if (inviteRole !== 'guest' && inviteRole !== 'member') throw new UsageError('--invite-role must be guest or member');
  const projectKeys = parseProjectKeys(parsed.flags.get('project')?.join(','));
  const targetKey = rawTargetKey !== undefined ? rawTargetKey.trim().toUpperCase() : undefined;

  const pushExplicitFalse = parsed.flags.has('push') && !pushFlag;
  const hasCliProjects = projectKeys.length > 0;
  const hasExportOpts =
    hasCliProjects ||
    allProjects ||
    includeArchived ||
    includeReporters ||
    includeViewers ||
    allowPartial ||
    parsed.flags.has('comments') ||
    parsed.flags.has('invite-role') ||
    outPath !== undefined ||
    parsed.flags.has('push') ||
    dryRun ||
    rawTargetKey !== undefined ||
    rawTargetName !== undefined;
  if (!listProjects && !allProjects && !hasCliProjects) projectKeys.push(...parseProjectKeys(io.env.BACKLOG_PROJECT_KEY));
  for (const [bad, msg] of [
    [listProjects && hasExportOpts, '--list-projects cannot be combined with export options other than -d, --api-key, and --json'],
    [dryRun && (outPath !== undefined || pushFlag), '--dry-run cannot be combined with --out or --push'],
    [
      pushExplicitFalse && outPath === undefined && !dryRun,
      'Specify --out or --dry-run when using --no-push (or --push=false)',
    ],
    [outPath === '-' && (pushFlag || jsonMode), '--out - (stdout) cannot be combined with --push or --json'],
    [includeArchived && !allProjects, '--include-archived must be used with --all-projects'],
    [allProjects && hasCliProjects, '-p and --all-projects cannot be combined'],
    [
      !listProjects && !allProjects && projectKeys.length === 0,
      'Specify Backlog project key(s) to migrate with -p (or --all-projects / --list-projects)',
    ],
    [
      targetKey !== undefined && (!/^[A-Z0-9_]{2,20}$/.test(targetKey) || /^\d+$/.test(targetKey)),
      '--target-key must be 2 to 20 uppercase letters, digits, or underscores containing at least one letter (e.g. PROJ_NEW)',
    ],
    [
      (allProjects || projectKeys.length > 1) && (targetKey !== undefined || rawTargetName !== undefined),
      '--target-key and --target-name can only be used with a single project',
    ],
  ] as const)
    if (bad) throw new UsageError(msg);

  const { origin, host, hostname } = normalizeBacklogOrigin(flagValue(parsed, 'domain') ?? io.env.BACKLOG_DOMAIN ?? '');
  if (outPath !== undefined && outPath !== '-') {
    const resolved = path.resolve(outPath);
    let isDir = outPath.endsWith('/') || (path.sep !== '/' && outPath.endsWith(path.sep));
    try {
      isDir ||= Boolean(statSync(resolved, { throwIfNoEntry: false })?.isDirectory());
      if (!isDir) mkdirSync(path.dirname(resolved), { recursive: true });
    } catch (err) {
      throw new UsageError(`Cannot write to output path: ${outPath} (${err instanceof Error ? err.message : String(err)})`);
    }
    if (isDir) throw new UsageError(`Output path cannot be a directory: ${outPath}`);
  }

  const shouldPush = !listProjects && !dryRun && !pushExplicitFalse && (pushFlag || outPath === undefined);
  const connection = shouldPush ? requireConnection(io.env) : undefined;
  if (connection && !(URL.canParse(connection.url) && isHttpsOrLocal(new URL(connection.url))))
    throw new UsageError('Tasklog server URL must use https:// (or localhost)');
  let importerRole = '';
  let importerEmail = '';
  let supportsProjectGuest = false;
  if (connection) {
    const me = await send(io.connect(connection, { sameOriginOnly: true }), { method: 'GET', path: '/api/auth/me', query: {} });
    if (!isRecord(me) || !isRecord(me.user))
      throw new ApiError(401, 'UNAUTHORIZED', 'Failed to authenticate with the Tasklog server (check URL and API key)');
    importerRole = asText(me.user.role);
    importerEmail = asText(me.user.email).trim().toLowerCase();
    supportsProjectGuest = me.importProjectGuest === true;
    if (importerRole === 'guest') throw new UsageError('Tasklog guest accounts cannot import projects');
    if (importerRole !== 'admin' && !allowPartial) {
      throw new UsageError(
        'Non-admin Tasklog users cannot invite new users or preserve original issue creators/comment authors. Save JSON with --out and ask an admin to import it, or pass --allow-partial to keep author names in the body'
      );
    }
  }

  const apiKeyFlag = flagValue(parsed, 'api-key');
  const envApiKey = (io.env.BACKLOG_API_KEY ?? '').trim();
  const apiKey = (
    apiKeyFlag === '-'
      ? await io.readInput()
      : apiKeyFlag !== undefined
        ? apiKeyFlag
        : envApiKey || ((io.canPrompt ?? io.interactive) ? await io.ask('Backlog API key (input is hidden): ', true) : '')
  ).trim();
  if (!apiKey) throw new UsageError('Specify the Backlog API key via BACKLOG_API_KEY, --api-key, or interactive prompt');
  if (!isStdHost(hostname)) io.err(`Note: connecting to a non-standard Backlog host (${host})`);

  const bGet = createBacklogClient(origin, apiKey, io, deps);
  const fetchProjects = async () =>
    requireArr(await bGet('/projects'), '/projects')
      .filter(isRecord)
      .flatMap((p) => {
        const [id, projectKey] = [asNumber(p.id), asText(p.projectKey).trim()];
        return id !== null && projectKey
          ? [{ id, projectKey, name: asText(p.name).trim() || projectKey, archived: Boolean(p.archived) }]
          : [];
      });
  if (listProjects) {
    const projects = await fetchProjects();
    if (jsonMode) io.out(JSON.stringify({ projects }, null, 2));
    else if (projects.length === 0) io.err('No joined Backlog projects found');
    else io.out(renderTable(projects, ['projectKey', 'name', 'archived']));
    return 0;
  }

  const sourceKeys = allProjects
    ? (await fetchProjects()).filter((p) => includeArchived || !p.archived).map((p) => p.projectKey)
    : projectKeys;
  if (sourceKeys.length === 0)
    throw new UsageError('No matching projects found (pass --include-archived to include archived projects)');

  const warnings: string[] = [];
  if (connection && importerRole !== 'admin') {
    warnings.push(
      'Your Tasklog role is not admin; new users will not be invited and other users\' issue creators/comment authors will be attributed to you'
    );
  }
  const notes: string[] = [];
  const exportedSourceKeys: string[] = [];
  const bundles: ProjectBundle[] = [];
  const role2Trackers: { key: string; refs: ReadonlySet<string> }[] = [];
  const seenProjIds = new Set<number>();
  for (const key of sourceKeys) {
    const bundle = await exportProject(
      bGet,
      origin,
      key,
      {
        includeComments: parsed.flags.has('comments') ? on('comments') : true,
        includeReporters,
        includeViewers,
        inviteRole,
        targetKey,
        targetName: rawTargetName,
      },
      io,
      seenProjIds,
      warnings,
      notes,
      role2Trackers
    );
    if (bundle) {
      exportedSourceKeys.push(key);
      bundles.push(bundle);
    }
  }
  // Reconcile global account roles across projects so order never demotes a user who is a member in another project.
  const memberRefs = new Set<string>();
  const memberEmails = new Set<string>();
  for (const b of bundles) {
    for (const u of b.users) {
      if (u.role === 'member') {
        memberRefs.add(u.ref);
        if (u.email) memberEmails.add(u.email);
      }
    }
  }
  for (const b of bundles) {
    for (const u of b.users) {
      if (memberRefs.has(u.ref) || (u.email && memberEmails.has(u.email))) u.role = 'member';
    }
  }
  for (let i = 0; i < bundles.length; i++) {
    const { key: actualKey, refs } = role2Trackers[i];
    let asInvite = 0;
    let promoted = 0;
    for (const u of bundles[i].users) {
      if (!refs.has(u.ref)) continue;
      if (u.role === inviteRole) asInvite++;
      else promoted++;
    }
    if (asInvite > 0)
      notes.push(
        `${actualKey}: Newly invited roleType 2 account(s) (${asInvite}) will be created as ${inviteRole} (configurable with --invite-role)`
      );
    if (promoted > 0)
      notes.push(`${actualKey}: roleType 2 user(s) who are admins in another project (${promoted}) will be invited as member`);
  }

  const hasProjectGuest = bundles.some((b) => b.users.some((u) => u.project_role === 'guest'));
  if (hasProjectGuest && outPath !== undefined)
    notes.push(
      'This JSON includes project guests. Importing it into an older Tasklog server without guest support turns existing space members into regular members with access to internal comments and wikis'
    );
  const exportedAt = new Date(deps.now()).toISOString();
  for (const b of bundles) b.exported_at = exportedAt;
  for (const w of warnings) io.err(`Warning: ${w}`);
  for (const n of notes) io.err(`Note: ${n}`);

  if (outPath === '-') {
    io.out(serializeBundles(bundles, exportedAt, origin, true));
    return 0;
  }

  if (outPath !== undefined) {
    const outJson = serializeBundles(bundles, exportedAt, origin, true);
    try {
      writeAtomicFile(outPath, outJson);
    } catch (err) {
      saveRecovery(bundles, exportedAt, origin, io, deps.now());
      throw new UsageError(`Cannot write to output path: ${outPath} (${err instanceof Error ? err.message : String(err)})`);
    }
    if (Buffer.byteLength(outJson, 'utf8') > MAX_UPLOAD_BYTES)
      io.err('Note: Output JSON is close to or exceeds 50MB and may return 413 when uploaded via the web UI');
  }

  const summaries = bundles.map((b) => ({
    project_key: b.project.project_key,
    name: b.project.name,
    issues: b.issues.length,
    comments: sumBy(b.issues, (issue) => issue.comments.length),
    wikis: b.wikis.length,
    users: b.users.length,
  }));
  if (connection && warnings.length > 0 && !allowPartial) {
    const recoveryPath = outPath === undefined ? saveRecovery(bundles, exportedAt, origin, io, deps.now()) : null;
    if (jsonMode)
      io.out(
        JSON.stringify(
          { ok: false, partial: true, out: outPath ?? recoveryPath, source: origin, exported: summaries, imported: null, warnings, notes },
          null,
          2
        )
      );
    throw new ApiError(
      403,
      'INCOMPLETE_EXPORT',
      `Aborted direct import because some data could not be fetched (${warnings.length} warning(s)). Pass --allow-partial to continue`
    );
  }

  let pushResult:
    { split: boolean; projects: ReturnType<typeof parseImportResult>[]; users: { linked: number | null; invited: number } } | undefined;
  if (connection) {
    if (!supportsProjectGuest && hasProjectGuest) {
      if (outPath === undefined) saveRecovery(bundles, exportedAt, origin, io, deps.now());
      throw new ApiError(
        400,
        'UNSUPPORTED_SERVER',
        'The target Tasklog server does not support preserving project guest roles (project_role: guest). Update the server or remove --include-reporters / --include-viewers'
      );
    }
    const pushEmail = importerRole !== 'admin' ? importerEmail : undefined;
    const bodies = bundles.map((b) => toImportBody(b, pushEmail));
    const oversized = bundles
      .filter((_, i) => Buffer.byteLength(JSON.stringify(bodies[i]), 'utf8') > MAX_UPLOAD_BYTES)
      .map((b) => b.project.project_key);
    if (oversized.length > 0) {
      if (outPath === undefined) saveRecovery(bundles, exportedAt, origin, io, deps.now());
      throw new UsageError(
        `Export JSON for the following project(s) exceeds the 50MB limit and cannot be sent directly: ${oversized.join(', ')}. Use --no-comments`
      );
    }
    const importOp = OPERATIONS.find((op) => op.id === 'migration.jsonImport');
    if (!importOp) throw new UsageError('Operation migration.jsonImport not found');
    io.err('Importing into Tasklog...');
    const transport = io.connect(connection, { sameOriginOnly: true });
    const succeeded: { sourceKey: string; item: ReturnType<typeof parseImportResult> }[] = [];
    for (let i = 0; i < bundles.length; i++) {
      io.err(`Sending to Tasklog: ${bundles[i].project.project_key}...`);
      try {
        succeeded.push({
          sourceKey: exportedSourceKeys[i],
          item: parseImportResult(await callOperation(importOp, bodies[i], transport)),
        });
      } catch (err) {
        if (outPath === undefined) saveRecovery(bundles.slice(i), exportedAt, origin, io, deps.now());
        if (succeeded.length > 0)
          io.err(`Already imported: ${succeeded.map((s) => `${s.sourceKey}->${s.item.project.project_key}`).join(', ')}`);
        io.err(`Failed during send (outcome unknown; check Tasklog UI): ${exportedSourceKeys[i]}`);
        const remaining = exportedSourceKeys.slice(i + 1);
        if (remaining.length > 0) io.err(`Remaining project(s) (retry with -p ${remaining.join(',')}): ${remaining.join(', ')}`);
        throw err;
      }
    }
    pushResult = {
      split: bundles.length > 1,
      projects: succeeded.map((s) => s.item),
      users: {
        linked: bundles.length === 1 ? succeeded[0].item.users.linked : null,
        invited: sumBy(succeeded, ({ item }) => item.users.invited),
      },
    };
  }

  if (jsonMode) {
    io.out(
      JSON.stringify(
        {
          ok: true,
          partial: warnings.length > 0,
          mode: dryRun ? 'dry-run' : outPath !== undefined && pushResult ? 'file+push' : outPath !== undefined ? 'file' : 'push',
          out: outPath ?? null,
          source: origin,
          exported: summaries,
          imported: pushResult ?? null,
          warnings,
          notes,
        },
        null,
        2
      )
    );
    return 0;
  }
  if (dryRun) {
    io.out(`Dry run complete (no writes / ${origin}):`);
    for (const s of summaries)
      io.out(`  ${s.project_key} (${s.name}): ${s.issues} issues / ${s.comments} comments / ${s.wikis} wikis / ${s.users} users`);
  }
  if (outPath !== undefined) {
    const sum = (key: 'issues' | 'comments' | 'wikis') => sumBy(summaries, (summary) => summary[key]);
    io.out(
      `Saved: ${outPath} (${bundles.length} project(s) / ${sum('issues')} issues / ${sum('comments')} comments / ${sum('wikis')} wikis)`
    );
  }
  for (const item of pushResult?.projects ?? []) {
    io.out(
      `Imported: ${item.project.project_key} (${item.project.name}) [${item.counts.issues} issues / ${item.counts.comments} comments / ${item.counts.wikis} wikis / ${item.users.linked} linked / ${item.users.invited} invited]`
    );
  }
  return 0;
}
