import { UsageError } from '../../spec/client.ts';
import { importBacklog } from './import-backlog.ts';
import type { BacklogImportDeps } from './import-backlog.ts';
import type { Io } from './io.ts';

const HELP = [
  'Convert data from external services into portable JSON or import it directly into Tasklog.',
  '',
  'Usage:',
  '  tasklog import <source> [options]',
  '',
  'Supported sources:',
  '  backlog  Import issues, comments, wikis, and custom fields from Backlog API v2 (read-only)',
  '  jooto    Import from Jooto export CSVs or public API (SQLite/ZIP support is experimental)',
  '',
  'Examples:',
  '  tasklog import jooto tasks.csv --dry-run',
  '  tasklog import backlog --help',
  '  BACKLOG_API_KEY=... tasklog import backlog -d example.backlog.com -p PROJ -o proj-export.json',
  '  BACKLOG_API_KEY=... tasklog import backlog -d example.backlog.com -p PROJ',
].join('\n');

const isHelp = (word: string | undefined): boolean => word === '--help' || word === '-h' || word === 'help';

/** Dispatches `tasklog import <source>` subcommands. */
export async function importCommand(argv: readonly string[], io: Io, deps?: BacklogImportDeps): Promise<number> {
  const first = argv.at(0);
  if (first === undefined || isHelp(first)) {
    io.out(HELP);
    return 0;
  }
  if (first === 'backlog') return importBacklog(argv.slice(1), io, deps);
  if (first === 'jooto') {
    const { importJooto } = await import('./import-jooto.ts');
    return importJooto(argv.slice(1), io);
  }
  throw new UsageError(`Unknown import source: ${first}. Supported sources: backlog, jooto`);
}
