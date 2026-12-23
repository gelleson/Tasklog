import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { UsageError } from '../../spec/client.ts';
import { dig, isRecord } from '../../spec/values.ts';
import { VERSION } from '../../spec/version.ts';
import { flagOn, flagValue, parseArgs } from './args.ts';
import { existingDiagramRoom } from '../../spec/diagrams/room-binding.ts';
import { configPath } from './config.ts';
import type { Io, Ran } from './io.ts';
import { tables as TABLES } from './update-queries.ts';
import { UPDATE_HELP, UPDATER_TAG, requireAdmin, updateCommand, setupUpdates, updaterAvailable, withMaintenance } from './update.ts';

const HELP = [
  'Deploy the Tasklog build bundled with this CLI to your Cloudflare account. Run the same command to update to a newer version.',
  '',
  'Usage:',
  '  tasklog deploy [--name <Worker name>] [--yes] [--updates]',
  '',
  'Options:',
  '  --name <Worker name>   Target Worker name (defaults to tasklog)',
  '  --updates              Configure one-click updates after deploying the app',
  '                         If no update token is set and the deploy API token can issue tokens, one is created automatically',
  '  -y, --yes              Run without prompting for confirmation',
  '',
  'Requires Node.js 22 or later. Cloudflare authentication uses wrangler credentials.',
  'Run npx wrangler login first, or set the CLOUDFLARE_API_TOKEN environment variable.',
  'If you have access to multiple accounts, set CLOUDFLARE_ACCOUNT_ID as well.',
  '.env files in the current directory are not read. Set the two variables above in your shell environment.',
  '',
  '- If the Worker does not exist, a new Worker, D1 database, and R2 bucket are created.',
  '  On first deploy, the URL and SETUP_TOKEN for admin registration are printed together. With --yes or in CI, the token file path is printed.',
  '  If SETUP_TOKEN is set in the environment, it is used on first deploy only and is neither printed nor saved.',
  '- If the Worker already exists, migrations are applied and the Worker is updated using its existing D1 database and R2 bucket.',
  '  workers.dev, custom domains, routes, and cron settings are preserved.',
  '- If an initial deploy stopped before migrations, it retries with the same D1 and R2 and reconfigures workers.dev and cron.',
  '',
  'Example:',
  '  npx tasklog-cli@latest deploy',
].join('\n');

/** The wrangler release this command was checked against. */
const WRANGLER = 'wrangler@4.142.0';
const NO_SUCH_WORKER = '[code: 10007]';
/** Bindings a deploy leaves as they are: secrets stay with the Worker, and `keep_vars` keeps the variables. */
const KEPT_TYPES = ['secret_text', 'plain_text', 'json'];
/**
 * The type Cloudflare reports for each kind of binding the build has. A kind the build gains must be added here: until
 * then its type is not known, and an update stops at a Worker that has a binding of that name.
 */
const BINDING_TYPES: Record<string, string | undefined> = {
  ai: 'ai',
  assets: 'assets',
  d1_databases: 'd1',
  r2_buckets: 'r2_bucket',
  version_metadata: 'version_metadata',
};
/** Marks the version a first deploy uploads. An empty database alone does not tell a Tasklog install from another app. */
const TAG = 'tasklog-cli';
/** Tables every release has made. No other app is likely to have all three. */
const SCHEMA = ['issues', 'space_settings', 'wiki_revisions'];
/** Where wrangler and Void record the migrations they applied. Without it, either would run every migration again. */
const RECORD = 'd1_migrations';
const MIGRATE = ['d1', 'migrations', 'apply', 'DB', '--remote'];
/** wrangler names the bucket it creates `<name>-storage`, and R2 takes 63 characters. */
const LONGEST_NEW_NAME = 55;
const BY_CLONE =
  'configure this Worker name, existing D1/R2, and any bindings to keep in void.config.ts of a Tasklog repository checkout, then update with bun run deploy as described in the README ("Deploy to Cloudflare Workers")';

class Stop extends Error {}

/**
 * `resume` finishes a first deploy that stopped after its upload. Only the first deploy gives the Worker its address
 * and its schedule, so it runs again: an update would leave them unset.
 */
type Plan = 'install' | 'resume' | 'update';
type Shipped = Record<string, unknown> & { main: string };

interface Binding {
  name: string;
  type: string;
  database_id?: unknown;
  bucket_name?: unknown;
  jurisdiction?: string | null;
  text?: string;
}

interface Live {
  versionId: string;
  tag: unknown;
  bindings: Binding[];
}

interface Resources {
  roomWorker?: string;
  databaseId: string;
  bucketName: string;
  jurisdiction: string | undefined;
}

interface Seen {
  versionId?: string;
  resources: Resources | null;
  plan: Plan;
}

interface Job {
  io: Io;
  name: string;
  server: string;
  shipped: Shipped;
  dir: string;
  config: string;
  report: string;
  supportsUpdates?: boolean;
}

const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';
/** A jurisdiction that is not text cannot be passed on, and the name of a bucket alone points at another bucket. */
const isBinding = (value: unknown): value is Binding =>
  isText(dig(value, 'name')) && isText(dig(value, 'type')) && typeof (dig(value, 'jurisdiction') ?? '') === 'string';
const isShipped = (value: unknown): value is Shipped => isRecord(value) && isText(value.main);

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * Left alone, wrangler takes its account from a config near the working directory, and its target from CLOUDFLARE_ENV
 * and WRANGLER_CI_OVERRIDE_NAME, set in the shell or in a `.env` there. Each would send a command to another Worker
 * than the one that was looked up, so every command gets its own config, its own folder and both variables.
 */
function wrangler(
  { io, name, dir, config, report }: Job,
  captured: boolean,
  args: readonly string[],
  secrets?: Record<string, string>
): Ran {
  const secretArgs = secrets ? ['--secrets-file', '/dev/stdin'] : [];
  return io.run(
    'npx',
    ['--yes', WRANGLER, ...args, ...secretArgs, '--config', config, '--cwd', dir],
    captured,
    {
      CLOUDFLARE_ENV: '',
      WRANGLER_CI_OVERRIDE_NAME: name,
      WRANGLER_OUTPUT_FILE_PATH: report,
    },
    secrets && JSON.stringify(secrets)
  );
}

const query = (job: Job, ...args: string[]): Ran => wrangler(job, true, args);

function jsonOf(ran: Ran): unknown {
  if (ran.status !== 0) throw new Stop(`${ran.stdout}${ran.stderr}`.trim() || 'wrangler failed');
  const json = parse(ran.stdout);
  if (json === undefined) throw new Stop(`Could not parse wrangler output: ${ran.stdout.slice(0, 200)}`);
  return json;
}

function step(
  job: Job,
  args: readonly string[],
  failed = 'Check the wrangler error above and try again',
  secrets?: Record<string, string>
): void {
  if (wrangler(job, false, args, secrets).status !== 0) throw new Stop(`Deployment aborted. ${failed}`);
}

/** wrangler appends one JSON object per line. */
function reported({ report }: Job, type: string): unknown {
  const lines = existsSync(report) ? readFileSync(report, 'utf8').split('\n') : [];
  return lines.map(parse).findLast((entry) => dig(entry, 'type') === type);
}

function fetchLive(job: Job, strict = false): Live | null {
  const { name } = job;
  const status = query(job, 'deployments', 'status', '--name', name, '--json');
  if (status.status !== 0 && `${status.stdout}${status.stderr}`.includes(NO_SUCH_WORKER)) return null;

  const versions = dig(jsonOf(status), 'versions');
  // Versions that share the traffic can use different databases, so there would be no single one to keep.
  const versionId = Array.isArray(versions) && versions.length === 1 ? dig(versions, 0, 'version_id') : undefined;
  if (!isText(versionId) || (strict && dig(versions, 0, 'percentage') !== 100)) {
    throw new Stop(`Cannot determine a single active version for Worker "${name}". If traffic is split across multiple versions, route 100% to one version first`);
  }

  const version = jsonOf(query(job, 'versions', 'view', versionId, '--name', name, '--json'));
  const bindings = dig(version, 'resources', 'bindings');
  // Skipping a binding that cannot be read would hide a setting the update removes.
  if (!Array.isArray(bindings) || !bindings.every(isBinding)) throw new Stop(`Could not read bindings for Worker "${name}"`);
  return { versionId, tag: dig(version, 'annotations', 'workers/tag'), bindings };
}

/** JSON drops the undefined keys: without ids, wrangler creates the database and the bucket. */
function configFor({ name, server, shipped }: Job, resources: Resources | null): Record<string, unknown> {
  return {
    ...shipped,
    ...(resources?.roomWorker
      ? {
          durable_objects: { bindings: [{ name: 'DIAGRAM_ROOMS', class_name: 'DiagramRoom', script_name: resources.roomWorker }] },
        }
      : {}),
    name,
    // A build made beside Void's lock file names the account of whoever built it.
    account_id: undefined,
    main: path.join(server, 'ssr', shipped.main),
    assets: { ...(isRecord(shipped.assets) ? shipped.assets : {}), directory: path.join(server, 'client') },
    d1_databases: [{ binding: 'DB', migrations_dir: path.join(server, 'migrations'), database_id: resources?.databaseId }],
    r2_buckets: [{ binding: 'STORAGE', bucket_name: resources?.bucketName, jurisdiction: resources?.jurisdiction }],
    // Void's private __VOID_* bindings are filtered out of route handlers.
    version_metadata: { binding: 'TASKLOG_VERSION_METADATA' },
    keep_vars: true,
  };
}

/** Reads the kinds that name their binding under `binding`, as every kind in the build does. `send_email` uses `name`. */
function boundBy({ vars, ...kinds }: Record<string, unknown>): Map<string, string | undefined> {
  const bindings = Object.entries(kinds).flatMap(([kind, entries]) =>
    [entries]
      .flat()
      .map((entry) => dig(entry, 'binding'))
      .filter(isText)
      .map((name) => [name, BINDING_TYPES[kind]] as const)
  );
  const variables = Object.entries(isRecord(vars) ? vars : {}).map(
    ([name, value]) => [name, typeof value === 'string' ? 'plain_text' : 'json'] as const
  );
  return new Map([...bindings, ...variables]);
}

function resourcesOf({ name }: Job, { bindings }: Live): Resources {
  const database = bindings.find((binding) => binding.name === 'DB' && binding.type === 'd1');
  const storage = bindings.find((binding) => binding.name === 'STORAGE' && binding.type === 'r2_bucket');
  if (!isText(database?.database_id) || !isText(storage?.bucket_name)) {
    throw new Stop(
      `Worker "${name}" does not appear to be Tasklog (missing D1 binding DB or R2 binding STORAGE). Specify another name with --name`
    );
  }
  return {
    databaseId: database.database_id,
    bucketName: storage.bucket_name,
    jurisdiction: storage.jurisdiction || undefined,
    roomWorker: existingDiagramRoom(bindings, name)?.script_name,
  };
}

/** A name the deploy binds stays only as the same kind of thing: a secret of that name would be replaced. */
function refuseLostBindings(job: Job, { bindings }: Live, resources: Resources): void {
  const ours = boundBy(configFor(job, resources));
  if (resources.roomWorker) ours.set('DIAGRAM_ROOMS', 'durable_object_namespace');
  const stays = ({ name, type }: Binding) => (ours.has(name) ? ours.get(name) === type : KEPT_TYPES.includes(type));
  const voids = ({ name, type }: Binding) => name === '__VOID_VERSION_METADATA' && type === 'version_metadata';
  const lost = bindings.filter((binding) => !stays(binding) && !voids(binding)).map((binding) => binding.name);
  if (lost.length > 0) {
    throw new Stop(`Aborted because updating Worker "${job.name}" would remove binding(s) ${lost.join(', ')}. Please ${BY_CLONE}`);
  }
}

function fetchPlan(job: Job, tag: unknown, { databaseId, bucketName, jurisdiction }: Resources): Plan {
  const { name } = job;
  const answer = dig(jsonOf(query(job, 'd1', 'execute', 'DB', '--remote', '--json', '--command', TABLES)), 0);
  const rows = dig(answer, 'success') === true ? dig(answer, 'results') : undefined;
  const names = Array.isArray(rows) ? rows.map((row) => dig(row, 'name')) : null;
  if (!names?.every(isText)) throw new Stop('Could not read database state');
  // SQLite tells no two table names apart by their case.
  const tables = names.map((table) => table.toLowerCase());
  job.supportsUpdates = tables.includes('update_maintenance');
  if (SCHEMA.every((table) => tables.includes(table))) {
    if (tables.includes(RECORD)) return 'update';
    throw new Stop(
      `D1 for Worker "${name}" contains Tasklog tables but is missing ${RECORD}; proceeding would re-run already applied migrations and fail. Record applied migrations in ${RECORD} and retry, or if void.config.ts uses a custom migrations_table, update with bun run deploy from that checkout`
    );
  }
  // D1 and SQLite keep tables of their own, and migrating starts by making the record.
  if (!tables.every((table) => /^(_cf_|sqlite_|d1_migrations$)/.test(table))) {
    throw new Stop(
      `D1 for Worker "${name}" does not have the expected Tasklog tables. If this is another app, specify a different --name. If it is Tasklog, ${BY_CLONE}`
    );
  }
  if (tag !== TAG) {
    throw new Stop(
      `D1 for Worker "${name}" is empty and cannot be confirmed to have been created by this command. If an initial deploy stopped mid-way, verify R2 is empty and neither R2 nor D1 is used by another Worker, then delete Worker "${name}", R2 "${bucketName}"${jurisdiction ? ` (jurisdiction: ${jurisdiction})` : ''}, and D1 (ID: ${databaseId}) before retrying. If this is another app, specify a different --name`
    );
  }
  // Migrating comes after `wrangler deploy`, so a database with the record has its address and its schedule already.
  return tables.includes(RECORD) ? 'update' : 'resume';
}

function survey(job: Job, strict = false): Seen {
  const writeConfig = (resources: Resources | null) => writeFileSync(job.config, JSON.stringify(configFor(job, resources)));
  // Looking the Worker up needs a config too. Its database and bucket are known only afterwards.
  writeConfig(null);
  const live = fetchLive(job, strict);
  if (!live) {
    if (job.name.length > LONGEST_NEW_NAME) {
      throw new Stop(
        `Worker name "${job.name}" is too long (maximum ${LONGEST_NEW_NAME} characters when creating a new Worker). Specify a name of ${LONGEST_NEW_NAME} characters or fewer with --name`
      );
    }
    return { resources: null, plan: 'install' };
  }
  const resources = resourcesOf(job, live);
  refuseLostBindings(job, live, resources);
  if (strict) {
    const vars = job.shipped.vars;
    if (
      !isRecord(vars) ||
      Object.entries(vars).some(([name, value]) => typeof value !== 'string' || live.bindings.find((b) => b.name === name)?.text !== value)
    ) {
      throw new Stop('Environment variables differ between the release bundle and the running Worker');
    }
  }
  writeConfig(resources);
  return { versionId: live.versionId, resources, plan: fetchPlan(job, live.tag, resources) };
}

async function confirmed({ io, name }: Job, plan: Plan): Promise<boolean> {
  const what = {
    install: `Create new Worker "${name}", D1 database, and R2 bucket, and deploy Tasklog ${VERSION}`,
    resume: `Worker "${name}" has an incomplete initial deploy. Retry deploying Tasklog ${VERSION} and configuring workers.dev and cron`,
    update: `Update Worker "${name}" to Tasklog ${VERSION}`,
  }[plan];
  return /^y(es)?$/i.test((await io.ask(`${what}. Continue? [y/N] `)).trim());
}

function prepareSetup(job: Job, interactive: boolean) {
  const { io, name } = job;
  const supplied = io.env.SETUP_TOKEN;
  const token = supplied || randomBytes(32).toString('base64url');
  const secrets = { SETUP_TOKEN: token };
  if (supplied) return { secrets };
  if (interactive && !io.env.CI) return { secrets, message: 'token : ' + token };
  const folder = path.join(path.dirname(configPath(io.env)), 'setup');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const saved = path.join(folder, name + '-' + crypto.randomUUID() + '.txt');
  writeFileSync(saved, token + '\n', { mode: 0o600, flag: 'wx' });
  return { secrets, message: 'token file : ' + saved };
}

function install(job: Job, plan: Plan, interactive: boolean): string {
  const { name } = job;
  // wrangler creates the database and the bucket before it uploads the Worker, and a rerun cannot create them twice.
  const leftovers = `Fix the wrangler error above and retry. If retrying reports that D1 "${name}-db" or R2 "${name}-storage" already exists, delete it if it is an empty leftover from this failed run; if it was already in use, leave it intact and specify a different --name`;
  const setup = plan === 'install' ? prepareSetup(job, interactive) : undefined;
  try {
    step(job, ['deploy', '--tag', TAG], setup ? leftovers : undefined, setup?.secrets);
    // wrangler prints the address hundreds of lines above, before the migrations.
    const targets = [dig(reported(job, 'deploy'), 'targets')].flat();
    const url = targets.find((target): target is string => isText(target) && target.startsWith('https://'));
    const register = `open ${url ? url : 'the URL above'} right away to register the administrator`;
    // A rerun that finds the tables is an update, which says nothing of the administrator.
    const unfinished = `The Worker is live, but migrations have not finished. Check the wrangler error above and run again. The first person to register becomes the administrator. Once complete, ${register}`;
    step(job, MIGRATE, unfinished);
    const address = url ? 'url : ' + url : 'Open the URL printed above.';
    return [`Deployed Tasklog ${VERSION}. Please register the initial administrator.`, '', address, setup?.message]
      .filter((line) => line !== undefined)
      .join('\n');
  } catch (err) {
    // An interrupted deploy may have already made the Worker public.
    if (setup?.message) job.io.out(setup.message);
    throw err;
  }
}

function executeSql(job: Job, statement: string) {
  const answer = dig(jsonOf(query(job, 'd1', 'execute', 'DB', '--remote', '--json', '--command', statement)), 0);
  const rows = dig(answer, 'results');
  if (dig(answer, 'success') !== true || !Array.isArray(rows) || !rows.every(isRecord)) throw new Stop('Could not verify D1 query result');
  return rows;
}

function update(job: Job, versionId?: string): string {
  // An older installation needs the lock table first. Never rely on that earlier survey to skip the lock.
  if (!job.supportsUpdates) step(job, MIGRATE);
  return withMaintenance(
    (sql) => executeSql(job, sql),
    () => {
      if (fetchLive(job, true)?.versionId !== versionId) throw new Stop('Target deployment changed. Please try again');
      if (job.supportsUpdates) step(job, MIGRATE);
      // Uploading a version preserves workers.dev, custom domains, routes and cron.
      const uploaded = uploadVersion(job);
      if (fetchLive(job, true)?.versionId !== versionId) throw new Stop('Aborted version switch because target deployment changed');
      switchVersion(job, uploaded);
      return `Updated to Tasklog ${VERSION}.`;
    }
  );
}

function uploadVersion(job: Job) {
  step(job, ['versions', 'upload']);
  const versionId = dig(reported(job, 'version-upload'), 'version_id');
  if (!isText(versionId)) throw new Stop('Could not read uploaded version ID. Please try again');
  return versionId;
}

function switchVersion(job: Job, versionId: string) {
  step(job, ['versions', 'deploy', `${versionId}@100%`, '--yes']);
}

function readShipped(server: string): Shipped {
  const file = path.join(server, 'ssr', 'wrangler.json');
  if (!existsSync(file)) {
    throw new UsageError(
      'No deployable build is bundled. Run from the npm tasklog-cli package (npx tasklog-cli@latest deploy)'
    );
  }
  const shipped = parse(readFileSync(file, 'utf8'));
  if (!isShipped(shipped)) throw new UsageError(`Cannot read ${file}`);
  return shipped;
}

async function connectUpdater(job: Job, interactive: boolean) {
  try {
    await configureUpdater(job, interactive);
  } catch (err) {
    if (err instanceof Stop || err instanceof UsageError) throw err;
    throw new Stop('Could not complete updater setup. Check the public URL, account, update token permissions, and connectivity');
  }
}

async function configureUpdater(job: Job, interactive: boolean) {
  const { resources, versionId, plan } = survey(job, true);
  if (plan !== 'update' || !resources || !versionId) throw new Stop('Could not find a running Tasklog deployment to update');
  const targets = [dig(reported(job, 'deploy'), 'targets')].flat();
  const url = targets.find((v): v is string => isText(v) && v.startsWith('https://'));
  await setupUpdates({
    ...job,
    ...resources,
    versionId,
    interactive,
    url,
    sql: (statement) => executeSql(job, statement),
    prepare(name, config) {
      const updater = { ...job, name, config, report: path.join(job.dir, 'updater-report.ndjson') };
      const live = fetchLive(updater, true);
      if (
        live &&
        (live.tag !== UPDATER_TAG ||
          !live.bindings.some((b) => b.name === 'DB' && b.type === 'd1' && b.database_id === resources.databaseId))
      ) {
        throw new Stop('Aborted updater setup because a different Worker with the same name exists');
      }
      if (!isDeepStrictEqual(survey(job, true), { resources, versionId, plan })) throw new Stop('Target deployment changed during setup');
      return (token) => {
        if (wrangler(updater, true, ['deploy', '--tag', UPDATER_TAG], { UPDATE_TOKEN: token }).status !== 0)
          throw new Stop('Could not complete updater Worker setup. Check deployment status and Cron Trigger');
      };
    },
  });
}

export async function deploy(argv: readonly string[], io: Io, setupOnly = false): Promise<number> {
  const parsed = parseArgs(argv, [
    { name: 'name' },
    { name: 'updates', boolean: true },
    { name: 'yes', short: 'y', boolean: true },
    { name: 'help', short: 'h', boolean: true },
  ]);
  if (flagOn(parsed, 'help')) {
    io.out(setupOnly ? UPDATE_HELP : HELP);
    return 0;
  }
  if (parsed.positionals.length > 0) throw new UsageError(`Too many arguments: ${parsed.positionals.join(' ')}`);
  const name = flagValue(parsed, 'name') ?? 'tasklog';
  if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(name)) {
    throw new UsageError('--name must be 63 characters or fewer using lowercase letters, digits, and hyphens, starting and ending with a letter or digit');
  }
  const yes = flagOn(parsed, 'yes');
  if (!yes && !io.interactive) throw new UsageError('Pass --yes to deploy non-interactively');
  // wrangler reads the paths in its config from the folder of that config, not from here.
  const server = path.resolve(io.env.TASKLOG_SERVER_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), 'server'));
  const shipped = readShipped(server);
  const requested = setupOnly || flagOn(parsed, 'updates');
  if (requested && !updaterAvailable(server)) throw new UsageError('Requires the official npm release with signed update support');

  // wrangler moves into this folder, so a relative TMPDIR would send it looking for its config somewhere else.
  const dir = mkdtempSync(path.resolve(tmpdir(), 'tasklog-deploy-'));
  try {
    const job: Job = { io, name, server, shipped, dir, config: path.join(dir, 'wrangler.json'), report: path.join(dir, 'report.ndjson') };
    if (setupOnly) {
      if (!yes && !/^y(es)?$/i.test((await io.ask(`Configure an updater Worker for "${name}"? [y/N] `)).trim())) return 1;
      await connectUpdater(job, !yes);
      return 0;
    }
    const seen = survey(job);
    if (yes && requested) {
      if (seen.plan !== 'update')
        throw new UsageError(
          `For the initial deploy, run npx tasklog-cli@${VERSION} deploy --yes --name ${name}, register the administrator, then run ${updateCommand(name)} --yes.`
        );
      requireAdmin((statement) => executeSql(job, statement), io.env.TASKLOG_UPDATE_OPERATOR);
    }
    if (!yes) {
      if (!(await confirmed(job, seen.plan))) {
        io.err('Cancelled');
        return 1;
      }
      // The question can wait for minutes. A Worker that changed meanwhile is not the one that was agreed to.
      if (!isDeepStrictEqual(survey(job), seen)) {
        throw new Stop('Aborted because the Worker state changed while waiting for confirmation. Please try again');
      }
    }
    io.out(seen.plan === 'update' ? update(job, seen.versionId) : install(job, seen.plan, !yes));
    const offer = !yes && updaterAvailable(server);
    if (
      requested ||
      (offer && /^y(es)?$/i.test((await io.ask('Add an updater Worker to enable one-click updates for admins? [y/N] ')).trim()))
    ) {
      io.out('Main deployment is complete. To retry only updater setup, run ' + updateCommand(name) + '.');
      await connectUpdater(job, !yes);
    }
    return 0;
  } catch (err) {
    if (!(err instanceof Stop)) throw err;
    io.err(`Error: ${err.message}`);
    return 1;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
