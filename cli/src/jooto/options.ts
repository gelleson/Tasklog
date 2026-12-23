import { randomBytes } from 'node:crypto';
import { closeSync, mkdirSync, openSync, realpathSync, statSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { UsageError } from '../../../spec/client.ts';
import { DEFAULT_TIMEZONE, isTimeZone } from '../../../importers/jooto/model.ts';
import { flagOn, flagValue } from '../args.ts';
import type { FlagSpec, Parsed } from '../args.ts';
import { requireConnection, resolveSettings } from '../config.ts';
import type { Connection, Io } from '../io.ts';
import { readUserMap } from './users.ts';
import { isSqlitePath, unpackedFilesRead } from './zip.ts';

export const HELP = [
  'Read a Jooto export or public API and save portable JSON or import it directly into Tasklog.',
  '',
  'Usage: tasklog import jooto <input...> [options]',
  '       tasklog import jooto --api (--list-projects | -p <name> | --all-projects) [options]',
  '',
  'Inputs:',
  '  One old export CSV, or new export CSVs (the task CSV and optionally the comment CSV).',
  '  Organization export ZIP, unpacked folder, or export.sqlite (experimental; untested on real DBs).',
  '  Reading SQLite requires Node.js 22.13 or later. Imports stop if the table schema is unsupported.',
  '  --api reads the Jooto public API v1 using JOOTO_API_KEY (listing, dry runs, and saving also call the API).',
  '  Default target key for API imports is JT_<project ID>. Use --user-map to map CSV assignees.',
  '',
  '  -p, --project <name>          Project to import from an organization export or API (repeatable)',
  '      --all-projects            Import all projects from an organization export or API (use --include-archived for archived)',
  '      --list-projects           List projects only (does not contact Tasklog)',
  '      --inspect                 Inspect the structure of a ZIP, folder, or SQLite file (includes filenames and README; offline)',
  '      --target-key <key>        Override target project key (single project only)',
  '      --target-name <name>      Override target project name (single project only)',
  '      --project-key "<name>=<key>"  Target key for a project when importing multiple (repeatable)',
  '      --[no-]comments           Include comments (default: included)',
  '      --[no-]attachments        Upload attachments from organization export or API (default: uploaded)',
  '      --include-viewers         Include viewers as guests',
  '      --allow-partial           Continue direct import even if some attachments cannot be migrated',
  '      --timezone <IANA name>    Time zone for reading dates with times (default: Asia/Tokyo)',
  '      --closed-list "<name>/<list>"  List to treat as closed (repeatable)',
  '      --open-list "<name>/<list>"    List to treat as open (repeatable)',
  '      --user-map <JSON file>    User mapping table. Keys are Jooto emails or name:<display name>;',
  '                                values are Tasklog emails, user IDs, or null',
  '  -o, --out <file>              Save JSON (- for stdout; combine with --push to also send to Tasklog)',
  '      --dry-run                 Show counts and warnings without importing (checks users/keys if connected)',
  '      --resend                  Resend a project or attachment after confirming it was not created and is not in progress',
  '      --json / -h, --help       Output JSON / show help',
  '',
  'Re-running with the same input and target from the same machine skips imported projects and resumes remaining attachments.',
  'Limits: 25MB per attachment, 48MB JSON per project.',
  '',
  'Examples:',
  '  tasklog import jooto tasks.csv --target-key SITE --dry-run',
  '  tasklog import jooto tasks.csv -o site.json',
  '  tasklog import jooto tasks.csv comments.csv --target-key SITE',
  '  tasklog import jooto jooto_export.zip --inspect',
  '  tasklog import jooto export.sqlite -p "Site Redesign" --dry-run',
  '  tasklog import jooto --api --list-projects',
  '  tasklog import jooto --api -p "Site Redesign" --target-key SITE --dry-run',
].join('\n');

const BOOL_FLAGS = new Set([
  'api',
  'all-projects',
  'include-archived',
  'list-projects',
  'inspect',
  'comments',
  'attachments',
  'include-viewers',
  'allow-partial',
  'push',
  'dry-run',
  'resend',
  'json',
  'help',
]);
const SHORT_FLAGS: Record<string, string | undefined> = { project: 'p', out: 'o', help: 'h' };
export const FLAGS: readonly FlagSpec[] = [
  'project',
  'target-key',
  'target-name',
  'project-key',
  'timezone',
  'closed-list',
  'open-list',
  'user-map',
  'out',
  ...BOOL_FLAGS,
].map((name) => ({
  name,
  ...(SHORT_FLAGS[name] ? { short: SHORT_FLAGS[name] } : undefined),
  ...(BOOL_FLAGS.has(name) ? { boolean: true } : undefined),
}));

/** The largest JSON body one project is sent in (the server takes 50MB), and the largest file the upload API takes. */
const LIMITS = { body: 48 * 1024 * 1024, attachment: 25 * 1024 * 1024 };

export type Options = ReturnType<typeof readOptions>;

const all = (parsed: Parsed, name: string): string[] => (parsed.flags.get(name) ?? []).map(String);

export const isDirectory = (file: string): boolean => statSync(file, { throwIfNoEntry: false })?.isDirectory() ?? false;

function checkWritable(out: string): void {
  const resolved = path.resolve(out);
  try {
    if (statSync(resolved, { throwIfNoEntry: false })?.isDirectory()) throw new UsageError(`Output path cannot be a directory: ${out}`);
    mkdirSync(path.dirname(resolved), { recursive: true });
    const probe = path.join(path.dirname(resolved), `.${path.basename(resolved)}.probe-${process.pid}-${randomBytes(8).toString('hex')}`);
    closeSync(openSync(probe, 'wx', 0o600));
    unlinkSync(probe);
  } catch (err) {
    if (err instanceof UsageError) throw err;
    throw new UsageError(`Cannot write to output path: ${out} (${err instanceof Error ? err.message : String(err)})`);
  }
}

/** Where a path leads with its folder resolved, so a file not made yet is found by the place it would be made in. */
function placeOf(file: string): string {
  const resolved = path.resolve(file);
  const folder = path.dirname(resolved);
  return statSync(folder, { throwIfNoEntry: false }) ? path.join(realpathSync(folder), path.basename(resolved)) : resolved;
}

/**
 * Stops before anything is written when `-o` cannot be written, or is a file the run reads, by any path that leads to
 * it: an input file, the user map, or the `export.sqlite` with the WAL and journal beside it, README or an attachment
 * file of an unpacked export. A file there now is matched by what it is, so a hard link to it is too; the WAL and
 * journal, which SQLite may make while the run reads, are matched by their place even when they are not there yet.
 * That place is compared without regard to case, as a file system that ignores case makes `EXPORT.SQLITE-WAL` the WAL.
 */
export async function checkOut(out: string, parsed: Parsed): Promise<void> {
  checkWritable(out);
  const userMap = flagValue(parsed, 'user-map');
  const target = statSync(out, { throwIfNoEntry: false });
  const place = target ? realpathSync(out) : placeOf(out);
  for (const input of userMap === undefined ? parsed.positionals : [...parsed.positionals, userMap]) {
    const folder = isDirectory(input);
    for (const file of folder || isSqlitePath(input) ? await unpackedFilesRead(input, folder) : [input]) {
      const read = statSync(file, { throwIfNoEntry: false });
      const same =
        read && target
          ? (read.dev === target.dev && read.ino === target.ino) || realpathSync(file) === place
          : placeOf(file).toLowerCase() === place.toLowerCase();
      if (same) throw new UsageError(`Output path matches an input file: ${out} (${file}). Specify a different filename`);
    }
  }
}

/** A key of digits only is read by Tasklog as a project id in a URL, so the project could not be found again by its key. */
const DIGITS_ONLY = /^\d+$/;

/** The `--project-key` pairs, as the key for each project name. */
function readProjectKeys(pairs: readonly string[]): Map<string, string> {
  const keys = new Map<string, string>();
  for (const pair of pairs) {
    const at = pair.lastIndexOf('=');
    const key = pair.slice(at + 1).trim();
    for (const [bad, message] of [
      [at <= 0 || at === pair.length - 1, `--project-key must be formatted as "<project name>=<key>": ${pair}`],
      [!/^[A-Za-z0-9_]{2,20}$/.test(key), `Project key must be 2 to 20 letters, digits, or underscores: ${key}`],
      [DIGITS_ONLY.test(key), `Project key cannot consist of digits only (include a letter or _): ${key}`],
    ] as const)
      if (bad) throw new UsageError(message);
    keys.set(pair.slice(0, at).trim(), key);
  }
  return keys;
}

/** Stops at the first value that cannot be used or option that cannot go with another, in this order. */
function checkValues(parsed: Parsed, o: Omit<Options, 'userMap' | 'limits'>): void {
  const [dryRun, push] = ['dry-run', 'push'].map((name) => flagOn(parsed, name));
  const badList = [...all(parsed, 'closed-list'), ...all(parsed, 'open-list')].find((list) => !list.includes('/'));
  for (const [bad, message] of [
    [badList !== undefined, `--closed-list and --open-list must be formatted as "<project name>/<list name>": ${badList}`],
    [o.api && o.inputs.length > 0, '--api cannot be combined with file inputs'],
    [!o.api && o.inputs.length === 0, 'Specify CSV, ZIP, SQLite, an unpacked folder, or --api'],
    [dryRun && (o.out !== undefined || push), '--dry-run cannot be combined with --out or --push'],
    [
      parsed.flags.has('push') && !push && o.out === undefined && !dryRun,
      'Specify --out or --dry-run when using --no-push (or --push=false)',
    ],
    [o.out === '-' && (push || o.json), '--out - (stdout) cannot be combined with --push or --json'],
    [o.includeArchived && !o.allProjects, '--include-archived must be used with --all-projects'],
    [o.allProjects && o.projects.length > 0, '-p and --all-projects cannot be combined'],
    [
      o.targetKey !== undefined && !/^[A-Z0-9_]{2,20}$/.test(o.targetKey),
      '--target-key must be 2 to 20 uppercase letters, digits, or underscores (e.g. PROJ_NEW)',
    ],
    [
      o.targetKey !== undefined && DIGITS_ONLY.test(o.targetKey),
      '--target-key cannot consist of digits only (include a letter or _, e.g. PROJ_2026)',
    ],
    [o.targetName === '', '--target-name cannot be empty'],
    [
      (o.allProjects || o.projects.length > 1) && (o.targetKey !== undefined || o.targetName !== undefined),
      '--target-key and --target-name can only be used with a single project (use --project-key for multiple)',
    ],
    [o.targetKey !== undefined && o.mapping.projectKeys.size > 0, '--target-key and --project-key cannot be combined'],
    [!isTimeZone(o.timeZone), `Unknown time zone for --timezone: ${o.timeZone} (e.g. Asia/Tokyo, UTC)`],
  ] as const)
    if (bad) throw new UsageError(message);
}

export function readOptions(parsed: Parsed, limits = LIMITS) {
  const on = (name: string) => flagOn(parsed, name);
  const out = flagValue(parsed, 'out');
  const values = {
    inputs: parsed.positionals,
    api: on('api'),
    projects: [...new Set(all(parsed, 'project').map((name) => name.trim()))].filter(Boolean),
    allProjects: on('all-projects'),
    includeArchived: on('include-archived'),
    targetKey: flagValue(parsed, 'target-key')?.trim().toUpperCase(),
    targetName: flagValue(parsed, 'target-name')?.trim(),
    timeZone: flagValue(parsed, 'timezone') ?? DEFAULT_TIMEZONE,
    mapping: {
      closedLists: all(parsed, 'closed-list'),
      openLists: all(parsed, 'open-list'),
      projectKeys: readProjectKeys(all(parsed, 'project-key')),
      includeViewers: on('include-viewers'),
      withoutComments: parsed.flags.has('comments') && !on('comments'),
    },
    attachments: !parsed.flags.has('attachments') || on('attachments'),
    allowPartial: on('allow-partial'),
    out,
    mode: on('dry-run') ? 'dry-run' : out === undefined ? 'push' : on('push') ? 'file+push' : 'file',
    json: on('json'),
    /** Send again a project whose last send got no answer and whose project cannot be found. */
    resend: on('resend'),
  } as const;
  checkValues(parsed, values);
  return { ...values, userMap: readUserMap(flagValue(parsed, 'user-map')), limits };
}

/** The server a run talks to: needed to send, used for a dry run when one is set up, none for a file. */
export function connectionFor(options: Options, env: Io['env']): Connection | undefined {
  if (options.mode === 'file') return undefined;
  if (options.mode === 'dry-run') {
    const { url, apiKey } = resolveSettings(env);
    return url && apiKey ? { url, apiKey } : undefined;
  }
  return requireConnection(env);
}
