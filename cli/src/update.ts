import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import * as v from 'valibot';
import { UsageError } from '../../spec/client.ts';
import { DEPLOYMENT_HEADER, deploymentHash } from '../../spec/deployment.ts';
import { VERSION } from '../../spec/version.ts';
import { cloudflare } from '../../updater/cloudflare.ts';
import type { Target } from '../../updater/types.ts';
import { administrator, lock, pendingJob, register, registration, unlock } from './update-queries.ts';
import { issueUpdateToken } from './update-token.ts';
import type { Io } from './io.ts';

const Installer = v.pipe(
  v.string(),
  v.parseJson(),
  v.object({
    version: v.literal(VERSION),
    buildId: v.pipe(v.string(), v.nonEmpty()),
    publicKey: v.pipe(v.string(), v.nonEmpty()),
    migrations: v.string(),
    names: v.array(v.string()),
    model: v.string(),
  })
);

export const UPDATER_TAG = 'tasklog-updater';
export const UPDATE_HELP = [
  'Connect a dedicated updater Worker to an existing Tasklog deployment. Does not deploy Tasklog itself.',
  'Usage: tasklog update [--name <Worker name>] [--yes]',
  'Use the official CLI matching the running version. Verifies the target deployment, allowed administrator, and update token.',
  'For non-interactive runs, set CLOUDFLARE_ACCOUNT_ID, TASKLOG_ORIGIN, and TASKLOG_UPDATE_OPERATOR (admin user ID or email).',
  'If TASKLOG_UPDATE_TOKEN is unset and your deploy API token can issue tokens, a scoped token will be created automatically.',
].join('\n');

export function updaterAvailable(server: string) {
  return existsSync(path.join(server, '../updater.json')) && existsSync(path.join(server, '../updater.mjs'));
}

interface Installation {
  io: Io;
  server: string;
  name: string;
  dir: string;
  versionId: string;
  databaseId: string;
  bucketName: string;
  jurisdiction?: string;
  url?: string;
  interactive: boolean;
  sql: (statement: string) => Record<string, unknown>[];
  prepare: (name: string, config: string) => (token: string) => void;
}
export function updateCommand(name: string) {
  return `npx tasklog-cli@${VERSION} update --name ${name}`;
}

export function withMaintenance<T>(sql: Installation['sql'], work: () => T): T {
  const owner = crypto.randomUUID();
  let acquired: boolean | undefined;
  try {
    acquired = sql(lock(owner)).length === 1;
    if (!acquired) throw new UsageError('An update, disable operation, or manual deployment is already in progress. Check update_jobs and update_maintenance');
    return work();
  } finally {
    // A lost response can leave a committed INSERT. Only the owner generated here may be released.
    if (acquired !== false) releaseMaintenance(sql, owner, acquired);
  }
}

function releaseMaintenance(sql: Installation['sql'], owner: string, acquired = false) {
  const recovery = new UsageError(
    `Could not confirm lock release. Verify deployments and updates are stopped, then delete only the row in D1 update_maintenance where owner is ${owner}.`
  );
  let released;
  try {
    released = sql(unlock(owner));
  } catch {
    throw recovery;
  }
  if (acquired && released.length !== 1) throw recovery;
}

export function requireAdmin(sql: Installation['sql'], operator: string | undefined) {
  if (!operator || !(/^[\w.-]+$/.test(operator) || /^[^\s@\0]+@[^\s@\0]+$/.test(operator)))
    throw new UsageError('Specify an administrator user ID or email in TASKLOG_UPDATE_OPERATOR');
  const actor = sql(administrator(operator)).at(0)?.id;
  if (typeof actor !== 'number' || !Number.isSafeInteger(actor)) throw new UsageError('Specify a valid space administrator');
  return actor;
}

export async function setupUpdates(install: Installation) {
  const { server, name, dir, io, versionId, databaseId, bucketName, jurisdiction, sql } = install;
  if (!updaterAvailable(server)) throw new UsageError('Requires the official npm release with signed update support');
  if (name.length > 55) throw new UsageError('Worker name must be 55 characters or fewer to create an updater Worker');
  const parsed = v.safeParse(Installer, readFileSync(path.join(server, '../updater.json'), 'utf8'));
  if (!parsed.success) throw new UsageError('Could not verify updater distribution metadata');
  const installer = parsed.output;
  async function input(key: string, label: string, hidden = false) {
    const value = io.env[key] || (install.interactive ? (await io.ask(label + ' ', hidden)).trim() : '');
    if (!value) throw new UsageError('Please set ' + key);
    return value;
  }
  const origin = io.env.TASKLOG_ORIGIN || install.url || (await input('TASKLOG_ORIGIN', 'Public Tasklog URL (https://...)'));
  if (!origin.startsWith('https://') || new URL(origin).origin !== origin)
    throw new UsageError('Specify an HTTPS origin without a trailing slash');
  const account = await input('CLOUDFLARE_ACCOUNT_ID', 'Cloudflare account ID');
  const operator = await input(
    'TASKLOG_UPDATE_OPERATOR',
    'After registering an administrator, enter the admin user ID or email allowed to trigger updates.'
  );
  const actor = requireAdmin(sql, operator);
  if (sql(pendingJob).length) throw new UsageError('Check the result of the previous update before continuing');
  const health = await fetch(origin + '/api/health', { redirect: 'error', signal: AbortSignal.timeout(15000) });
  if (!health.ok) throw new UsageError('Could not verify health status');
  if (health.headers.get(DEPLOYMENT_HEADER) !== (await deploymentHash(versionId)))
    throw new UsageError('Public URL does not match the target Worker deployment');
  const expected = v.object({
    build: v.object({ distribution: v.literal('official'), version: v.literal(VERSION), buildId: v.literal(installer.buildId) }),
  });
  if (!v.is(expected, await health.json())) throw new UsageError('Use the official CLI matching the running build');
  const issued = io.env.TASKLOG_UPDATE_TOKEN ? null : await issueUpdateToken(io, account, name);
  if (!issued && install.interactive && !io.env.TASKLOG_UPDATE_TOKEN)
    io.out('Create an update-only token in Cloudflare. Guide: https://developers.cloudflare.com/workers/authorization/workers/');
  const token =
    issued?.value ??
    (await input('TASKLOG_UPDATE_TOKEN', `Update-only API token with Editor granted only on "${name}" in Cloudflare (hidden)`, true));
  if (token === io.env.CLOUDFLARE_API_TOKEN) throw new UsageError('Create a dedicated token separate from the deploy token');
  const target: Target = {
    name,
    origin,
    account,
    database: databaseId,
    bucket: bucketName,
    jurisdiction,
    runnerId: crypto.randomUUID(),
    installer,
  };
  const state = { started: false };
  try {
    await cloudflare(target, token).check(versionId);
    withMaintenance(sql, () => {
      // Keep the currently enrolled identity valid even if D1 fails after Wrangler has replaced the Worker.
      const previous = sql(registration).at(0)?.runner_id;
      if (typeof previous === 'string') target.previousRunnerId = previous;
      const updater = name + '-updates';
      const config = path.join(dir, 'updater.json');
      writeFileSync(
        config,
        JSON.stringify({
          name: updater,
          account_id: account,
          main: path.join(server, '../updater.mjs'),
          no_bundle: true,
          compatibility_date: '2026-03-27',
          workers_dev: false,
          preview_urls: false,
          triggers: { crons: ['* * * * *'] },
          vars: { TARGET: target },
          d1_databases: [{ binding: 'DB', database_id: databaseId }],
        })
      );
      const deploy = install.prepare(updater, config);
      // Wrangler can publish the Worker before failing to register its Cron trigger.
      state.started = true;
      deploy(token);
      if (issued) io.out('Created update-only token "' + issued.label + '" and configured it on the updater Worker.');
      if (sql(register(target.runnerId, versionId, installer.buildId, actor)).length !== 1)
        throw new UsageError('Could not confirm updater registration. Check administrator permissions and running updates');
      io.out(`Configured updater Worker "${updater}". It will check for updates on the next scheduled run.`);
    });
  } catch (err) {
    if (!state.started) await issued?.revoke();
    else if (issued)
      io.err(
        `Check deployment status and Cron, then reconfigure with ${updateCommand(name)}. Revoke token "${issued.label}" only after confirming it is unused.`
      );
    throw err;
  }
}
