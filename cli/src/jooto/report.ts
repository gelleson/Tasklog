import { keys } from 'remeda';
import { estimateRows } from '../../../importers/jooto/estimate.ts';
import type { ImportCounts } from '../../../importers/jooto/estimate.ts';
import type { ClosedReason } from '../../../importers/jooto/to-bundle.ts';
import type { Plan, Prepared } from '../import-jooto.ts';
import { renderTable } from '../output.ts';
import type { InspectReport } from './inspect.ts';
import type { Options } from './options.ts';
import type { ProjectAction } from './push.ts';
import type { ProjectOutcome } from './push-run.ts';
import { decisionRows } from './users.ts';
import type { Importer, UserDecision } from './users.ts';

/** What the server would do with each project, null without a server. */
type Actions = readonly (ProjectAction | null)[];

export const SKIP_TEXT = {
  too_large: 'Attachment skipped (exceeds 25MB)',
  missing: 'Attachment missing from export',
  not_asked: 'Attachment skipped (--no-attachments)',
  not_in_file: 'Attachment omitted from JSON written by -o (import directly to migrate)',
} as const;

export type SkipReason = keyof typeof SKIP_TEXT;

/** Only a file too large or not in the export is something lost. */
export const isLost = (reason: SkipReason): boolean => reason === 'too_large' || reason === 'missing';

/** Non-empty file lists grouped in the display order of `SKIP_TEXT`. */
export function skippedByReason(
  skipped: Prepared['skipped'],
  filter: (reason: SkipReason) => boolean = () => true
): { reason: SkipReason; files: string[] }[] {
  const out: { reason: SkipReason; files: string[] }[] = [];
  for (const reason of keys(SKIP_TEXT)) {
    if (!filter(reason)) continue;
    const files = skipped.filter((skip) => skip.reason === reason).map((skip) => skip.attachment.filename);
    if (files.length > 0) out.push({ reason, files });
  }
  return out;
}

const formatBytes = (bytes: number): string =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${bytes} B`;

function describeCounts(counts: ImportCounts): string {
  return `${counts.issues} issues, ${counts.comments} comments, ${counts.checklists} checklists (${counts.items} items), ${counts.attachments} attachments (${formatBytes(counts.attachmentBytes)})`;
}

const REASONS: Readonly<Record<ClosedReason, string>> = { option: 'option', auto_status: 'auto status', name: 'list name', default: '' };

/** One project for the `--json` output. */
function summaryOf(prepared: Prepared) {
  const { project } = prepared;
  return {
    name: project.name,
    project_key: prepared.key,
    archived: project.archived,
    issues: project.counts.issues,
    comments: project.counts.comments,
    checklists: project.counts.checklists,
    items: project.counts.items,
    bytes: prepared.bytes,
    rows: estimateRows(project.counts),
    attachments: {
      send: prepared.send.length,
      skipped: prepared.skipped.map(({ attachment, reason }) => ({ filename: attachment.filename, issue: attachment.key_id, reason })),
    },
    warnings: project.warnings,
  };
}

function projectLines(prepared: Prepared, label: string, options: Options): string[] {
  const { project } = prepared;
  const lines = [
    '',
    `${label} ${project.name} -> ${prepared.key}${project.archived ? ' [archived]' : ''}`,
    '  Lists -> Statuses:',
    ...renderTable(
      project.lists.map((list) => ({
        name: list.name,
        to: list.archived ? 'Status "Archived" (hidden on board)' : list.status_name,
        closed: list.archived ? '' : list.closed ? `closed${REASONS[list.reason] ? ` (${REASONS[list.reason]})` : ''}` : 'open',
        tasks: `${list.tasks} task(s)`,
      })),
      ['name', 'to', 'closed', 'tasks']
    )
      .split('\n')
      .slice(1)
      .map((line) => `    ${line}`),
    `  Counts: ${describeCounts(project.counts)}`,
    `  JSON size: ${formatBytes(prepared.bytes)}${prepared.bytes > options.limits.body ? ' (exceeds 48MB limit; cannot be sent)' : ''}`,
  ];
  const { closed_status_in_open_list: closedInOpen, open_status_in_closed_list: openInClosed } = project.mismatches;
  if (closedInOpen + openInClosed > 0)
    lines.push(
      `  Status/list mismatch: ${closedInOpen} done/cancelled task(s) in open lists, ${openInClosed} open task(s) in closed lists`
    );
  if (project.excluded_viewers.length > 0)
    lines.push(
      `  Excluded viewers: ${project.excluded_viewers.length} (${project.excluded_viewers.join(', ')}). Pass --include-viewers to include`
    );
  for (const { reason, files } of skippedByReason(prepared.skipped))
    lines.push(`  ${SKIP_TEXT[reason]}: ${files.length} (${files.join(', ')})`);
  return lines;
}

/** What `--inspect` shows as it is, said at the end of its output and wherever it is asked for. */
const VERBATIM_NOTE = [
  'Database values (task contents, names, email addresses, etc.) are not included.',
  'However, the input filename, top-level filenames/folder names, and README text are shown verbatim. Check them for personal names or email addresses before sharing.',
];

export function inspectLines(report: InspectReport): string[] {
  const lines = [
    `Input: ${report.input} (${report.entries} file(s), ${formatBytes(report.total_bytes)} total)`,
    `Top-level: ${report.top_level.join(', ')}`,
  ];
  if (report.readme !== null)
    lines.push(
      'README:',
      ...report.readme
        .trimEnd()
        .split(/\r?\n/)
        .map((line) => `  | ${line}`)
    );
  lines.push('', `Tables (${report.tables.length}):`);
  for (const table of report.tables) {
    const columns = table.columns.map((column) => (column.type ? `${column.name} ${column.type}` : column.name));
    lines.push(`  ${table.name} (${table.rows} rows)`, `    Columns: ${columns.join(', ')}`);
    for (const [column, shapes] of Object.entries(table.shapes)) lines.push(`    Value shapes for ${column}: ${shapes.join(' / ')}`);
  }
  lines.push('', `Matching profile: ${report.profile ?? 'none (cannot import as-is)'}`);
  for (const [id, missing] of Object.entries(report.missing)) {
    lines.push(`  Missing for ${id}:`);
    if (missing.tables.length > 0) lines.push(`    Tables: ${missing.tables.join(', ')}`);
    for (const [table, columns] of Object.entries(missing.columns)) lines.push(`    Columns of ${table}: ${columns.join(', ')}`);
  }
  lines.push('', ...VERBATIM_NOTE);
  return lines;
}

const ACTION_TEXT = { new: 'create as new project', skip: 'already imported (skip)', resume: 'resume uploading attachments' } as const;

const actionText = (action: ProjectAction): string => (action.action === 'stop' ? `stop: ${action.reason}` : ACTION_TEXT[action.action]);

function userLines(decisions: readonly UserDecision[], importer: Importer): string[] {
  const lines = [
    'User matching:',
    ...renderTable(decisionRows(decisions), ['name', 'result', 'by'])
      .split('\n')
      .map((line) => `  ${line}`),
    '  Results are checked against active users. Matching emails on invited or suspended accounts will link to those accounts.',
  ];
  if (!importer.isAdmin)
    lines.push('  Because you are not a space administrator, issue creators and comment authors will be set to you, and no invited accounts will be created.');
  return lines;
}

export function userSummary(decisions: readonly UserDecision[], importer: Importer): string[] {
  const count = (result: UserDecision['result']) => decisions.filter((d) => d.result === result).length;
  const unlinked = decisions.filter((d) => d.result === 'none').map((d) => d.name);
  const lines = [
    `User matching: ${count('existing')} existing / ${count('invite')} invited / ${count('none')} unlinked${count('unconfirmed') > 0 ? ` / ${count('unconfirmed')} unconfirmed ID(s)` : ''}`,
  ];
  if (unlinked.length > 0) lines.push(`  Unlinked: ${unlinked.join(', ')} (configure with --user-map; preview with --dry-run)`);
  if (!importer.isAdmin)
    lines.push('  Because you are not a space administrator, issue creators and comment authors will be set to you, and no invited accounts will be created');
  return lines;
}

function outcomeLine(outcome: ProjectOutcome): string | null {
  const { project, counts, users, attachments } = outcome;
  if (outcome.state === 'skipped') return null;
  const files = `${attachments.sent} attachment(s)${attachments.found > 0 ? ` (excluding ${attachments.found} already uploaded)` : ''}`;
  if (outcome.state === 'resumed') return `Resumed: ${project.project_key} (${outcome.name}) [${files}]`;
  return `Imported: ${project.project_key} (${outcome.name}) [${counts?.issues ?? 0} issues / ${counts?.comments ?? 0} comments / ${users?.linked ?? 0} linked / ${users?.invited ?? 0} invited / ${files}]`;
}

/** The decisions about the people of one project. */
const shownIn = (plan: Plan, p: Prepared): UserDecision[] => {
  const refs = new Set(p.project.bundle.users.map((user) => user.ref));
  return plan.decisions.filter((decision) => refs.has(decision.ref));
};

/** The decisions about the people of every project, each person once. */
export const shownDecisions = (plan: Plan): UserDecision[] => [
  ...new Map(plan.prepared.flatMap((p) => shownIn(plan, p)).map((d) => [d.ref, d])).values(),
];

/** The run for `--json`: each project with what the server would do with it, what was sent, warnings and notes. */
export function jsonReport(plan: Plan, actions: Actions, problems: readonly string[], ok: boolean, imported: ProjectOutcome[] | null) {
  const { options, prepared } = plan;
  return {
    ok,
    partial: prepared.some((p) => p.skipped.some((skip) => isLost(skip.reason))),
    mode: options.mode,
    out: options.out ?? null,
    source: plan.source.label,
    exported: prepared.map((p, i) => ({
      ...summaryOf(p),
      ...(actions[i] ? { action: actions[i] } : {}),
      ...(plan.server ? { users: shownIn(plan, p).map(({ link: _link, ...decision }) => decision) } : {}),
    })),
    imported: imported ? { projects: imported } : null,
    warnings: plan.warnings,
    notes: problems.length > 0 ? [...plan.notes, ...problems] : plan.notes,
  };
}

function dryRunLines(plan: Plan, actions: Actions, problems: readonly string[]): string[] {
  const { options, prepared, server } = plan;
  return [
    `Dry run complete (no writes / ${plan.source.label}, time zone ${options.timeZone})`,
    ...prepared.flatMap((p, i) => {
      const action = actions[i];
      return [...projectLines(p, `[${i + 1}/${prepared.length}]`, options), ...(action ? [`  Tasklog: ${actionText(action)}`] : [])];
    }),
    ...(server ? ['', ...userLines(shownDecisions(plan), server.importer)] : []),
    ...(problems.length > 0 ? ['', 'Direct import would stop without sending anything for the following reasons:', ...problems.map((p) => `  - ${p}`)] : []),
    '',
    `Total: ${describeCounts(plan.total)}`,
    `Estimated rows written: approx. ${estimateRows(plan.total).toLocaleString('en-US')}`,
  ];
}

/** What the run came to: the report with `--json`, else the dry run, the file saved, each project sent, notes and warnings. */
export function printResult(plan: Plan, actions: Actions, problems: readonly string[], imported: ProjectOutcome[] | null): void {
  const { io, options, total } = plan;
  if (options.json) {
    io.out(JSON.stringify(jsonReport(plan, actions, problems, options.mode !== 'dry-run' || problems.length === 0, imported), null, 2));
    return;
  }
  if (options.mode === 'dry-run') dryRunLines(plan, actions, problems).forEach((line) => io.out(line));
  if (options.out !== undefined)
    io.out(
      `Saved: ${options.out} (${plan.prepared.length} project(s) / ${total.issues} issues / ${total.comments} comments)`
    );
  for (const outcome of imported ?? []) {
    const line = outcomeLine(outcome);
    if (line) io.out(line);
  }
  for (const note of plan.notes) io.err(`Note: ${note}`);
  if (!imported) for (const warning of plan.warnings) io.err(`Warning: ${warning}`);
}
