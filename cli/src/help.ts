import { argumentsOf } from '../../spec/client.ts';
import type { Argument } from '../../spec/client.ts';
import { OPERATIONS } from '../../spec/operations.ts';
import type { Field, Operation } from '../../spec/types.ts';
import { displayWidth } from './output.ts';

/** What each command noun manages, in the order the overview lists them. */
export const NOUNS: Readonly<Record<string, string>> = {
  diagram: 'Diagrams',
  issue: 'Issues',
  project: 'Projects',
  wiki: 'Wiki',
  document: 'Documents',
  file: 'Shared files',
  repo: 'Linked GitHub repositories',
  notification: 'Notifications',
  member: 'Project members',
  category: 'Categories',
  milestone: 'Milestones',
  release: 'Releases',
  status: 'Statuses',
  'issue-type': 'Issue types',
  webhook: 'Webhooks',
  user: 'Users',
  team: 'Teams',
  space: 'Space',
};

/** Commands the CLI implements itself, next to the ones derived from the catalogue. */
export const BUILT_IN: readonly { cli: string; summary: string; usage: string }[] = [
  {
    cli: 'file upload',
    summary: 'Upload files',
    usage: 'tasklog file upload [-p <project>] <file>... [--folder <folder>] [--issue <issue-key>]',
  },
  { cli: 'file download', summary: 'Download a file', usage: 'tasklog file download <file-id> [-o <path>]' },
];

export const flagName = (name: string): string => name.replaceAll('_', '-');

/** Path parameters other than the project, then the fields taken by position. */
export function positionalArguments(op: Operation): Argument[] {
  return argumentsOf(op).filter((argument) => (argument.in === 'path' ? argument.name !== 'project' : argument.field.positional === true));
}

export const takesProject = (op: Operation): boolean =>
  argumentsOf(op).some((argument) => argument.in === 'path' && argument.name === 'project');

function columns(rows: readonly (readonly [string, string])[]): string[] {
  const width = Math.max(0, ...rows.map(([left]) => displayWidth(left)));
  return rows.map(([left, right]) => `  ${left}${' '.repeat(width - displayWidth(left))}  ${right}`.trimEnd());
}

function placeholder(field: Field): string {
  if (field.enum) return '<value>';
  if (field.lookup) return field.type === 'integer' ? '<name|ID>' : '<name|ID,...>';
  if (field.type === 'string[]' || field.type === 'integer[]') return '<a,b,...>';
  if (field.type === 'object' || field.type === 'object[]') return '<JSON>';
  return field.type === 'string' ? '<string>' : '<number>';
}

function usageOf(op: Operation): string {
  const parts = [`tasklog ${op.cli!}`];
  if (takesProject(op)) parts.push('[-p <project>]');
  for (const { name, field, in: where } of positionalArguments(op))
    parts.push(where === 'path' || field.required ? `<${name}>` : `[${name}]`);
  if (argumentsOf(op).some((argument) => !positionalArguments(op).includes(argument) && argument.name !== 'project'))
    parts.push('[options]');
  return parts.join(' ');
}

const COMMON_OPTIONS: readonly (readonly [string, string])[] = [
  ['    --json', 'Output as JSON'],
  ['    --fields <a,b,...>', 'Select output fields (* for all). Use a.b for nested fields'],
  ['-y, --yes', 'Skip confirmation prompts for destructive actions'],
  ['-h, --help', 'Show help'],
];

export function commandHelp(op: Operation): string {
  const positional = positionalArguments(op);
  const options = argumentsOf(op).filter((argument) => !positional.includes(argument));
  const lines = [op.description ? `${op.summary}. ${op.description}` : op.summary, '', 'Usage:', `  ${usageOf(op)}`];
  if (positional.length > 0) {
    lines.push(
      '',
      'Arguments:',
      ...columns(positional.map(({ name, field }) => [name, field.lookup ? `${field.description} (name or ID)` : field.description]))
    );
  }
  const rows = options.map(({ name, field }): [string, string] => {
    const short = field.short ? `-${field.short}, ` : '    ';
    const flag = field.type === 'boolean' ? `--[no-]${flagName(name)}` : `--${flagName(name)} ${placeholder(field)}`;
    const notes = [
      field.enum ? field.enum.join(' / ') : '',
      name === 'project' ? 'defaults to TASKLOG_PROJECT' : field.required ? 'required' : '',
    ].filter(Boolean);
    return [`${short}${flag}`, `${field.description}${notes.map((note) => ` (${note})`).join('')}`];
  });
  lines.push('', 'Options:', ...columns([...rows, ...COMMON_OPTIONS]));
  if (options.some(({ field }) => field.type === 'string' && !field.lookup))
    lines.push('', 'Pass - for a string value to read it from stdin.');
  lines.push('', `API: ${op.method} ${op.path}`);
  return lines.join('\n');
}

/** The commands under a noun, such as `issue list` under `issue`. */
export function commandsOf(noun: string): { cli: string; summary: string }[] {
  return [
    ...OPERATIONS.filter((op) => op.cli?.startsWith(`${noun} `)).map((op) => ({ cli: op.cli!, summary: op.summary })),
    ...BUILT_IN,
  ].filter((command) => command.cli.startsWith(`${noun} `));
}

export function nounHelp(noun: string): string {
  return [
    `Manage ${NOUNS[noun] ?? noun}.`,
    '',
    'Usage:',
    `  tasklog ${noun} <subcommand> [arguments] [options]`,
    '',
    'Subcommands:',
    ...columns(commandsOf(noun).map(({ cli, summary }) => [cli.slice(noun.length + 1), summary])),
    '',
    `Run tasklog ${noun} <subcommand> --help for arguments and options.`,
  ].join('\n');
}

export function mainHelp(): string {
  const single = OPERATIONS.filter((op) => op.cli && !op.cli.includes(' ')).map((op): [string, string] => [op.cli!, op.summary]);
  const nouns = Object.entries(NOUNS).map(([noun, label]): [string, string] => [
    noun,
    `${label} (${commandsOf(noun)
      .map(({ cli }) => cli.slice(noun.length + 1))
      .join(' / ')})`,
  ]);
  return [
    'Interact with Tasklog from the command line.',
    '',
    'Usage:',
    '  tasklog <command> [subcommand] [arguments] [options]',
    '',
    'Commands:',
    ...columns([...nouns, ...single]),
    '',
    'Other commands:',
    ...columns([
      ['auth', 'Configure server URL and API key (login / status / logout)'],
      ['api', 'Call an arbitrary API endpoint'],
      ['mcp', 'Start an MCP server for AI agents over stdio'],
      ['update', 'Configure one-click updates on an existing Tasklog'],
      ['deploy', 'Deploy or update the bundled Tasklog on your Cloudflare account'],
      ['import', 'Convert and import data from external services (backlog, jooto)'],
    ]),
    '',
    'Common options:',
    ...columns([
      ['-p, --project <key>', 'Project key (defaults to TASKLOG_PROJECT)'],
      ...COMMON_OPTIONS,
      ['    --version', 'Show version'],
    ]),
    '',
    'Environment variables:',
    ...columns([
      ['TASKLOG_URL', 'Tasklog URL (e.g. https://tasklog.example.com)'],
      ['TASKLOG_API_KEY', 'API key (found under "Personal Settings / API Keys" in the top-right menu)'],
      ['TASKLOG_PROJECT', 'Default project key used when -p is omitted'],
    ]),
    '',
    'Examples:',
    '  tasklog auth login --url https://tasklog.example.com',
    '  tasklog issue list -p TASK --status Open,InProgress --assignee me',
    '  tasklog issue create -p TASK --summary "Login fails" --priority High --assignee me',
    '  tasklog issue comment TASK-12 --body "Fixed" --status Done',
    '  tasklog issue view TASK-12 --json',
  ].join('\n');
}
