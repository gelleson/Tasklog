import type { Page } from '../../spec/diagrams/scene.ts';
import { api, esc, optionsHtml } from '../api.ts';
import { customFieldRowsHtml } from '../views/custom-fields.ts';
import { fixedRow, issueBatch, issueRow, type BatchRow } from './batch-issues.ts';
import { readDiagram } from './client.ts';
import { labels } from './editor-commands.ts';
import './batch-issues.css';

interface Review {
  actor: number;
  diagramId: string;
  projectId: number;
  rev: number;
  epoch: number;
  page: Page;
  ids: string[];
  live: () => boolean;
  current(): boolean;
}

type Choice = { id: number; name: string };
interface ProjectMeta {
  project: { id: number; project_key: string; name: string; subtasking_enabled: number; archived: number; my_role: string };
  members: Choice[];
  issueTypes: Choice[];
  customFields: (Choice & { required: number })[];
}

const pageSize = 20;
const remembered = new WeakMap<HTMLElement, Map<string, BatchRow>>();
type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

function selectionRows(host: HTMLElement, review: Review, meta: ProjectMeta) {
  const { actor, diagramId, projectId, page, ids, epoch } = review;
  const memory = remembered.get(host) ?? new Map<string, BatchRow>();
  remembered.set(host, memory);
  const byId = new Map(page.elements.map((shape) => [shape.id, shape]));
  return Array.from(new Set(ids), (id) => {
    const shape = byId.get(id);
    if (!shape || shape.hidden || shape.locked) throw new Error('Please reselect the target shapes');
    const key = JSON.stringify([actor, diagramId, projectId, epoch, page.id, id]);
    const prior = memory.get(key);
    // Reopening a partial batch in the same editor must not create a second
    // issue. Nothing about the work is persisted to shared browser storage.
    if (prior && prior.state !== 'ready') return prior;
    const text = shape.kind === 'image' ? shape.alt : 'text' in shape ? shape.text : undefined;
    const summary =
      text
        ?.trim()
        .replace(/\s+/g, ' ')
        .slice(0, 200)
        .replace(/[\uD800-\uDBFF]$/, '') || labels[shape.kind];
    const row = issueRow(id, summary, meta.issueTypes.at(0)?.id ?? null);
    memory.set(key, row);
    return row;
  });
}

function rowHtml(row: BatchRow, i: number, meta: ProjectMeta) {
  const f = row.fields;
  const label = (name: string) => `aria-label="Row ${i + 1} ${name}"`;
  const required = meta.customFields.filter((field) => field.required);
  return `<tr data-index="${i}">
      <th scope="row">${i + 1}</th>
      <td data-label="Summary"><input ${label('Summary')} class="form-control" type="text" name="summary" maxlength="200" required value="${esc(f.summary)}"></td>
      <td data-label="Assignee"><select ${label('Assignee')} class="form-control" name="assignee">
        <option value="">Unassigned</option>${optionsHtml(meta.members, f.assigneeId)}</select></td>
      <td data-label="Due Date"><input ${label('Due Date')} class="form-control" type="date" name="due" value="${esc(f.dueDate)}"></td>
      <td data-label="Parent Issue">${
        meta.project.subtasking_enabled
          ? `<input ${label('Parent Issue Key')} class="form-control" type="text" name="parent" maxlength="96" placeholder="${esc(meta.project.project_key)}-123" value="${esc(f.parentKey)}">`
          : 'Unavailable'
      }</td>
      <td data-label="Issue Type"><select ${label('Issue Type')} class="form-control" name="type">
        ${meta.issueTypes.length ? optionsHtml(meta.issueTypes, f.typeId) : '<option value="">Unset</option>'}</select></td>
      ${required.length ? `<td data-label="Required">${customFieldRowsHtml(required, f.custom)}</td>` : ''}
      <td data-label="Embed diagram"><label class="diagram-batch-check"><input ${label('Embed diagram')} type="checkbox" name="embed" ${f.embed ? 'checked' : ''}></label></td>
      <td data-label="Result" data-result></td>
    </tr>`;
}

function displayResult(tr: HTMLTableRowElement, row: BatchRow) {
  const cell = tr.querySelector<HTMLElement>('[data-result]')!;
  tr.dataset.state = row.state;
  if (row.state === 'created' && row.issueKey) {
    const a = document.createElement('a');
    a.textContent = row.issueKey;
    a.href = '/view/' + encodeURIComponent(row.issueKey);
    a.target = '_blank';
    a.rel = 'noopener';
    cell.replaceChildren(a);
  } else {
    cell.textContent = row.error || (row.state === 'sending' ? 'Creating' : 'Not created');
  }
}

function readRow(tr: HTMLTableRowElement, row: BatchRow) {
  const field = (name: string) => tr.querySelector<HTMLInputElement>('[name="' + name + '"]');
  row.fields.summary = field('summary')!.value;
  row.fields.assigneeId = Number(field('assignee')!.value) || null;
  row.fields.dueDate = field('due')!.value;
  row.fields.parentKey = field('parent')?.value ?? '';
  row.fields.typeId = Number(field('type')!.value) || null;
  row.fields.embed = field('embed')!.checked;
  for (const control of tr.querySelectorAll<Control>('[name^="cf_"]')) row.fields.custom[control.name.slice(3)] = control.value;
}

/** Only loaded from the project editor, after its write or room barrier has completed. */
export async function openBatchIssues(host: HTMLElement, review: Review) {
  const { diagramId, projectId, rev, epoch, page, ids, live } = review;
  if (!ids.length || !live() || host.querySelector('dialog.diagram-batch')) return;
  const { diagram, capabilities, revision } = await readDiagram(diagramId);
  if (!live()) return;
  if (
    !capabilities.can_edit ||
    diagram.id !== diagramId ||
    diagram.kind !== 'project' ||
    diagram.project_id !== projectId ||
    diagram.archived_at ||
    diagram.format !== 'scene' ||
    diagram.head !== rev ||
    diagram.epoch !== epoch ||
    revision?.rev !== rev
  )
    throw new Error('Please check the latest revision and edit permissions for this diagram');
  const meta: ProjectMeta = await api('/api/projects/' + projectId);
  if (!live()) return;
  if (meta.project.id !== projectId || meta.project.archived || !['admin', 'member'].includes(meta.project.my_role))
    throw new Error('Cannot create issues in this project');

  if (!review.current()) throw new Error('Selection or diagram content has changed. Please reselect the shapes');
  const rows = selectionRows(host, review, meta);
  const dialog = document.createElement('dialog');
  dialog.className = 'tasklog-dialog diagram-batch';
  dialog.setAttribute('aria-labelledby', 'diagram-batch-title');
  const active = () => live() && dialog.isConnected;
  const batch = issueBatch({ diagramId, projectId, projectKey: meta.project.project_key, pageId: page.id, rev }, rows, api, active);
  const required = meta.customFields.filter((field) => field.required);
  dialog.innerHTML = `<header class="modal-header"><h1 id="diagram-batch-title">Create issues from shapes</h1>
    <button type="button" class="btn" data-close>Close</button></header>
    <p class="diagram-batch-context">${rows.length} shapes from ${esc(meta.project.name)} - ${esc(page.name)} (Revision ${rev}). Creates and links one issue per shape.</p>
    <div class="diagram-batch-scroll"><table aria-label="Review issue details">
    <thead><tr><th scope="col">#</th><th scope="col">Summary</th><th scope="col">Assignee</th><th scope="col">Due Date</th>
    <th scope="col">Parent Issue Key</th><th scope="col">Issue Type</th>${required.length ? '<th scope="col">Required</th>' : ''}
    <th scope="col">Embed</th><th scope="col">Result</th></tr></thead><tbody></tbody></table></div>
    <footer class="modal-footer">
      <span role="status" aria-live="polite"></span>
      <div data-pagination><button type="button" class="btn" data-prev>Previous</button> <span data-page></span>
      <button type="button" class="btn" data-next>Next</button></div>
      <button type="button" class="btn btn-primary" data-submit></button>
    </footer>`;
  const body = dialog.querySelector('tbody')!;
  const message = dialog.querySelector<HTMLElement>('[role=status]')!;
  const close = dialog.querySelector<HTMLButtonElement>('[data-close]')!;
  const submit = dialog.querySelector<HTMLButtonElement>('[data-submit]')!;
  const prev = dialog.querySelector<HTMLButtonElement>('[data-prev]')!;
  const next = dialog.querySelector<HTMLButtonElement>('[data-next]')!;
  const visible = new Map<BatchRow, HTMLTableRowElement>();
  let start = 0;
  let busy = false;
  let stopped = '';
  let created = rows.filter((r) => r.state === 'created').length;
  dialog.querySelector<HTMLElement>('[data-pagination]')!.hidden = rows.length <= pageSize;

  function showPage() {
    const slice = rows.slice(start, start + pageSize);
    visible.clear();
    body.innerHTML = slice.map((row, i) => rowHtml(row, start + i, meta)).join('');
    for (const tr of body.rows) {
      const i = Number(tr.dataset.index);
      const row = rows[i];
      visible.set(row, tr);
      for (const control of tr.querySelectorAll<Control>('[name]')) {
        control.disabled = busy || !!stopped || fixedRow(row);
        if (control.name.startsWith('cf_')) {
          const name = required.find((field) => String(field.id) === control.name.slice(3))?.name;
          control.setAttribute('aria-label', 'Row ' + (i + 1) + ' ' + name);
        }
      }
      displayResult(tr, row);
    }
    prev.disabled = busy || start === 0;
    next.disabled = busy || start + pageSize >= rows.length;
    close.disabled = busy;
    dialog.querySelector<HTMLElement>('[data-page]')!.textContent = `${start + 1}-${start + slice.length} / ${rows.length}`;
    const count = rows.length - created;
    const retry = rows.some((r) => r.state === 'failed') && !rows.some((r) => r.state === 'ready');
    submit.disabled = busy || !!stopped || count === 0;
    submit.textContent = busy ? 'Creating...' : count === 0 ? 'Done' : retry ? `Retry ${count} failed` : `Create ${count}`;
    message.textContent = stopped || `Created ${created} / ${rows.length}`;
  }
  function collect() {
    for (const [row, tr] of visible) {
      if (fixedRow(row)) continue;
      for (const control of tr.querySelectorAll<Control>('[name]')) {
        if (!control.reportValidity()) return false;
      }
      readRow(tr, row);
    }
    return true;
  }
  function turn(delta: number) {
    if (busy || !collect()) return;
    start += delta;
    showPage();
    dialog.querySelector<HTMLElement>('.diagram-batch-scroll')!.scrollTop = 0;
  }
  prev.onclick = () => turn(-pageSize);
  next.onclick = () => turn(pageSize);
  close.onclick = () => dialog.close();
  dialog.oncancel = (e) => {
    if (busy) e.preventDefault();
  };
  dialog.onclose = () => dialog.remove();
  submit.onclick = async () => {
    if (busy || !active() || stopped || !collect()) return;
    if (!review.current()) {
      stopped = 'The diagram has changed. Close and reselect the shapes';
      showPage();
      close.focus();
      return;
    }
    const missing = rows.findIndex(
      (r) => !fixedRow(r) && (!r.fields.summary.trim() || required.some((f) => !r.fields.custom[f.id]?.trim()))
    );
    if (missing !== -1) {
      start = Math.floor(missing / pageSize) * pageSize;
      showPage();
      message.textContent = 'Enter Summary and required fields for row ' + (missing + 1);
      visible.get(rows[missing])?.querySelector<Control>('[name]')?.focus();
      return;
    }
    busy = true;
    showPage();
    try {
      stopped =
        (await batch.submit((row) => {
          if (row.state === 'created') created++;
          const tr = visible.get(row);
          if (tr) displayResult(tr, row);
          message.textContent = `Created ${created} / ${rows.length}`;
        })) ?? '';
    } finally {
      busy = false;
      if (active()) {
        const failed = rows.findIndex((r) => r.state === 'failed');
        if (failed !== -1) start = Math.floor(failed / pageSize) * pageSize;
        showPage();
        if (failed !== -1) visible.get(rows[failed])?.scrollIntoView({ block: 'nearest' });
        if (created === rows.length || stopped) close.focus();
      } else dialog.remove();
    }
  };
  showPage();
  host.append(dialog);
  dialog.showModal();
}
