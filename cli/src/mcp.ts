import { PARSE_ERROR, createMcpServer } from '../../spec/mcp.ts';
import type { JsonRpcResponse } from '../../spec/mcp.ts';
import { GROUPS } from '../../spec/operations.ts';
import { UsageError } from '../../spec/client.ts';
import { VERSION } from '../../spec/version.ts';
import { flagOn, flagValue, parseArgs } from './args.ts';
import { requireConnection } from './config.ts';
import type { Io } from './io.ts';

const HELP = [
  'Start an MCP (Model Context Protocol) server for AI agents over stdio.',
  'Uses the server URL and API key from tasklog auth login, or TASKLOG_URL and TASKLOG_API_KEY.',
  '',
  'Usage:',
  '  tasklog mcp [--toolsets <a,b,...>] [--read-only]',
  '',
  'Options:',
  `  --toolsets <a,b,...>  Toolsets to enable (${GROUPS.map((group) => group.id).join(' / ')}). Defaults to all. Can also be set via TASKLOG_TOOLSETS`,
  '  --read-only           Enable read-only tools only. Can also be set via TASKLOG_READ_ONLY=1',
  '',
  'Example (register with Claude Code):',
  '  claude mcp add tasklog -e TASKLOG_URL=https://tasklog.example.com -e TASKLOG_API_KEY=pk_... -- tasklog mcp',
  '',
  'The Tasklog server also exposes the same MCP server at <Tasklog URL>/api/mcp (Streamable HTTP).',
].join('\n');

function parseLine(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

/** Serves the protocol over standard input and output: one JSON-RPC message per line each way. */
export async function mcp(argv: readonly string[], io: Io): Promise<number> {
  const parsed = parseArgs(argv, [{ name: 'toolsets' }, { name: 'read-only', boolean: true }, { name: 'help', short: 'h', boolean: true }]);
  if (flagOn(parsed, 'help')) {
    io.out(HELP);
    return 0;
  }
  const toolsets = (flagValue(parsed, 'toolsets') ?? io.env.TASKLOG_TOOLSETS ?? '')
    .split(',')
    .map((toolset) => toolset.trim())
    .filter(Boolean);
  const unknown = toolsets.filter((toolset) => !GROUPS.some((group) => group.id === toolset));
  if (unknown.length > 0) {
    throw new UsageError(`Unknown toolset(s): ${unknown.join(', ')}. Allowed values: ${GROUPS.map((group) => group.id).join(', ')}`);
  }
  const answer = createMcpServer({
    transport: io.connect(requireConnection(io.env)),
    version: VERSION,
    toolsets,
    readOnly: flagOn(parsed, 'read-only') || ['1', 'true'].includes(io.env.TASKLOG_READ_ONLY ?? ''),
  });

  async function respond(line: string): Promise<void> {
    const message = parseLine(line);
    if (message === undefined) {
      io.out(JSON.stringify(PARSE_ERROR));
      return;
    }
    if (!Array.isArray(message)) {
      const one = await answer(message);
      if (one) io.out(JSON.stringify(one));
      return;
    }
    const answers = (await Promise.all(message.map(answer))).filter((one): one is JsonRpcResponse => one !== undefined);
    if (answers.length > 0) io.out(JSON.stringify(answers));
  }

  // Standard output carries the protocol only, so anything for a person goes to standard error.
  io.err(`Tasklog MCP server ${VERSION} started on stdio`);
  const pending = new Set<Promise<void>>();
  for await (const line of io.inputLines()) {
    if (!line.trim()) continue;
    const task = respond(line).finally(() => pending.delete(task));
    pending.add(task);
  }
  await Promise.all(pending);
  return 0;
}
