import { parseCsvRows } from '../csv.ts';
import { detectHeader, headerName } from './detect.ts';
import { restoreEmoji } from './emoji.ts';
import { CsvBoard, isCalendarDate, zonedDate } from './model.ts';
import type { JChecklist, JDate, JTask, JootoSnapshot } from './model.ts';

export interface CsvSource {
  /** The project name, which is also the key of the board. */
  boardName: string;
  text: string;
  /** SHA-256 of the file, in hex. */
  fingerprint: string;
  timeZone: string;
}

/** The project name in a file name the old export gives, `YYYY-MM-DD_HHMMSS_<name>.csv`, or the name without its extension. */
export function boardNameFromFileName(fileName: string): string {
  const base = fileName.replace(/^.*[\\/]/, '').replace(/\.csv$/i, '');
  return /^\d{4}-\d{2}-\d{2}_\d{6}_(.+)$/.exec(base)?.[1] ?? base;
}

// The old export escapes these Markdown characters with a backslash; any other backslash is the user's own.
const ESCAPED = /\\([\\`*_{}[\]()#+\-.!>~|])/g;

export const unescapeMarkdown = (text: string): string => text.replace(ESCAPED, '$1');

/** A cell of the old export split at `, `. */
export const splitList = (cell: string): string[] =>
  cell
    .split(', ')
    .map((part) => part.trim())
    .filter(Boolean);

/**
 * A start date or deadline of the old export: `YYYY-MM-DD` for a date alone, ISO 8601 with an offset for a date
 * and time. The instant is read on the calendar of the time zone, so `+09:00` read in `Asia/Tokyo` stays as written.
 */
export function parseOldDate(cell: string, timeZone: string): JDate | undefined {
  const value = cell.trim();
  if (!value) return null;
  if (!isCalendarDate(value.slice(0, 10))) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return { date: value, time: null };
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(value)) return undefined;
  const instant = new Date(value);
  return Number.isNaN(instant.getTime()) ? undefined : zonedDate(instant, timeZone);
}

/** A comment cell: `<author>: <body>`. Without `: ` the whole cell is the body and the author is unknown. */
export function splitComment(cell: string): { author: string | null; body: string } {
  const at = cell.indexOf(': ');
  if (at === -1) return { author: null, body: restoreEmoji(cell.trim()) };
  return { author: cell.slice(0, at).trim() || null, body: restoreEmoji(cell.slice(at + 2).trim()) };
}

const COLUMNS = [
  'リスト',
  'タスク番号',
  'タスク名',
  '説明',
  'ラベル',
  '担当者',
  '開始日',
  '締切日',
  'チェックリスト',
  'チェックリスト項目',
  'コメント',
] as const;
type Column = (typeof COLUMNS)[number];
type Row = { line: number; cell: (column: Column) => string };

/** The task a row with a task number starts. A number that is not a whole number above 0, or is taken, gives none. */
function taskOf(board: CsvBoard, { line, cell }: Row, timeZone: string): JTask {
  if (!cell('タスク名').trim()) throw new Error(`Line ${line}: タスク名 (task name) is empty`);
  const numberText = cell('タスク番号').trim();
  const number = Number(numberText);
  const whole = /^\d+$/.test(numberText) && Number.isSafeInteger(number) && number > 0;
  if (!whole) board.warnings.push(`Line ${line}: Task number "${numberText}" is not a positive integer`);
  const baseKey = `#${whole ? number : numberText}`;
  const key = board.taskKey(baseKey, (n) => `${baseKey}~${n}`);
  if (key !== baseKey) board.warnings.push(`Line ${line}: Duplicate task number ${numberText}; renumbering as a separate task`);
  const date = (column: Column): JDate => {
    const parsed = parseOldDate(cell(column), timeZone);
    if (parsed === undefined) board.warnings.push(`Line ${line}: Could not parse ${column} "${cell(column)}" as a date; left blank`);
    return parsed ?? null;
  };
  const labels = cell('ラベル').trim();
  return board.addTask({
    key,
    number: key === baseKey && whole ? number : null,
    list_key: board.list(cell('リスト').trim()),
    title: cell('タスク名').trim(),
    description: unescapeMarkdown(cell('説明')),
    status: null,
    start: date('開始日'),
    deadline: date('締切日'),
    effort: null,
    actual: null,
    label_keys: labels === '指定なし' ? [] : splitList(labels).map(board.label),
    assignee_keys: splitList(cell('担当者')).map(board.user),
  });
}

/**
 * Reads the old CSV export of one project. A row with a task number starts a task; the rows after it only add
 * checklist items and comments. An item belongs to the checklist named last. The export leaves out statuses,
 * attachments, item completion, comment times, archived data and Jooto ids, so those are null or empty.
 */
export function readOldCsv(source: CsvSource): JootoSnapshot {
  const rows = parseCsvRows(source.text);
  const header = rows.at(0);
  if (!header || detectHeader(header) !== 'old')
    throw new Error('Not a Jooto old export CSV (column 1 must be "リスト", column 2 "タスク番号", and column "タスク名" is required)');
  const index = new Map(header.map((cell, i) => [headerName(cell), i]));
  const board = new CsvBoard();
  let task: JTask | null = null;
  let checklist: JChecklist | null = null;

  rows.slice(1).forEach((values, i) => {
    if (values.every((value) => value.trim() === '')) return;
    const line = i + 2;
    const cell = (column: Column): string => {
      const at = index.get(column);
      return at === undefined ? '' : (values[at] ?? '');
    };
    if (cell('タスク番号').trim()) {
      task = taskOf(board, { line, cell }, source.timeZone);
      checklist = null;
    }
    if (!task) {
      board.warnings.push(`Line ${line}: Skipped continuation row appearing before any row with a task number`);
      return;
    }
    const checklistName = cell('チェックリスト').trim();
    const item = cell('チェックリスト項目').trim();
    if (checklistName || (item && !checklist)) {
      checklist = { title: checklistName, items: [] };
      task.checklists.push(checklist);
    }
    if (item && checklist) checklist.items.push({ content: item, checked: null, assignee_keys: [], start: null, deadline: null });
    const comment = cell('コメント');
    if (comment.trim()) {
      const { author, body } = splitComment(comment);
      board.addComment(task, author, body, null);
    }
  });
  return board.snapshot('old_csv', source.boardName, source.fingerprint);
}
