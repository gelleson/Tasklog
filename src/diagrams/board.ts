import { api, esc, formatDateTime, state, toast } from '../api.ts';
import { icon } from '../icons.ts';
import { diagramsPath, type DiagramInfo } from './client.ts';
import { openDiagramPanel } from './dialog.ts';
import { diagramTemplates } from '../../spec/diagrams/templates.ts';
import { templateCard } from './template-library.ts';
import './board.css';

const formats = { scene: 'Standard', drawio: 'draw.io', mermaid: 'Mermaid' };

export function diagramScope(diagram: DiagramInfo): string {
  if (diagram.kind === 'personal') return 'Only me';
  if (diagram.kind === 'team') return 'Team';
  const project = state.projects.find((project) => project.id === diagram.project_id);
  return project ? String(project.name) : 'Project';
}

export function diagramBoard(project?: { id: number; name: string }): string {
  const choices = state.projects.filter((item) => item.my_role !== 'guest' && !item.archived);
  const canCreate = !state.user?.link && state.user?.role !== 'guest' && (!project || choices.some((item) => item.id === project.id));
  const destination = project
    ? `<span class="diagram-destination">${icon('users')}Save to ${esc(project.name)}</span>`
    : `<label class="diagram-destination">Save new diagrams to<select class="form-control" name="destination">
        <option value="">Personal (only me)</option>
        ${choices.map((item) => `<option value="${esc(item.id)}">Share with ${esc(item.name)}</option>`).join('')}
      </select></label>`;
  return `<section class="diagrams-page diagram-board">
    <aside class="diagram-sidebar">
      <h1>${icon('diagram', 22)}Diagrams</h1>
      <section class="diagram-create" aria-label="Create new diagram" ${canCreate ? '' : 'hidden'}>
        ${destination}
        <button type="button" class="btn btn-primary" name="new">${icon('plus')}New diagram</button>
        <button type="button" class="btn" data-ai-diagram>${document.body.dataset.ai === 'on' ? icon('sparkle') + 'Generate with AI' : icon('diagram') + 'Create from text'}</button>
        <button type="button" class="btn" data-new-room hidden>${icon('users')}Collaborative editing</button>
        <button type="button" class="btn" data-import title="Supports JSON, draw.io, and Mermaid">${icon('upload')}Open file</button>
        <a class="diagram-connect" href="/connect" data-nav="/connect">${icon('link', 15)}Connect external AI (MCP)</a>
        <input type="file" id="diagram-open-file" hidden accept=".json,.drawio,.xml,.mmd,.mermaid">
      </section>
      <nav aria-label="Filter diagrams">
        <button type="button" data-scope="all" aria-pressed="true">${icon('grid')}All diagrams</button>
        <button type="button" data-scope="mine" aria-pressed="false">${icon('user')}My diagrams</button>
        <button type="button" data-scope="archived" aria-pressed="false">${icon('trash')}Trash</button>
      </nav>
      ${
        project || !state.projects.length
          ? ''
          : `<div class="diagram-projects"><h2>Projects</h2>${state.projects
              .map((item) => {
                const href = '/projects/' + encodeURIComponent(item.project_key) + '/diagrams';
                return `<a href="${esc(href)}" data-nav="${esc(href)}">${icon('folder')}${esc(item.name)}</a>`;
              })
              .join('')}</div>`
      }
    </aside>
    <div class="diagram-board-main">
      <section class="diagram-featured" ${canCreate ? '' : 'hidden'}>
        <header><h2>Create from template</h2><button type="button" data-templates>View all<span> (${diagramTemplates.length})</span>${icon('chevronRight', 14)}</button></header>
        <div class="diagram-templates">${diagramTemplates.slice(0, 5).map(templateCard).join('')}</div>
      </section>
      <section aria-label="Saved diagrams">
        <header class="diagram-library"><h2 data-scope-title>All diagrams</h2>
          ${project ? '' : '<details class="diagram-menu" data-diagram-updates><summary class="btn">' + icon('bell') + 'Subscribed updates</summary><div class="diagram-menu-panel" data-update-list aria-live="polite"></div></details>'}
        </header>
        <p data-trash-hint hidden>Contains deleted diagrams and previously archived diagrams. Restore them to reopen in their original location.</p>
        <form class="diagram-filters">
          <label class="diagram-search">${icon('search')}<input class="form-control" aria-label="Search by diagram name" name="q" type="search" placeholder="Search by diagram name" maxlength="120"></label>
          <button class="btn" type="submit">Search</button>
          <select class="form-control" aria-label="Diagram format" name="format"><option value="">All formats</option>${Object.entries(formats)
            .map(([key, label]) => `<option value="${key}">${label}</option>`)
            .join('')}</select>
          <div role="group" aria-label="View mode" class="diagram-layout">
            <button type="button" data-layout="grid" title="Grid view" aria-label="Grid view" aria-pressed="true">${icon('grid', 17)}</button>
            <button type="button" data-layout="rows" title="List view" aria-label="List view" aria-pressed="false">${icon('menu', 17)}</button>
          </div>
        </form>
        <div class="diagram-list" data-layout="grid" aria-live="polite"><p>Loading...</p></div>
      </section>
    </div>
  </section>`;
}

export function diagramRow(item: DiagramInfo, href: string): HTMLElement {
  const row = document.createElement('article');
  row.className = 'diagram-list-row';
  if (item.head && !item.archived_at) row.dataset.tasklogDiagramSrc = href + '?view=embed&rev=' + item.head;
  const canEdit = item.can_edit && !item.archived_at && item.format === 'scene';
  const archiveAction = item.archived_at ? 'Restore' : 'Delete';
  row.innerHTML = `<a class="diagram-open" href="${esc(href)}" data-nav="${esc(href)}" aria-label="${esc(item.title)}">
    ${icon('diagram', 28)}
    <span class="diagram-row-info"><strong>${esc(item.title)}</strong>
      <span>${icon(item.kind === 'personal' ? 'lock' : 'users', 13)} ${esc(diagramScope(item))} · ${formats[item.format]} · ${item.head ? 'Rev ' + item.head : 'Unsaved'}</span>
    </span></a>
    <span class="diagram-row-update">${item.write_mode === 'room' ? '<span>' + icon('users', 14) + 'Collaborative editing</span>' : ''}
      <time datetime="${esc(item.updated_at)}">Updated ${esc(formatDateTime(item.updated_at).slice(0, 16))}</time></span>
    <div class="diagram-row-actions" ${canEdit || item.can_manage ? '' : 'hidden'}>
    ${canEdit ? `<a class="btn" href="${esc(href)}/edit" data-nav="${esc(href)}/edit" aria-label="Edit ${esc(item.title)}">${icon('edit', 14)}Edit</a>` : ''}
    ${item.can_manage ? `<button type="button" class="btn" data-archive aria-label="${archiveAction} ${esc(item.title)}">${icon(item.archived_at ? 'undo' : 'trash', 14)}${archiveAction}</button>` : ''}
    </div>`;
  return row;
}

export function dismissDiagramMenus(host: HTMLElement, signal: AbortSignal): void {
  for (const menu of host.querySelectorAll<HTMLDetailsElement>('.diagram-menu')) {
    const summary = menu.querySelector('summary')!;
    menu.addEventListener(
      'keydown',
      (event) => {
        if (event.key !== 'Escape' || !menu.open) return;
        menu.open = false;
        summary.focus();
      },
      { signal }
    );
    menu.addEventListener(
      'click',
      (event) => {
        if (!menu.hasAttribute('data-diagram-updates') && event.target instanceof Element && event.target.closest('button, a'))
          menu.open = false;
      },
      { signal }
    );
    const outside = (event: Event) => {
      if (menu.open && !menu.contains(event.target as Node)) menu.open = false;
    };
    document.addEventListener('pointerdown', outside, { signal });
    document.addEventListener('focusin', outside, { signal });
  }
}

export function confirmDiagramRemoval(item: DiagramInfo, signal: AbortSignal, onChanged: () => void) {
  const removing = !item.archived_at;
  const shared = item.kind === 'project' || item.kind === 'team';
  const verb = removing ? 'delete' : 'restore';
  const progress = removing ? 'Deleting...' : 'Restoring...';
  const note = removing
    ? (shared ? 'Collaborators will no longer be able to open this diagram. ' : '') + 'You can restore it later from Trash.'
    : shared
      ? 'It will be visible again in its original shared location.'
      : 'It will be moved back to its original location.';
  openDiagramPanel(removing ? 'Delete this diagram?' : 'Restore this diagram?', signal, (panel, close, dialog) => {
    panel.innerHTML = `<div class="diagram-removal"><strong>${esc(item.title)}</strong>
      <p>${note}</p><p role="alert" hidden></p>
      <div class="diagrams-bar"><button type="button" class="btn" data-cancel>Cancel</button>
      <button type="button" class="btn ${removing ? 'btn-danger' : 'btn-primary'}" data-confirm>${icon(removing ? 'trash' : 'undo')}${removing ? 'Move to Trash' : 'Restore'}</button></div></div>`;
    const cancel = panel.querySelector<HTMLButtonElement>('[data-cancel]')!;
    const confirm = panel.querySelector<HTMLButtonElement>('[data-confirm]')!;
    const error = panel.querySelector<HTMLElement>('[role=alert]')!;
    cancel.onclick = close;
    cancel.focus();
    const request = crypto.randomUUID();
    const leftPage = () => signal.aborted;
    confirm.onclick = async () => {
      if (confirm.disabled || leftPage()) return;
      error.hidden = true;
      cancel.disabled = confirm.disabled = true;
      confirm.textContent = progress;
      try {
        await api(diagramsPath(item.id), {
          method: 'PATCH',
          headers: { 'Idempotency-Key': request },
          body: { archived: removing, expected_updated_at: item.updated_at, base_rev: item.head, epoch: item.epoch },
        });
        if (signal.aborted) return;
        if (dialog.isConnected && dialog.open) close();
        toast(removing ? 'Diagram moved to Trash' : 'Diagram restored');
        onChanged();
      } catch (err) {
        if (signal.aborted) return;
        const conflict = err instanceof Error && 'status' in err && err.status === 409;
        const message = conflict
          ? 'The diagram was updated. Reload and try again.'
          : err instanceof Error
            ? err.message
            : 'Failed to ' + verb + ' diagram.';
        if (!dialog.isConnected || !dialog.open) {
          toast(message, 'error');
          return;
        }
        error.textContent = message;
        error.hidden = false;
        cancel.disabled = false;
        confirm.disabled = conflict;
        confirm.textContent = removing ? 'Move to Trash' : 'Restore';
      }
    };
  });
}
