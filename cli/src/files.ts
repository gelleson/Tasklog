import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import * as v from 'valibot';
import { ApiError, IssueRef, UsageError, callOperation } from '../../spec/client.ts';
import { OPERATIONS } from '../../spec/operations.ts';
import { flagOn, flagValue, parseArgs } from './args.ts';
import { requireConnection, resolveSettings } from './config.ts';
import { BUILT_IN } from './help.ts';
import { ConnectionError } from './http.ts';
import type { Io } from './io.ts';

const MEDIA_TYPES: Readonly<Record<string, string>> = {
  '.csv': 'text/csv',
  '.gif': 'image/gif',
  '.html': 'text/html',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.json': 'application/json',
  '.md': 'text/markdown',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain',
  '.webp': 'image/webp',
  '.zip': 'application/zip',
};

const usage = (cli: string): string => BUILT_IN.find((command) => command.cli === cli)!.usage;

const UPLOAD_HELP = [
  'Upload files (up to 25MB per file). With --issue, files are attached to the issue; otherwise they are uploaded as shared files.',
  '',
  'Usage:',
  `  ${usage('file upload')}`,
  '',
  'Options:',
  '  -p, --project <key>    Project (defaults to TASKLOG_PROJECT, or the issue project when --issue is given)',
  '      --folder <folder>  Destination folder for shared files. Defaults to /',
  '      --issue <key>      Issue key to attach files to',
  '      --json             Output JSON. Returns uploaded / unconfirmed / not_sent if any file outcome is uncertain',
].join('\n');

const DOWNLOAD_HELP = [
  'Download a file. Find file IDs with tasklog file list or tasklog issue view.',
  '',
  'Usage:',
  `  ${usage('file download')}`,
  '',
  'Options:',
  '  -o, --output <path>  Destination path. Defaults to the original filename in the current directory (will not overwrite). Use - for stdout',
].join('\n');

const Uploaded = v.object({ attachment: v.object({ id: v.number(), filename: v.string() }) });

export async function upload(argv: readonly string[], io: Io): Promise<number> {
  const parsed = parseArgs(argv, [
    { name: 'project', short: 'p' },
    { name: 'folder' },
    { name: 'issue' },
    { name: 'json', boolean: true },
    { name: 'help', short: 'h', boolean: true },
  ]);
  if (flagOn(parsed, 'help')) {
    io.out(UPLOAD_HELP);
    return 0;
  }
  if (parsed.positionals.length === 0) throw new UsageError(`Specify file(s) to upload. Usage: ${usage('file upload')}`);

  const transport = io.connect(requireConnection(io.env));
  const issueKey = flagValue(parsed, 'issue');
  let project = flagValue(parsed, 'project');
  let issueId: number | undefined;
  if (issueKey !== undefined) {
    const viewIssue = OPERATIONS.find((op) => op.id === 'issues.get')!;
    const result = await callOperation(viewIssue, { issue: issueKey }, transport);
    if (!v.is(IssueRef, result)) throw new ConnectionError('Invalid issue response format');
    const { issue } = result;
    issueId = issue.id;
    project ??= issue.project_key;
  }
  project ??= resolveSettings(io.env).project;
  if (!project) throw new UsageError('Specify a project with -p (e.g. -p TASK)');

  const uploadFile = OPERATIONS.find((op) => op.id === 'files.upload')!;
  const results: v.InferOutput<typeof Uploaded>[] = [];
  for (const [index, file] of parsed.positionals.entries()) {
    let content: Buffer;
    try {
      content = readFileSync(file);
    } catch (err) {
      throw new UsageError(`Cannot read file: ${file} (${err instanceof Error ? err.message : String(err)})`);
    }
    const result = await callOperation(
      uploadFile,
      {
        project,
        filename: path.basename(file),
        content_base64: content.toString('base64'),
        content_type: MEDIA_TYPES[path.extname(file).toLowerCase()],
        folder: flagValue(parsed, 'folder'),
        issue_id: issueId,
      },
      transport
    );
    if (!v.is(Uploaded, result)) {
      const notSent = parsed.positionals.slice(index + 1);
      io.err(`Could not confirm upload result: ${file}. Check the file list before retrying`);
      if (notSent.length > 0) io.err(`Files not sent: ${notSent.join(', ')}`);
      if (flagOn(parsed, 'json')) {
        io.out(JSON.stringify({ uploaded: results, unconfirmed: file, not_sent: notSent }, null, 2));
      }
      return 1;
    }
    results.push(result);
    if (!flagOn(parsed, 'json')) io.out(`Uploaded: ${result.attachment.filename} (ID ${result.attachment.id})`);
  }
  if (flagOn(parsed, 'json')) io.out(JSON.stringify(results.length === 1 ? results[0] : results, null, 2));
  return 0;
}

/**
 * The name the uploader chose, as its last path segment so it stays in the current directory. A hidden name such as
 * `.envrc`, or one with control characters, is replaced by a plain one.
 */
function nameFrom(response: Response, id: string): string {
  const named = /filename\*=UTF-8''([^;]+)/.exec(response.headers.get('Content-Disposition') ?? '')?.[1];
  const name = path.basename(named ? decodeURIComponent(named) : '');
  return !name || name.startsWith('.') || /\p{Cc}/u.test(name) ? `attachment-${id}` : name;
}

export async function download(argv: readonly string[], io: Io): Promise<number> {
  const parsed = parseArgs(argv, [
    { name: 'output', short: 'o' },
    { name: 'help', short: 'h', boolean: true },
  ]);
  if (flagOn(parsed, 'help')) {
    io.out(DOWNLOAD_HELP);
    return 0;
  }
  const id = parsed.positionals.at(0);
  const extra = parsed.positionals.slice(1);
  if (id === undefined || extra.length > 0 || !/^\d+$/.test(id))
    throw new UsageError(`Specify one file ID. Usage: ${usage('file download')}`);

  const response = await io.fetch(requireConnection(io.env), `/api/attachments/${id}/download`);
  if (!response.ok) {
    throw ApiError.fromResponse({ status: response.status, data: await response.json().catch(() => null) });
  }
  const content = new Uint8Array(await response.arrayBuffer());
  const output = flagValue(parsed, 'output');
  if (output === '-') {
    process.stdout.write(content);
    return 0;
  }
  const target = output ?? nameFrom(response, id);
  try {
    writeFileSync(target, content, { flag: output === undefined ? 'wx' : 'w' });
  } catch (err) {
    if (!(err instanceof Error && 'code' in err && err.code === 'EEXIST')) throw err;
    throw new UsageError(`File already exists, not overwritten: ${target}. Use -o to specify a destination`);
  }
  io.out(`Saved: ${target} (${content.length} bytes)`);
  return 0;
}
