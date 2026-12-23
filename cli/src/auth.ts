import * as v from 'valibot';
import { hostname } from 'node:os';
import { ApiError, UsageError, send } from '../../spec/client.ts';
import type { Transport } from '../../spec/client.ts';
import { VERSION } from '../../spec/version.ts';
import { flagOn, flagValue, parseArgs } from './args.ts';
import { configPath, loadConfig, removeConfig, resolveSettings, saveConfig } from './config.ts';
import type { Io } from './io.ts';

const HELP = [
  'Configure the Tasklog server URL and API key.',
  '',
  'Usage:',
  '  tasklog auth login [--url <URL>] [--with-token] [--project <key>]',
  '  tasklog auth status',
  '  tasklog auth logout',
  '',
  'login options:',
  '  --url <URL>        Tasklog URL (e.g. https://tasklog.example.com)',
  '  --with-token       Read the API key from stdin (e.g. tasklog auth login --url <URL> --with-token < key.txt)',
  '  --project <key>    Default project to use when -p is omitted',
  '',
  'Running login interactively without --with-token opens your browser to approve access and issue an API key.',
  'You can find your API key under "Personal Settings / API Keys" in the top-right menu.',
  'Environment variables TASKLOG_URL, TASKLOG_API_KEY, and TASKLOG_PROJECT take precedence over saved values.',
].join('\n');

const EXPIRED = 'Timed out. Please run tasklog auth login again';
const START_TIMEOUT_MS = 30_000;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

const Me = v.object({ user: v.nullable(v.object({ user_id: v.string(), name: v.string(), role: v.string() })) });

const Text = v.pipe(v.string(), v.nonEmpty());
const UserCode = v.pipe(v.string(), v.regex(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/));
const Positive = v.pipe(v.number(), v.finite(), v.gtValue(0));

const Started = v.object({ device_code: Text, user_code: UserCode, verification_path: Text, expires_in: Positive, interval: Positive });
type Started = v.InferOutput<typeof Started>;

/** A key or an expiry that is not text is read as absent. */
const Collected = v.object({
  status: v.picklist(['pending', 'approved', 'denied', 'expired']),
  api_key: v.fallback(v.optional(v.string()), undefined),
  expires_at: v.fallback(v.nullish(v.string(), null), null),
});

/** How a browser sign-in ended: with a key, refused with a message, or not offered by the server at all. */
type BrowserLogin = { apiKey: string; expiresAt: string | null } | { failed: string } | { unsupported: true };

const maskKey = (key: string): string => `${key.slice(0, 7)}${'*'.repeat(8)}`;

/** Polls a sign-in until the browser decides or the request lapses by monotonic or wall-clock time. */
async function pollLogin(transport: Transport, io: Io, started: Started, startMono: number, startWall: number): Promise<BrowserLogin> {
  const intervalSec = Math.max(1, started.interval);
  const expiresMs = started.expires_in * 1000;
  const remainingMs = () => expiresMs - Math.max(io.now() - startMono, Date.now() - startWall, 0);
  let waitMs = intervalSec * 1000;
  for (;;) {
    if (remainingMs() <= waitMs) return { failed: EXPIRED };
    await io.sleep(waitMs);
    const left = remainingMs();
    if (left <= 0) return { failed: EXPIRED };
    waitMs = intervalSec * 1000;
    let rawAnswer: unknown;
    try {
      rawAnswer = await send(transport, {
        method: 'POST',
        path: '/api/cli-auth/token',
        query: {},
        body: { device_code: started.device_code },
        // Node takes whole milliseconds only.
        signal: AbortSignal.timeout(Math.max(1, Math.ceil(left))),
      });
    } catch (err) {
      // Whatever stopped the poll, the request it asked about is gone by now.
      if (remainingMs() <= 0) return { failed: EXPIRED };
      if (err instanceof ApiError && err.status === 404) return { failed: EXPIRED };
      if (!(err instanceof ApiError && err.status === 429)) throw err;
      waitMs = Math.max(1, err.retryAfter ?? intervalSec) * 1000;
      continue;
    }
    const answer = v.safeParse(Collected, rawAnswer);
    if (remainingMs() <= 0) return { failed: EXPIRED };
    if (!answer.success) return { failed: 'Received an invalid authentication response from the server' };
    const { status, api_key, expires_at } = answer.output;
    if (status === 'approved') {
      return api_key ? { apiKey: api_key, expiresAt: expires_at } : { failed: 'Received an invalid authentication response from the server' };
    }
    if (status === 'denied') return { failed: 'Authorization was denied in the browser' };
    if (status === 'expired') return { failed: EXPIRED };
  }
}

/** Starts a sign-in, shows where to approve it, and polls until the browser decides or the request lapses. */
async function browserLogin(url: string, io: Io): Promise<BrowserLogin> {
  const transport = io.connect({ url });
  let rawStarted: unknown;
  try {
    rawStarted = await send(transport, {
      method: 'POST',
      path: '/api/cli-auth/requests',
      query: {},
      body: { client_name: hostname(), client_version: VERSION },
      signal: AbortSignal.timeout(START_TIMEOUT_MS),
    });
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return { unsupported: true };
    throw err;
  }
  const parsed = v.safeParse(Started, rawStarted);
  if (!parsed.success) return { failed: 'Received an invalid login start response from the server' };
  const started = parsed.output;
  // Measure both monotonic and wall time from when the server answered so system suspend cannot stretch the deadline.
  const startMono = io.now();
  const startWall = Date.now();

  let target: URL;
  try {
    target = new URL(started.verification_path, `${url}/`);
  } catch {
    return { failed: 'Aborted because the server returned an invalid verification URL' };
  }
  if (
    target.origin !== new URL(url).origin ||
    target.pathname !== '/cli-auth' ||
    target.search !== `?code=${started.user_code}` ||
    target.username ||
    target.password ||
    target.hash
  ) {
    return { failed: 'Aborted because the server returned an invalid verification URL' };
  }
  io.err('Open the following URL in your browser, verify the confirmation code matches, and approve access.');
  io.err(`  ${target.href}`);
  io.err(`Verification code: ${started.user_code}`);
  if (!io.env.SSH_CONNECTION && !io.env.SSH_TTY) await io.openBrowser(target.href);
  return pollLogin(transport, io, started, startMono, startWall);
}

async function login(argv: readonly string[], io: Io): Promise<number> {
  const parsed = parseArgs(argv, [{ name: 'url' }, { name: 'with-token', boolean: true }, { name: 'project', short: 'p' }]);
  const saved = loadConfig(io.env);

  let url = flagValue(parsed, 'url') ?? io.env.TASKLOG_URL ?? saved.url;
  if (!url && io.interactive) url = (await io.ask('Tasklog URL: ')).trim();
  if (!url) throw new UsageError('Specify the Tasklog URL with --url');
  if (!/^https?:\/\//.test(url)) url = `https://${url}`;
  url = url.replace(/\/+$/, '');

  let apiKey: string;
  let expiresAt: string | null = null;
  if (flagOn(parsed, 'with-token')) apiKey = (await io.readInput()).trim();
  else if (io.interactive) {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(url);
    } catch {
      throw new UsageError(`Invalid Tasklog URL: ${url}`);
    }
    if (parsedUrl.protocol === 'http:' && !LOOPBACK_HOSTS.has(parsedUrl.hostname)) {
      io.err('This connection is unencrypted. Your API key may be intercepted.');
    }
    const result = await browserLogin(url, io);
    if ('failed' in result) {
      io.err(`Error: ${result.failed}`);
      return 1;
    }
    if ('unsupported' in result) {
      io.err('This Tasklog server does not support browser login. Please enter your API key.');
      apiKey = (await io.ask('API key (input is hidden): ', true)).trim();
    } else {
      ({ apiKey, expiresAt } = result);
    }
  } else throw new UsageError('When running non-interactively, pass --with-token and provide the API key via stdin');
  if (!apiKey) throw new UsageError('API key is empty');

  const me = await send(io.connect({ url, apiKey }), { method: 'GET', path: '/api/auth/me', query: {} }, Me);
  if (!me.user) throw new UsageError('Invalid API key. Check "Personal Settings / API Keys" in the top-right menu');

  // Approving in the browser can take minutes, and another login may have saved meanwhile. Its project is kept when
  // it is for this server. There is no lock; as in tasklog 2.2, the last one to save wins.
  const latest = loadConfig(io.env);
  saveConfig(io.env, { url, apiKey, project: flagValue(parsed, 'project') ?? (latest.url === url ? latest : saved).project });
  io.out(`Logged in to ${url} as ${me.user.name} (${me.user.user_id})`);
  io.out(`Saved configuration to: ${configPath(io.env)}`);
  if (expiresAt) io.out(`API key expires on: ${expiresAt.slice(0, 10)}`);
  return 0;
}

async function status(io: Io): Promise<number> {
  const { url, apiKey, project } = resolveSettings(io.env);
  if (!url || !apiKey) {
    io.err('Not logged in. Run tasklog auth login');
    return 1;
  }
  const me = await send(io.connect({ url, apiKey }), { method: 'GET', path: '/api/auth/me', query: {} }, Me);
  io.out(`URL: ${url}`);
  io.out(`API key: ${maskKey(apiKey)} (${io.env.TASKLOG_API_KEY ? 'TASKLOG_API_KEY env var' : configPath(io.env)})`);
  if (project) io.out(`Default project: ${project}`);
  if (!me.user) {
    io.err('Cannot authenticate with this API key');
    return 1;
  }
  io.out(`User: ${me.user.name} (${me.user.user_id}, ${me.user.role})`);
  return 0;
}

export async function auth(argv: readonly string[], io: Io): Promise<number> {
  const action = argv.at(0);
  const rest = argv.slice(1);
  if (action === 'login' && !rest.includes('--help') && !rest.includes('-h')) return login(rest, io);
  if (action === 'status') return status(io);
  if (action === 'logout') {
    removeConfig(io.env);
    io.out('Removed saved server URL and API key');
    return 0;
  }
  if (action !== undefined && action !== 'login' && action !== '--help' && action !== '-h') {
    throw new UsageError(`Unknown subcommand: auth ${action}. Specify one of login / status / logout`);
  }
  io.out(HELP);
  return 0;
}
