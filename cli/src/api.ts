import { readFileSync } from 'node:fs';
import { UsageError } from '../../spec/client.ts';
import type { ApiRequest } from '../../spec/client.ts';
import { isRecord } from '../../spec/values.ts';
import type { Method } from '../../spec/types.ts';
import { flagOn, flagValue, parseArgs } from './args.ts';
import { requireConnection } from './config.ts';
import type { Io } from './io.ts';

const HELP = [
  'Call an arbitrary API endpoint and print the response as-is. The API reference is available at <Tasklog URL>/api/docs.',
  '',
  'Usage:',
  '  tasklog api [-X <method>] <path> [-f <name>=<value>]... [-F <name>=<value>]... [--input <file|->]',
  '',
  'Options:',
  '  -X, --method <method>       HTTP method. Defaults to GET, or POST when a body is provided',
  '  -f, --field <name>=<value>  String parameter. Sent as a query param for GET, or in the JSON body otherwise',
  '  -F, --typed <name>=<value>  Parameter parsed as JSON (number, true/false, null, array, object)',
  '      --input <file>          Read a JSON object from a file (- for stdin)',
  '',
  'Examples:',
  '  tasklog api /api/projects/TASK/issues -f statusId=not_closed',
  '  tasklog api -X PATCH /api/issues/TASK-12 -F status_id=3 -f comment=Done',
].join('\n');

const METHODS: readonly Method[] = ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'];

function splitPair(pair: string, flag: string): [string, string] {
  const equals = pair.indexOf('=');
  if (equals <= 0) throw new UsageError(`${flag} must be specified as <name>=<value>: ${pair}`);
  return [pair.slice(0, equals), pair.slice(equals + 1)];
}

function typedValue(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function parseInput(text: string): Record<string, unknown> {
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch {
    throw new UsageError('--input content is not valid JSON');
  }
  if (!isRecord(input)) throw new UsageError('--input must be a JSON object');
  return input;
}

export async function api(argv: readonly string[], io: Io): Promise<number> {
  const parsed = parseArgs(argv, [
    { name: 'method', short: 'X' },
    { name: 'field', short: 'f' },
    { name: 'typed', short: 'F' },
    { name: 'input' },
    { name: 'help', short: 'h', boolean: true },
  ]);
  const target = parsed.positionals.at(0);
  const extra = parsed.positionals.slice(1);
  if (flagOn(parsed, 'help') || target === undefined) {
    io.out(HELP);
    return target === undefined && !flagOn(parsed, 'help') ? 2 : 0;
  }
  if (extra.length > 0) throw new UsageError(`Too many arguments: ${extra.join(' ')}`);

  const fields: Record<string, unknown> = {};
  for (const pair of parsed.flags.get('field') ?? []) {
    const [name, value] = splitPair(String(pair), '-f');
    fields[name] = value;
  }
  for (const pair of parsed.flags.get('typed') ?? []) {
    const [name, value] = splitPair(String(pair), '-F');
    fields[name] = typedValue(value);
  }
  const input = flagValue(parsed, 'input');
  const hasBody = input !== undefined || Object.keys(fields).length > 0;
  const requested = (flagValue(parsed, 'method') ?? (input === undefined ? 'GET' : 'POST')).toUpperCase();
  const method = METHODS.find((candidate) => candidate === requested);
  if (!method) throw new UsageError(`Unsupported method: ${requested}. Specify one of ${METHODS.join(' / ')}`);

  const url = new URL(target.startsWith('/') ? target : `/api/${target}`, 'http://tasklog.invalid');
  if (url.host !== 'tasklog.invalid' || !url.pathname.startsWith('/api/'))
    throw new UsageError(`API path must start with /api/: ${target}`);
  const request: ApiRequest = { method, path: url.pathname, query: Object.fromEntries(url.searchParams) };
  if (method === 'GET') {
    for (const [name, value] of Object.entries(fields)) request.query[name] = typeof value === 'string' ? value : JSON.stringify(value);
  } else if (hasBody) {
    const base = input === undefined ? {} : parseInput(input === '-' ? await io.readInput() : readFileSync(input, 'utf8'));
    request.body = { ...base, ...fields };
  }

  const response = await io.connect(requireConnection(io.env))(request);
  const text = typeof response.data === 'string' ? response.data.trimEnd() : JSON.stringify(response.data, null, 2);
  if (response.status >= 400) {
    io.err(text || `HTTP ${response.status}`);
    return 1;
  }
  io.out(text);
  return 0;
}
