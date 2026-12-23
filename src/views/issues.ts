import '../css/issue-layout.css';
import {
  api,
  asText,
  state,
  isShareLink,
  esc,
  safeColor,
  toast,
  openModal,
  copyText,
  ICONS,
  priorityIconHtml,
  formatDateShort,
  formatDateWithTime,
  formatDateTime,
  isOverdue,
  flameIconHtml,
  optionsHtml,
  toggleAnchoredMenu,
  categoryNamesHtml,
} from '../api.ts';
import type { ApiData, ApiError } from '../api.ts';
import { makeSearchable } from '../searchable-select.ts';
import { isImeComposing } from '../ime.ts';
import {
  bindBallPassButton,
  renderAvatarStackHtml,
  renderBallMiniHtml,
  renderBallPillHtml,
  renderPersonChipsHtml,
  renderReviewerMiniHtml,
  resolveIssueAssignees,
  resolveIssueReviewers,
} from './assignee-ui.ts';
import { checklistBadgeHtml, checklistItemRowsHtml, expandSubjectLabel, hasChecklistItems, withListedItems } from './checklist-rows.ts';
import type { ChecklistRowCol } from './checklist-rows.ts';
import { mountCommentInbox } from './comment-inbox.ts';

interface IssueFilter {
  statusId: string;
  issueTypeId: string;
  categoryId: string;
  milestoneId: string;
  assigneeId: string;
  reviewerId: string;
  ballHolderId: string;
  priorityId: string;
  creatorId: string;
  dueDateFrom: string;
  dueDateTo: string;
  parentChild: string;
  keyword: string;
  sort: string;
  order: string;
  page: number;
}

export async function renderIssuesList(container: HTMLElement, projectKey: string) {
  const meta = state.projectMeta;
  const actions = container.parentElement?.querySelector<HTMLElement>('#subheader-right');
  if (actions && !isShareLink()) {
    if (window.innerWidth <= 820) document.getElementById('project-sidebar')?.classList.add('collapsed');
    mountCommentInbox(actions, projectKey);
  }
  const assignees = meta.filterPeople?.assignee ?? meta.members;
  const sp = new URLSearchParams(location.search);

  const filter: IssueFilter = {
    statusId: sp.get('statusId') ?? 'not_closed',
    issueTypeId: sp.get('issueTypeId') || '',
    categoryId: sp.get('categoryId') || '',
    milestoneId: sp.get('milestoneId') || '',
    assigneeId: sp.get('assigneeId') || '',
    reviewerId: sp.get('reviewerId') || '',
    ballHolderId: sp.get('ballHolderId') || '',
    priorityId: sp.get('priorityId') || '',
    creatorId: sp.get('creatorId') || '',
    dueDateFrom: sp.get('dueDateFrom') || '',
    dueDateTo: sp.get('dueDateTo') || '',
    parentChild: sp.get('parentChild') || '',
    keyword: sp.get('keyword') || '',
    sort: sp.get('sort') || 'updated',
    order: sp.get('order') || 'desc',
    page: Math.max(1, Number(sp.get('page')) || 1),
  };

  const pageSize = 20;
  let searchOpen = true;
  let searchMode: string = 'simple';
  let bulkMode = false;
  let selectedIds = new Set<number>();
  let expandedParents = new Map<number, { children: ApiData[]; checklists: ApiData[] }>();
  let activeIssueKey: string | null = null;
  let loadSeq = 0;
  const visibleCols: Record<string, boolean> = {
    category: true,
    priority: true,
    milestone: true,
    created: true,
    start_date: false,
    due_date: true,
    updated: false,
  };

  function buildQuery(includePaging = true) {
    const q = new URLSearchParams();
    Object.entries(filter).forEach(([k, v]) => {
      if (k === 'page') return;
      // An empty status means every status, unlike a missing one, which means the default "not closed".
      if (v !== '' || k === 'statusId') q.set(k, String(v));
    });
    if (includePaging) {
      q.set('limit', String(pageSize));
      q.set('offset', String((filter.page - 1) * pageSize));
    }
    return q.toString();
  }

  async function loadSlideover(issueKey: string | null) {
    activeIssueKey = issueKey;
    const panel = container.querySelector<HTMLElement>('#issue-slideover-host');
    if (!panel) return;
    if (!issueKey) {
      panel.innerHTML = '';
      return;
    }
    panel.innerHTML = `<div class="issue-slideover"><div class="empty-state">Loading...</div></div>`;
    try {
      const [data, { renderMarkdown }] = await Promise.all([api(`/api/issues/${encodeURIComponent(issueKey)}`), import('../markdown.ts')]);
      const i = data.issue;
      panel.innerHTML = `
        <div class="issue-slideover">
          <div class="flex justify-between items-center mb-2">
            <div class="flex items-center gap-2">
              <span class="pill pill-type" style="--pill:${safeColor(i.issue_type_color, '#1C7ED6')}">${esc(i.issue_type_name || 'Task')}</span>
              <a href="/view/${esc(i.issue_key)}" data-nav="/view/${esc(i.issue_key)}" style="font-weight:700;">${esc(i.issue_key)}</a>
            </div>
            <div class="flex gap-1">
              <a href="/view/${esc(i.issue_key)}" data-nav="/view/${esc(i.issue_key)}" class="btn btn-xs">Open detail</a>
              <button type="button" class="icon-btn" id="close-slideover" title="Close">${ICONS.close}</button>
            </div>
          </div>
          <h3 style="margin:6px 0 10px;font-size:15px;line-height:1.4;">${esc(i.summary)}</h3>
          <div class="flex items-center gap-2 mb-2" style="flex-wrap:wrap;">
            <select class="form-control" id="slide-status-sel" ${isShareLink() ? 'disabled' : ''} style="width:auto;height:28px;padding:2px 28px 2px 8px;font-size:12px;">
              ${optionsHtml(meta.statuses, i.status_id)}
            </select>
            ${i.due_date ? `<span class="text-xs ${isOverdue(i.due_date, i.is_closed) ? 'due-overdue' : 'text-muted'}">Due: ${esc(formatDateWithTime(i.due_date, i.due_time))}${isOverdue(i.due_date, i.is_closed) ? flameIconHtml() : ''}</span>` : ''}
          </div>
          <div class="mb-3" style="display:flex;flex-direction:column;gap:6px;">
            <div class="flex items-center gap-2" style="flex-wrap:wrap;">
              <span class="text-xs text-muted">Assignee:</span>
              ${renderPersonChipsHtml(resolveIssueAssignees(i), { variant: 'assignee', showPrimaryTag: true })}
            </div>
            ${
              resolveIssueReviewers(i).length > 0
                ? `<div class="flex items-center gap-2" style="flex-wrap:wrap;">
                    <span class="text-xs text-muted">Reviewer:</span>
                    ${renderPersonChipsHtml(resolveIssueReviewers(i), { variant: 'reviewer' })}
                  </div>`
                : ''
            }
            <div class="flex items-center justify-between gap-2" style="flex-wrap:wrap;position:relative;">
              <div class="flex items-center gap-2">
                <span class="text-xs text-muted">Ball:</span>
                ${renderBallPillHtml(i)}
              </div>
              <div class="ball-pass-wrap">
                <button type="button" class="ball-pass-btn" id="slide-pass-ball-btn" data-needs="member" style="height:24px;font-size:11px;">${ICONS.arrowRight} Pass Ball</button>
              </div>
            </div>
          </div>
          <div class="md-body" style="padding:10px 12px;background:#fafafa;border:1px solid #ececec;border-radius:4px;margin-bottom:14px;max-height:240px;overflow-y:auto;">
            ${renderMarkdown(i.description || '(No description)', { diagrams: true })}
          </div>
          <div style="font-weight:700;font-size:12px;margin-bottom:8px;">Comments (${data.comments.length})</div>
          <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:12px;">
            ${
              data.comments.length
                ? data.comments
                    .slice(-5)
                    .map(
                      (c: ApiData) => `
                  <div style="padding:8px 10px;border:1px solid #ececec;border-radius:4px;background:#fff;">
                    <div class="flex justify-between text-xs text-muted mb-1">
                      <strong>${esc(c.user_name || 'System')}</strong>
                      <span>${esc(formatDateTime(c.created_at))}</span>
                    </div>
                    ${
                      c.change_log?.length
                        ? `<div class="text-xs text-muted">${c.change_log.map((ch: ApiData) => `○ ${esc(ch.label)}: ${esc(ch.old)} → <strong>${esc(ch.new)}</strong>`).join('<br/>')}</div>`
                        : ''
                    }
                    ${c.content ? `<div class="md-body text-sm">${renderMarkdown(c.content, { diagrams: true })}</div>` : ''}
                  </div>
                `
                    )
                    .join('')
                : '<div class="text-xs text-muted">No comments yet</div>'
            }
          </div>
          <form id="slide-comment-form" data-needs="member">
            <textarea class="form-control" name="content" style="min-height:64px;" placeholder="Write a comment..."></textarea>
            <div class="flex justify-between items-center mt-2">
              <span class="text-xs text-muted">Markdown supported</span>
              <button type="submit" class="btn btn-primary btn-xs">Post Comment</button>
            </div>
          </form>
        </div>
      `;
      panel.querySelector<HTMLElement>('#close-slideover')!.onclick = () => loadSlideover(null);
      bindBallPassButton(panel.querySelector<HTMLElement>('#slide-pass-ball-btn')!, i, meta.members || [], () => {
        void load();
      });
      panel.querySelector<HTMLSelectElement>('#slide-status-sel')!.onchange = async (e: Event) => {
        await api(`/api/issues/${encodeURIComponent(i.issue_key)}`, {
          method: 'PATCH',
          body: { status_id: Number((e.target as HTMLSelectElement).value) },
        });
        toast('Status updated');
        await load();
      };
      panel.querySelector<HTMLFormElement>('#slide-comment-form')!.onsubmit = async (e: SubmitEvent) => {
        e.preventDefault();
        const content = (e.target as HTMLFormElement).content.value.trim();
        if (!content) return;
        await api(`/api/issues/${encodeURIComponent(i.issue_key)}/comments`, {
          method: 'POST',
          body: { content },
        });
        toast('Comment posted');
        await loadSlideover(i.issue_key);
      };
    } catch (err) {
      panel.innerHTML = `<div class="issue-slideover"><div class="empty-state">${esc((err as Error).message)}</div></div>`;
    }
  }

  function openBulkModal() {
    openModal(
      `Bulk Actions (${selectedIds.size} selected)`,
      `
        <form id="bulk-form">
          <div class="form-group">
            <label class="form-label">Status</label>
            <select class="form-control" name="status_id">
              <option value="__keep__">No change</option>
              ${optionsHtml(meta.statuses)}
            </select>
          </div>
          <div class="form-group">
            <label class="form-label">Assignee</label>
            <select class="form-control" name="assignee_id">
              <option value="__keep__">No change</option>
              <option value="">Unset</option>
              ${optionsHtml(meta.members)}
            </select>
          </div>
          <div class="form-group">
            <label class="form-label">Milestone</label>
            <select class="form-control" name="milestone_id">
              <option value="__keep__">No change</option>
              <option value="">Unset</option>
              ${optionsHtml(meta.milestones)}
            </select>
          </div>
          <div class="form-group">
            <label class="form-label">Priority</label>
            <select class="form-control" name="priority_id">
              <option value="__keep__">No change</option>
              ${optionsHtml(state.priorities)}
            </select>
          </div>
          <div class="modal-footer" style="padding:12px 0 0;border:none;justify-content:space-between;">
            <button type="button" class="btn btn-danger btn-sm" id="bulk-delete-btn">Delete Selected</button>
            <div class="flex gap-2">
              <button type="button" class="btn" id="bulk-cancel">Cancel</button>
              <button type="submit" class="btn btn-primary">Bulk Update</button>
            </div>
          </div>
        </form>
      `,
      (box, close) => {
        box.querySelector<HTMLElement>('#bulk-cancel')!.onclick = close;
        box.querySelector<HTMLElement>('#bulk-delete-btn')!.onclick = async () => {
          if (!confirm(`Permanently delete ${selectedIds.size} selected issues?`)) return;
          const res = await api(`/api/projects/${encodeURIComponent(projectKey)}/issues/bulk`, {
            method: 'POST',
            body: { action: 'delete', issueIds: [...selectedIds] },
          });
          toast(`Deleted ${res.deleted} issues`);
          selectedIds.clear();
          close();
          await load();
        };
        box.querySelector<HTMLFormElement>('#bulk-form')!.onsubmit = async (e: SubmitEvent) => {
          e.preventDefault();
          const payload: Record<string, unknown> = Object.fromEntries(new FormData(e.target as HTMLFormElement).entries());
          payload.issueIds = [...selectedIds];
          let res: ApiData;
          try {
            res = await api(`/api/projects/${encodeURIComponent(projectKey)}/issues/bulk`, { method: 'POST', body: payload });
          } catch (err) {
            toast((err as Error).message, 'error');
            return;
          }
          toast(res.updated > 0 ? `Updated ${res.updated} issues` : 'No issues were modified');
          selectedIds.clear();
          close();
          await load();
        };
      }
    );
  }

  function openBatchCreateModal() {
    openModal(
      'Batch Create Issues',
      `
        <form id="batch-create-form">
          <p class="text-sm text-muted" style="margin-top:0;">Enter one issue summary per line (up to 100).</p>
          <div class="flex gap-2 mb-3">
            <select class="form-control" name="issue_type_id" style="width:150px;">
              ${optionsHtml(meta.issueTypes)}
            </select>
            <select class="form-control" name="assignee_id" style="flex:1;">
              <option value="">Assignee: Unset</option>
              ${optionsHtml(meta.members)}
            </select>
            <select class="form-control" name="milestone_id" style="flex:1;">
              <option value="">Milestone: None</option>
              ${optionsHtml(meta.milestones)}
            </select>
          </div>
          <textarea class="form-control" name="lines" required autofocus style="min-height:170px;" placeholder="Example:\nFix login screen responsive layout\nUnify API error handling\nAdd E2E tests"></textarea>
          <div class="modal-footer" style="padding:12px 0 0;border:none;">
            <button type="button" class="btn" id="batch-cancel">Cancel</button>
            <button type="submit" class="btn btn-primary">Create All</button>
          </div>
        </form>
      `,
      (box, close) => {
        box.querySelector<HTMLElement>('#batch-cancel')!.onclick = close;
        box.querySelector<HTMLFormElement>('#batch-create-form')!.onsubmit = async (e: SubmitEvent) => {
          e.preventDefault();
          const fd = new FormData(e.target as HTMLFormElement);
          const lines = asText(fd.get('lines'))
            .split('\n')
            .map((s: string) => s.trim())
            .filter(Boolean);
          const issues = lines.map((summary: string) => ({
            summary,
            issue_type_id: fd.get('issue_type_id') || null,
            assignee_id: fd.get('assignee_id') || null,
            milestone_id: fd.get('milestone_id') || null,
          }));
          const res = await api(`/api/projects/${encodeURIComponent(projectKey)}/issues/batch`, {
            method: 'POST',
            body: { issues },
          });
          toast(`Created ${res.created} issues`);
          close();
          await load();
        };
      }
    );
  }

  function sortAttr(colKey: string) {
    if (filter.sort !== colKey) return '';
    return `aria-sort="${filter.order === 'asc' ? 'ascending' : 'descending'}"`;
  }

  async function load(refreshExpanded = true) {
    const seq = ++loadSeq;
    const qs = buildQuery(true);
    const qsAll = buildQuery(false);
    const data = await api(`/api/projects/${encodeURIComponent(projectKey)}/issues?${qs}`);
    if (seq !== loadSeq) return;
    const visibleById = new Map<number, ApiData>(data.issues.map((i: ApiData) => [i.id, i]));
    for (const id of expandedParents.keys()) {
      const item = visibleById.get(id);
      if (!item || (Number(item.child_count || 0) === 0 && !hasChecklistItems(item))) expandedParents.delete(id);
    }
    if (refreshExpanded && expandedParents.size > 0) {
      await Promise.all(
        [...expandedParents.keys()].map(async (id) => {
          const item = visibleById.get(id)!;
          try {
            const detail = await api(`/api/issues/${encodeURIComponent(item.issue_key)}`);
            if (seq === loadSeq && expandedParents.has(id)) {
              expandedParents.set(id, { children: detail.children || [], checklists: detail.checklists || [] });
            }
          } catch (err) {
            if (seq === loadSeq) expandedParents.delete(id);
            if ((err as ApiError).status !== 404) toast((err as Error).message, 'error');
          }
        })
      );
      if (seq !== loadSeq) return;
    }
    const total = Number(data.total || 0);
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const startNum = total === 0 ? 0 : (filter.page - 1) * pageSize + 1;
    const endNum = Math.min(total, filter.page * pageSize);

    // At most 9 page numbers, centred on the current page, with ... where more pages lie beyond them.
    const firstPage = Math.max(1, Math.min(filter.page - 4, totalPages - 8));
    const lastPage = Math.min(totalPages, firstPage + 8);
    const pageButtons: string[] = [];
    if (filter.page > 1) {
      pageButtons.push(`<button type="button" class="page-dot-btn" data-page="${filter.page - 1}">‹ Prev</button>`);
    }
    if (firstPage > 1) pageButtons.push('<span class="page-ellipsis">...</span>');
    for (let p = firstPage; p <= lastPage; p++) {
      pageButtons.push(`<button type="button" class="page-dot-btn ${p === filter.page ? 'active' : ''}" data-page="${p}">${p}</button>`);
    }
    if (lastPage < totalPages) pageButtons.push('<span class="page-ellipsis">...</span>');
    if (filter.page < totalPages) {
      pageButtons.push(`<button type="button" class="page-dot-btn" data-page="${Number(filter.page) + 1}">Next ›</button>`);
    }

    // The same bar shows above and below the table.
    const toolbarHtml = (placement: 'top' | 'bottom') => `
      <div class="issues-toolbar-row issues-toolbar-${placement}">
        <div class="flex items-center gap-3" style="flex-wrap:wrap;">
          <span class="text-sm">Showing ${startNum} - ${endNum} of <strong>${total}</strong></span>
          <div class="pagination-bar">${pageButtons.join('')}</div>
          ${
            bulkMode && selectedIds.size > 0
              ? `<button type="button" class="btn btn-primary btn-xs" data-issues-action="bulk-edit" data-needs="member">${ICONS.edit} Edit selected (${selectedIds.size})</button>`
              : ''
          }
        </div>
        <div class="flex items-center gap-2" style="position:relative;">
          <button type="button" class="btn-pill ${bulkMode ? 'active' : ''}" data-issues-action="toggle-bulk" data-needs="member">${ICONS.bulk} Bulk Edit</button>
          <button type="button" class="btn-pill" data-issues-action="batch-create" data-needs="member">${ICONS.upload} Batch Create</button>
          <button type="button" class="btn-pill" data-issues-action="columns">${ICONS.sliders} Columns</button>
          <button type="button" class="btn-circle" data-issues-action="more" data-needs="member" title="Export and more">${ICONS.dots}</button>
        </div>
      </div>
    `;

    const renderIssueRow = (i: ApiData, isChildRow = false) => {
      const overdue = isOverdue(i.due_date, i.is_closed);
      const isExpanded = expandedParents.has(i.id);
      const hasChildren = Number(i.child_count || 0) > 0;
      const hasItems = hasChecklistItems(i);
      const doneChildren = Number(i.child_closed_count || 0);
      return `
        <tr class="${selectedIds.has(i.id) ? 'row-selected' : ''} ${isChildRow ? 'child-expanded-row' : ''}" data-row-key="${esc(i.issue_key)}">
          ${
            bulkMode
              ? `<td style="width:30px;text-align:center;" data-stop-row-click>
                  <input type="checkbox" class="issue-chk" data-chk-id="${i.id}" ${selectedIds.has(i.id) ? 'checked' : ''} />
                 </td>`
              : ''
          }
          <td style="width:24px;padding-right:0;text-align:center;" data-stop-row-click>
            ${
              (hasChildren || hasItems) && !isChildRow
                ? `<button type="button" class="icon-btn" style="width:22px;height:22px;font-size:12px;" data-expand-parent="${i.id}" data-parent-key="${esc(i.issue_key)}" title="Expand ${expandSubjectLabel(hasChildren, hasItems)}">${isExpanded ? '⌄' : '›'}</button>`
                : isChildRow
                  ? '<span class="text-muted">↳</span>'
                  : ''
            }
          </td>
          <td style="width:88px;"><span class="pill pill-type" style="--pill:${safeColor(i.issue_type_color, '#1C7ED6')}">${esc(i.issue_type_name || 'Task')}</span></td>
          <td style="width:128px;white-space:nowrap;">
            <a href="/view/${esc(i.issue_key)}" data-nav="/view/${esc(i.issue_key)}" style="font-weight:600;">${esc(i.issue_key)}</a>
          </td>
          <td style="min-width:240px;">
            <div>
              <a href="/view/${esc(i.issue_key)}" data-nav="/view/${esc(i.issue_key)}" style="color:#222;">${esc(i.summary)}</a>
            </div>
            ${
              hasChildren || hasItems || i.ball_holder_id || (i.reviewers && i.reviewers.length > 0)
                ? `<div class="issue-people-meta-inline">
                    ${hasChildren ? `<span class="subtask-badge" style="margin:0;" title="Subtask">${ICONS.subtask} ${doneChildren}/${i.child_count}</span>` : ''}
                    ${hasItems ? checklistBadgeHtml(i, 'margin:0;') : ''}
                    ${renderBallMiniHtml(i)}
                    ${renderReviewerMiniHtml(i)}
                  </div>`
                : ''
            }
          </td>
          <td style="width:150px;white-space:nowrap;">
            ${renderAvatarStackHtml(i, { maxVisible: 3, showName: true })}
          </td>
          <td style="width:104px;text-align:center;">
            <span class="pill pill-status" style="--pill:${safeColor(i.status_color, '#E5484D')}">${esc(i.status_name || 'Open')}</span>
          </td>
          ${visibleCols.category ? `<td class="text-sm text-muted"${(i.categories?.length ?? 0) > 1 ? '' : ' style="white-space:nowrap;"'}>${categoryNamesHtml(i)}</td>` : ''}
          ${visibleCols.priority ? `<td style="width:58px;text-align:center;">${priorityIconHtml(i.priority_id)}</td>` : ''}
          ${visibleCols.milestone ? `<td class="text-sm text-muted" style="white-space:nowrap;">${esc(i.milestone_name || '')}</td>` : ''}
          ${visibleCols.created ? `<td class="text-xs text-muted" style="white-space:nowrap;">${esc(formatDateShort(i.created_at))}</td>` : ''}
          ${visibleCols.start_date ? `<td class="text-xs text-muted" style="white-space:nowrap;">${esc(formatDateWithTime(i.start_date, i.start_time))}</td>` : ''}
          ${
            visibleCols.due_date
              ? `<td class="text-xs ${overdue ? 'due-overdue' : 'text-muted'}" style="white-space:nowrap;">
                  ${i.due_date ? `${esc(formatDateWithTime(i.due_date, i.due_time))}${overdue ? flameIconHtml() : ''}` : ''}
                 </td>`
              : ''
          }
          ${visibleCols.updated ? `<td class="text-xs text-muted" style="white-space:nowrap;">${esc(formatDateShort(i.updated_at))}</td>` : ''}
        </tr>
      `;
    };

    const itemCols: ChecklistRowCol[] = [
      { attrs: 'style="width:88px;"' },
      { attrs: 'style="width:128px;"' },
      { kind: 'summary', attrs: 'style="min-width:240px;"' },
      { kind: 'assignee', attrs: 'style="width:150px;white-space:nowrap;"' },
      { attrs: 'style="width:104px;"' },
      ...(visibleCols.category ? [{}] : []),
      ...(visibleCols.priority ? [{}] : []),
      ...(visibleCols.milestone ? [{}] : []),
      ...(visibleCols.created ? [{}] : []),
      ...(visibleCols.start_date ? [{ kind: 'start' as const, attrs: 'class="text-xs text-muted" style="white-space:nowrap;"' }] : []),
      ...(visibleCols.due_date
        ? [
            {
              kind: 'due' as const,
              attrs: 'class="text-xs text-muted" style="white-space:nowrap;"',
              overdueAttrs: 'class="text-xs due-overdue" style="white-space:nowrap;"',
            },
          ]
        : []),
      ...(visibleCols.updated ? [{}] : []),
    ];

    const tableRowsHtml = data.issues.length
      ? data.issues
          .map((i: ApiData) => {
            const opened = expandedParents.get(i.id);
            const childrenHtml = opened ? opened.children.map((c: ApiData) => renderIssueRow(c, true)).join('') : '';
            const itemsHtml = opened
              ? checklistItemRowsHtml(opened.checklists, i.is_closed, {
                  trAttrs: `class="child-expanded-row checklist-item-row" data-row-key="${esc(i.issue_key)}"`,
                  leadHtml: `${bulkMode ? '<td style="width:30px;" data-stop-row-click></td>' : ''}<td style="width:24px;padding-right:0;text-align:center;"><span class="text-muted">↳</span></td>`,
                  cols: itemCols,
                })
              : '';
            return renderIssueRow(withListedItems(i, opened?.checklists), false) + childrenHtml + itemsHtml;
          })
          .join('')
      : `<tr><td colspan="14"><div class="empty-state">No issues match the current filters</div></td></tr>`;

    container.innerHTML = `
      <!-- Search Filter Section (directly on #f0f0f0 canvas!) -->
      <div class="issues-filter-panel">
        <div class="bl-section-head">
          <div class="flex items-center gap-3">
            <button type="button" class="bl-section-title" id="toggle-search-panel">
              <span>${searchOpen ? '⌃' : '⌄'}</span> Search Filters
            </button>
            <div class="segmented-toggle">
              <button type="button" class="${searchMode === 'simple' ? 'active' : ''}" data-smode="simple">Simple</button>
              <button type="button" class="${searchMode === 'advanced' ? 'active' : ''}" data-smode="advanced">Advanced</button>
            </div>
          </div>
          <div class="flex gap-2">
            <button type="button" class="btn-pill" id="copy-short-url">${ICONS.link} Copy URL</button>
            <button type="button" class="btn-pill" id="save-filter-btn" data-needs="member">${ICONS.filterPlus} Save Filter</button>
          </div>
        </div>

        <div id="search-panel-body" style="${searchOpen ? '' : 'display:none;'}">
          <div class="flex items-center gap-3 mb-2" style="flex-wrap:wrap;">
            <div class="filter-strip">
              <span class="filter-strip-label">Status:</span>
              <button type="button" class="bl-chip ${filter.statusId === '' ? 'active' : ''}" data-f-status="">All</button>
              ${meta.statuses.map((s: ApiData) => `<button type="button" class="bl-chip ${String(filter.statusId) === String(s.id) ? 'active' : ''}" data-f-status="${s.id}">${esc(s.name)}</button>`).join('')}
              <button type="button" class="bl-chip ${filter.statusId === 'not_closed' ? 'active' : ''}" data-f-status="not_closed">Not Closed</button>
            </div>
            <div class="filter-strip" style="margin-left:10px;">
              <span class="filter-strip-label">Subtasks:</span>
              <button type="button" class="bl-chip ${filter.parentChild === '' ? 'active' : ''}" data-f-pc="">All</button>
              <button type="button" class="bl-chip ${filter.parentChild === 'parent_only' ? 'active' : ''}" data-f-pc="parent_only">Parent Issues</button>
              <button type="button" class="bl-chip ${filter.parentChild === 'not_child' ? 'active' : ''}" data-f-pc="not_child">Exclude Subtasks</button>
            </div>
          </div>

          <div class="issues-filter-grid">
            <div class="filter-field">
              <label for="f-type">Issue Type</label>
              <select class="form-control" id="f-type"><option value=""></option>${optionsHtml(meta.issueTypes, filter.issueTypeId)}</select>
            </div>
            <div class="filter-field">
              <label for="f-cat">Category</label>
              <select class="form-control" id="f-cat">
                <option value=""></option>
                <option value="none" ${filter.categoryId === 'none' ? 'selected' : ''}>Unset</option>
                ${optionsHtml(meta.categories, filter.categoryId)}
              </select>
            </div>
            <div class="filter-field">
              <label for="f-ms">Milestone</label>
              <select class="form-control" id="f-ms"><option value=""></option>${optionsHtml(meta.milestones, filter.milestoneId)}</select>
            </div>
            <div class="filter-field">
              <label for="f-assignee">Assignee</label>
              <div class="assignee-filter-wrap">
                <select class="form-control" id="f-assignee">
                  <option value=""></option>
                  <option value="unassigned" ${filter.assigneeId === 'unassigned' ? 'selected' : ''}>Unset</option>
                  ${optionsHtml(assignees, filter.assigneeId)}
                </select>
                <button type="button" class="btn-circle ${String(filter.assigneeId) === String(state.user?.id) ? 'active' : ''}" id="f-assignee-me" data-needs="member" title="Assigned to me">${ICONS.me}</button>
              </div>
            </div>
            <div class="filter-field">
              <label for="f-keyword">Keyword</label>
              <input class="form-control" id="f-keyword" value="${esc(filter.keyword)}" placeholder="Enter keyword" />
            </div>
          </div>

          ${
            searchMode === 'advanced'
              ? `<div class="issues-filter-grid" style="margin-top:10px;">
                  <div class="filter-field">
                    <label for="f-priority">Priority</label>
                    <select class="form-control" id="f-priority"><option value=""></option>${optionsHtml(state.priorities, filter.priorityId)}</select>
                  </div>
                  <div class="filter-field">
                    <label for="f-creator">Creator</label>
                    <select class="form-control" id="f-creator"><option value=""></option>${optionsHtml(meta.filterPeople?.creator ?? meta.members, filter.creatorId)}</select>
                  </div>
                  <div class="filter-field">
                    <label for="f-reviewer">Reviewer</label>
                    <select class="form-control" id="f-reviewer"><option value=""></option>${optionsHtml(meta.filterPeople?.reviewer ?? meta.members, filter.reviewerId)}</select>
                  </div>
                  <div class="filter-field">
                    <label for="f-ball">Ball Holder</label>
                    <select class="form-control" id="f-ball">
                      <option value=""></option>
                      <option value="unassigned" ${filter.ballHolderId === 'unassigned' ? 'selected' : ''}>Unset</option>
                      ${optionsHtml(meta.filterPeople?.ballHolder ?? meta.members, filter.ballHolderId)}
                    </select>
                  </div>
                  <div class="filter-field">
                    <label for="f-due-from">Due Date (From)</label>
                    <input class="form-control" type="date" id="f-due-from" value="${esc(filter.dueDateFrom)}" />
                  </div>
                  <div class="filter-field">
                    <label for="f-due-to">Due Date (To)</label>
                    <input class="form-control" type="date" id="f-due-to" value="${esc(filter.dueDateTo)}" />
                  </div>
                  <div class="filter-field" style="display:flex;align-items:flex-end;">
                    <button type="button" class="btn btn-sm" id="f-reset-btn">Clear Filters</button>
                  </div>
                </div>`
              : ''
          }
        </div>
      </div>

      ${toolbarHtml('top')}

      <div class="issues-split-wrap">
        <div class="issues-main-col card">
          <div class="table-scroll-region" role="region" aria-label="Issues table" tabindex="0">
            <table class="data-table">
              <thead>
                <tr>
                  ${bulkMode ? `<th scope="col" style="width:30px;text-align:center;"><input type="checkbox" id="chk-all" /></th>` : ''}
                  <th scope="col" style="width:24px;"></th>
                  <th scope="col" ${sortAttr('issue_type')}><button type="button" data-sort="issue_type" aria-description="Sortable">Issue Type</button></th>
                  <th scope="col" ${sortAttr('key')}><button type="button" data-sort="key" aria-description="Sortable">Key</button></th>
                  <th scope="col" ${sortAttr('summary')}><button type="button" data-sort="summary" aria-description="Sortable">Summary</button></th>
                  <th scope="col" ${sortAttr('assignee')}><button type="button" data-sort="assignee" aria-description="Sortable">Assignee</button></th>
                  <th scope="col" style="text-align:center;" ${sortAttr('status')}><button type="button" data-sort="status" style="justify-content:center;" aria-description="Sortable">Status</button></th>
                  ${visibleCols.category ? `<th scope="col">Category</th>` : ''}
                  ${visibleCols.priority ? `<th scope="col" style="text-align:center;" ${sortAttr('priority')}><button type="button" data-sort="priority" style="justify-content:center;" aria-description="Sortable">Priority</button></th>` : ''}
                  ${visibleCols.milestone ? `<th scope="col">Milestone</th>` : ''}
                  ${visibleCols.created ? `<th scope="col" ${sortAttr('created')}><button type="button" data-sort="created" aria-description="Sortable">Created</button></th>` : ''}
                  ${visibleCols.start_date ? `<th scope="col" ${sortAttr('start_date')}><button type="button" data-sort="start_date" aria-description="Sortable">Start Date</button></th>` : ''}
                  ${visibleCols.due_date ? `<th scope="col" ${sortAttr('due_date')}><button type="button" data-sort="due_date" aria-description="Sortable">Due Date</button></th>` : ''}
                  ${visibleCols.updated ? `<th scope="col" ${sortAttr('updated')}><button type="button" data-sort="updated" aria-description="Sortable">Updated</button></th>` : ''}
                </tr>
              </thead>
              <tbody>${tableRowsHtml}</tbody>
            </table>
          </div>
        </div>
        <div id="issue-slideover-host" class="split-sidepanel-host"></div>
      </div>

      ${toolbarHtml('bottom')}
    `;

    // Bind filter controls
    container.querySelector<HTMLElement>('#toggle-search-panel')!.onclick = () => {
      searchOpen = !searchOpen;
      void load(false);
    };
    container.querySelectorAll<HTMLElement>('[data-smode]').forEach((b) => {
      b.onclick = () => {
        searchMode = b.dataset.smode!;
        void load(false);
      };
    });
    container.querySelectorAll<HTMLElement>('[data-f-status]').forEach((b) => {
      b.onclick = () => {
        filter.statusId = b.dataset.fStatus!;
        filter.page = 1;
        void load();
      };
    });
    container.querySelectorAll<HTMLElement>('[data-f-pc]').forEach((b) => {
      b.onclick = () => {
        filter.parentChild = b.dataset.fPc!;
        filter.page = 1;
        void load();
      };
    });

    const bindSel = (id: string, key: Exclude<keyof IssueFilter, 'page'>) => {
      const el = container.querySelector<HTMLInputElement>(id);
      if (el)
        el.onchange = (e: Event) => {
          filter[key] = (e.target as HTMLInputElement).value;
          filter.page = 1;
          void load();
        };
    };
    const searchable = (sel: string, avatarColors?: Map<string, string>) => {
      const el = container.querySelector<HTMLSelectElement>(sel);
      if (el) makeSearchable(el, avatarColors);
    };
    searchable('#f-ms');
    searchable('#f-assignee', new Map(assignees.map((m: ApiData) => [String(m.id), m.avatar_color])));

    bindSel('#f-type', 'issueTypeId');
    bindSel('#f-cat', 'categoryId');
    bindSel('#f-ms', 'milestoneId');
    bindSel('#f-assignee', 'assigneeId');
    bindSel('#f-reviewer', 'reviewerId');
    bindSel('#f-ball', 'ballHolderId');
    bindSel('#f-priority', 'priorityId');
    bindSel('#f-creator', 'creatorId');
    bindSel('#f-due-from', 'dueDateFrom');
    bindSel('#f-due-to', 'dueDateTo');

    container.querySelector<HTMLElement>('#f-assignee-me')!.onclick = () => {
      const myId = String(state.user?.id || '');
      filter.assigneeId = String(filter.assigneeId) === myId ? '' : myId;
      filter.page = 1;
      void load();
    };

    const kwInput = container.querySelector<HTMLInputElement>('#f-keyword')!;
    kwInput.onkeydown = (e: KeyboardEvent) => {
      if (isImeComposing(e)) return;
      if (e.key === 'Enter') {
        filter.keyword = kwInput.value.trim();
        filter.page = 1;
        void load();
      }
    };
    const resetBtn = container.querySelector<HTMLElement>('#f-reset-btn');
    if (resetBtn) {
      resetBtn.onclick = () => {
        Object.assign(filter, {
          statusId: 'not_closed',
          issueTypeId: '',
          categoryId: '',
          milestoneId: '',
          assigneeId: '',
          reviewerId: '',
          ballHolderId: '',
          priorityId: '',
          creatorId: '',
          dueDateFrom: '',
          dueDateTo: '',
          parentChild: '',
          keyword: '',
          page: 1,
        });
        void load();
      };
    }

    container.querySelector<HTMLElement>('#copy-short-url')!.onclick = () => {
      const url = `${location.origin}/projects/${projectKey}/issues?${qsAll}`;
      void copyText(url, 'Search filter URL copied');
    };
    container.querySelector<HTMLElement>('#save-filter-btn')!.onclick = async () => {
      const name = prompt('Enter a name for this saved filter');
      if (!name) return;
      await api('/api/filters', { method: 'POST', body: { name, project_id: meta.project.id, query: filter } });
      toast(`Saved filter "${name}"`);
    };

    // Pagination
    container.querySelectorAll<HTMLElement>('[data-page]').forEach((b) => {
      const fromBottom = !!b.closest('.issues-toolbar-bottom');
      b.onclick = async () => {
        filter.page = Number(b.dataset.page);
        await load();
        // The next page is read from its first row, as after a full page load, not from the bar below the table.
        if (fromBottom) window.scrollTo({ top: 0 });
      };
    });

    // Toolbar actions, the same in the bar above and below the table
    const onAction = (action: string, handler: (e: MouseEvent) => void) =>
      container.querySelectorAll<HTMLElement>(`[data-issues-action="${action}"]`).forEach((b) => (b.onclick = handler));
    onAction('toggle-bulk', () => {
      bulkMode = !bulkMode;
      if (!bulkMode) selectedIds.clear();
      void load(false);
    });
    onAction('bulk-edit', openBulkModal);
    onAction('batch-create', openBatchCreateModal);

    // Column display settings dropdown
    onAction('columns', (e: MouseEvent) => {
      const colNames = {
        category: 'Category',
        priority: 'Priority',
        milestone: 'Milestone',
        created: 'Created',
        start_date: 'Start Date',
        due_date: 'Due Date',
        updated: 'Updated',
      };
      const menu = toggleAnchoredMenu(
        e,
        `<div class="dropdown-header"><span>Visible Columns</span></div>
        ${Object.entries(colNames)
          .map(
            ([k, lbl]) => `
          <label class="dropdown-item" style="gap:8px;">
            <input type="checkbox" data-col-toggle="${k}" ${visibleCols[k] ? 'checked' : ''} /> ${esc(lbl)}
          </label>
        `
          )
          .join('')}`,
        '200px'
      );
      if (!menu) return;
      menu.onclick = (ev) => ev.stopPropagation();
      menu.querySelectorAll<HTMLInputElement>('[data-col-toggle]').forEach((cb) => {
        cb.onchange = () => {
          visibleCols[cb.dataset.colToggle!] = cb.checked;
          menu.remove();
          void load(false);
        };
      });
    });

    // More menu (CSV Export / JSON Export)
    onAction('more', (e: MouseEvent) => {
      toggleAnchoredMenu(
        e,
        `<div class="dropdown-header"><span>Export</span></div>
        <a href="/api/projects/${encodeURIComponent(projectKey)}/issues?${qsAll}&format=csv" class="dropdown-item"><span class="dd-icon">${ICONS.file}</span>Export CSV</a>
        <a href="/api/projects/${encodeURIComponent(projectKey)}/export/json" class="dropdown-item"><span class="dd-icon">${ICONS.package}</span>Export Project JSON</a>`,
        '210px'
      );
    });

    // Sort buttons
    container.querySelectorAll<HTMLElement>('th button[data-sort]').forEach((btn) => {
      btn.onclick = () => {
        const col = btn.dataset.sort!;
        if (filter.sort === col) filter.order = filter.order === 'asc' ? 'desc' : 'asc';
        else {
          filter.sort = col;
          filter.order = 'asc';
        }
        void load();
      };
    });

    // Parent expand chevron
    container.querySelectorAll<HTMLElement>('[data-expand-parent]').forEach((btn) => {
      btn.onclick = async () => {
        const pid = Number(btn.dataset.expandParent);
        if (expandedParents.has(pid)) {
          expandedParents.delete(pid);
        } else {
          const detail = await api(`/api/issues/${encodeURIComponent(btn.dataset.parentKey!)}`);
          expandedParents.set(pid, { children: detail.children || [], checklists: detail.checklists || [] });
        }
        await load(false);
      };
    });

    // Checkboxes
    const chkAll = container.querySelector<HTMLInputElement>('#chk-all');
    if (chkAll) {
      chkAll.onchange = () => {
        if (chkAll.checked) data.issues.forEach((i: ApiData) => selectedIds.add(i.id));
        else selectedIds.clear();
        void load(false);
      };
    }
    container.querySelectorAll<HTMLInputElement>('.issue-chk').forEach((cb) => {
      cb.onchange = () => {
        const id = Number(cb.dataset.chkId);
        if (cb.checked) selectedIds.add(id);
        else selectedIds.delete(id);
        void load(false);
      };
    });

    // Row click -> quick slideover
    container.querySelectorAll<HTMLElement>('tbody tr[data-row-key]').forEach((tr) => {
      tr.style.cursor = 'pointer';
      tr.onclick = (e: MouseEvent) => {
        if ((e.target as Element | null)?.closest('a, input, button, label, [data-stop-row-click]')) return;
        void loadSlideover(tr.dataset.rowKey!);
      };
    });

    if (activeIssueKey) void loadSlideover(activeIssueKey);
  }

  await load();
}
