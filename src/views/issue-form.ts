import '../css/drafts-conflict.css';
import { api, asText, state, esc, safeColor, toast, openModal, navigate, optionsHtml, ICONS, priorityLabel } from '../api.ts';
import type { ApiData } from '../api.ts';
import { isConflictError, openConflictModal, type ConflictFieldDiff } from '../conflict-modal.ts';
import {
  createDraftSession,
  draftBannerHtml,
  draftStatusHtml,
  draftStore,
  setDraftStatus,
  type DraftRecord,
  type DraftSession,
} from '../drafts.ts';
import { bindMarkdownToolbar, bindNotifyChips, renderMarkdownToolbarHtml, renderNotifyChipsHtml } from '../markdown.ts';
import { mountPeoplePicker, resolveIssueAssignees, resolveIssueReviewers } from './assignee-ui.ts';
import { customFieldRowsHtml, takeCustomFieldValues } from './custom-fields.ts';

interface IssueFormDraft {
  summary?: string;
  description?: string;
  issue_type_id?: string;
  status_id?: string;
  priority_id?: string;
  assignee_id?: string;
  assignee_ids?: number[];
  reviewer_ids?: number[];
  ball_holder_id?: string;
  ball_holder_explicit?: boolean;
  category_ids?: number[];
  milestone_id?: string;
  start_date?: string;
  due_date?: string;
  start_time?: string;
  due_time?: string;
  estimated_hours?: string;
  actual_hours?: string;
  parent_issue_id?: string;
  parent_label?: string;
  related_issue_keys?: string[];
  notify_user_ids?: number[];
  custom_fields?: Record<string, string>;
}

function normalizeCustomFields(raw: Record<string, unknown> | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw) return out;
  for (const [k, v] of Object.entries(raw)) {
    const s = asText(v);
    if (s !== '') out[k] = s;
  }
  return out;
}

function issueCategoryIds(issue: ApiData): number[] {
  if (Array.isArray(issue?.category_ids)) return issue.category_ids.map(Number);
  return issue?.category_id != null ? [Number(issue.category_id)] : [];
}

function draftCategoryIds(draft: IssueFormDraft & { category_id?: unknown }, fallback: number[], validIds: Set<number>): number[] {
  if (Array.isArray(draft.category_ids)) return draft.category_ids.map(Number).filter((id) => validIds.has(id));
  if (typeof draft.category_id === 'string') {
    const n = draft.category_id ? Number(draft.category_id) : 0;
    return n && validIds.has(n) ? [n] : [];
  }
  return fallback;
}

function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, idx) => item === b[idx]);
}

function sameNumberList(a: readonly number[], b: readonly number[]): boolean {
  const sa = [...a].sort((x, y) => x - y);
  const sb = [...b].sort((x, y) => x - y);
  return sa.length === sb.length && sa.every((item, idx) => item === sb[idx]);
}

function isIssueDraftDirty(current: Required<IssueFormDraft>, base: Required<IssueFormDraft>): boolean {
  return (
    current.summary !== base.summary ||
    current.description !== base.description ||
    current.issue_type_id !== base.issue_type_id ||
    current.status_id !== base.status_id ||
    current.priority_id !== base.priority_id ||
    current.assignee_id !== base.assignee_id ||
    !sameNumberList(current.assignee_ids, base.assignee_ids) ||
    !sameNumberList(current.reviewer_ids, base.reviewer_ids) ||
    current.ball_holder_id !== base.ball_holder_id ||
    current.ball_holder_explicit !== base.ball_holder_explicit ||
    current.category_ids.join(',') !== base.category_ids.join(',') ||
    current.milestone_id !== base.milestone_id ||
    current.start_date !== base.start_date ||
    current.due_date !== base.due_date ||
    current.start_time !== base.start_time ||
    current.due_time !== base.due_time ||
    current.estimated_hours !== base.estimated_hours ||
    current.actual_hours !== base.actual_hours ||
    current.parent_issue_id !== base.parent_issue_id ||
    !sameStringList(current.related_issue_keys, base.related_issue_keys) ||
    !sameNumberList(current.notify_user_ids, base.notify_user_ids) ||
    JSON.stringify(current.custom_fields) !== JSON.stringify(base.custom_fields)
  );
}

export async function renderIssueForm(container: HTMLElement, projectKey: string, editIssueKey: string | null = null) {
  let meta = state.projectMeta;
  const userId = state.user?.id;
  let existing: ApiData = null;
  let existingParent: ApiData = null;
  const sp = new URLSearchParams(location.search);
  const pendingFiles: File[] = [];
  const templates = meta.templates || [];
  let draftSession: DraftSession | null = null;
  let restoredDraft: DraftRecord<IssueFormDraft> | null = null;
  let serverChangedSinceDraft = false;
  let lockUpdatedAt: string | undefined;

  function mergeExistingCategories(): void {
    const existingCategories = existing?.categories;
    if (!Array.isArray(existingCategories) || existingCategories.length === 0) return;
    const known = new Set((meta.categories || []).map((cat: ApiData) => Number(cat.id)));
    const extra = existingCategories.filter((cat: ApiData) => !known.has(Number(cat.id)));
    if (extra.length > 0) meta = { ...meta, categories: [...(meta.categories || []), ...extra] };
  }

  async function fetchExisting(): Promise<void> {
    if (!editIssueKey) return;
    const res = await api(`/api/issues/${encodeURIComponent(editIssueKey)}`);
    existing = res.issue;
    existingParent = res.parent || null;
    mergeExistingCategories();
  }

  await fetchExisting();

  const draftScope = existing ? `issue-edit:${existing.issue_key}` : `issue-new:${projectKey}`;

  function buildBaseValues(): Required<IssueFormDraft> {
    const parentId = String(sp.get('parentId') || existing?.parent_issue_id || '');
    const parentLabel = existingParent ? `${existingParent.issue_key} ${existingParent.summary}` : parentId ? `#${parentId}` : '';
    const statusId = String(sp.get('statusId') || existing?.status_id || meta.statuses[0]?.id || '');
    const issueTypeId = String(existing?.issue_type_id ?? meta.issueTypes[0]?.id ?? '');
    const baseAssigneeIds = existing ? resolveIssueAssignees(existing).map((p) => p.id) : [];
    const baseReviewerIds = existing ? resolveIssueReviewers(existing).map((p) => p.id) : [];
    return {
      summary: String(existing?.summary || ''),
      description: String(existing?.description || ''),
      issue_type_id: issueTypeId,
      status_id: statusId,
      priority_id: String(existing?.priority_id || 3),
      assignee_id: existing?.assignee_id != null ? String(existing.assignee_id) : '',
      assignee_ids: baseAssigneeIds,
      reviewer_ids: baseReviewerIds,
      ball_holder_id: existing?.ball_holder_id != null ? String(existing.ball_holder_id) : '',
      ball_holder_explicit: false,
      category_ids: existing ? issueCategoryIds(existing) : [],
      milestone_id: existing?.milestone_id != null ? String(existing.milestone_id) : '',
      start_date: String(existing?.start_date || ''),
      due_date: String(existing?.due_date || ''),
      start_time: String(existing?.start_time || ''),
      due_time: String(existing?.due_time || ''),
      estimated_hours: existing?.estimated_hours != null ? String(existing.estimated_hours) : '',
      actual_hours: existing?.actual_hours != null ? String(existing.actual_hours) : '',
      parent_issue_id: parentId,
      parent_label: parentLabel,
      related_issue_keys: [],
      notify_user_ids: [],
      custom_fields: normalizeCustomFields(existing?.custom_fields),
    };
  }

  let baseValues = buildBaseValues();
  let initialValues: Required<IssueFormDraft> = { ...baseValues };
  lockUpdatedAt = existing?.updated_at;

  const savedDraft = await draftStore.load<IssueFormDraft>(userId, draftScope);
  if (savedDraft) {
    const validCatIds = new Set<number>(meta.categories.map((c: ApiData) => Number(c.id)));
    const merged: Required<IssueFormDraft> = {
      ...baseValues,
      ...savedDraft.data,
      // Only a deliberate pick is restored; an untouched (or older, flag-less) draft
      // shows the latest holder instead of its possibly stale saved value.
      ball_holder_id:
        savedDraft.data.ball_holder_explicit === true && typeof savedDraft.data.ball_holder_id === 'string'
          ? savedDraft.data.ball_holder_id
          : baseValues.ball_holder_id,
      ball_holder_explicit: savedDraft.data.ball_holder_explicit === true,
      assignee_ids: Array.isArray(savedDraft.data.assignee_ids) ? savedDraft.data.assignee_ids : baseValues.assignee_ids,
      reviewer_ids: Array.isArray(savedDraft.data.reviewer_ids) ? savedDraft.data.reviewer_ids : baseValues.reviewer_ids,
      category_ids: draftCategoryIds(savedDraft.data, baseValues.category_ids, validCatIds),
      related_issue_keys: Array.isArray(savedDraft.data.related_issue_keys)
        ? savedDraft.data.related_issue_keys
        : baseValues.related_issue_keys,
      notify_user_ids: Array.isArray(savedDraft.data.notify_user_ids) ? savedDraft.data.notify_user_ids : baseValues.notify_user_ids,
      custom_fields: savedDraft.data.custom_fields ? normalizeCustomFields(savedDraft.data.custom_fields) : baseValues.custom_fields,
    };
    if (isIssueDraftDirty(merged, baseValues)) {
      restoredDraft = savedDraft;
      initialValues = merged;
      if (existing && savedDraft.baseUpdatedAt) {
        serverChangedSinceDraft = savedDraft.baseUpdatedAt !== existing.updated_at;
        lockUpdatedAt = savedDraft.baseUpdatedAt;
      }
    } else {
      await draftStore.clear(userId, draftScope);
    }
  }

  let selectedParentId = initialValues.parent_issue_id;
  let selectedParentLabel = initialValues.parent_label;
  let selectedAssigneeIds: number[] = [...initialValues.assignee_ids];
  let selectedReviewerIds: number[] = [...initialValues.reviewer_ids];
  // The select holds the primary category; extra categories stay hidden until added.
  let extraCategoryIds: number[] = initialValues.category_ids.slice(1);
  let extraCategoriesOpen = false;
  let relatedIssueKeys: string[] = [...initialValues.related_issue_keys];
  const notifyUserIds = new Set<number>(initialValues.notify_user_ids);

  function buildConflictFields(payload: Record<string, unknown>, current: ApiData): ConflictFieldDiff[] {
    const findName = (list: ApiData[], idVal: unknown) => {
      const idText = asText(idVal);
      if (idText === '') return 'Unset';
      return list.find((item: ApiData) => String(item.id) === idText)?.name || idText;
    };
    const findNames = (list: ApiData[], ids: unknown, fallbackId?: unknown) => {
      const arr = Array.isArray(ids) ? ids : fallbackId != null && fallbackId !== '' ? [fallbackId] : [];
      if (arr.length === 0) return 'Unset';
      return arr.map((v) => findName(list, v)).join(', ');
    };
    return [
      { label: 'Status', localValue: findName(meta.statuses, payload.status_id), serverValue: findName(meta.statuses, current.status_id) },
      {
        label: 'Issue Type',
        localValue: findName(meta.issueTypes, payload.issue_type_id),
        serverValue: findName(meta.issueTypes, current.issue_type_id),
      },
      {
        label: 'Priority',
        localValue: priorityLabel(Number(payload.priority_id || 3)),
        serverValue: priorityLabel(Number(current.priority_id || 3)),
      },
      {
        label: 'Assignee',
        localValue: findNames(meta.members, payload.assignee_ids, payload.assignee_id),
        serverValue: findNames(meta.members, current.assignee_ids, current.assignee_id),
      },
      {
        label: 'Category',
        localValue: findNames(meta.categories, payload.category_ids),
        serverValue: findNames(meta.categories, current.category_ids, current.category_id),
      },
      {
        label: 'Milestone',
        localValue: findName(meta.milestones, payload.milestone_id),
        serverValue: findName(meta.milestones, current.milestone_id),
      },
      {
        label: 'Ball Holder',
        localValue: 'ball_holder_id' in payload ? findName(meta.members, payload.ball_holder_id) : 'Unchanged (keep current holder)',
        serverValue: current.ball_holder_name || findName(meta.members, current.ball_holder_id),
      },
      { label: 'Start Date', localValue: asText(payload.start_date), serverValue: String(current.start_date || '') },
      { label: 'Start Time', localValue: asText(payload.start_time), serverValue: String(current.start_time || '') },
      { label: 'Due Date', localValue: asText(payload.due_date), serverValue: String(current.due_date || '') },
      { label: 'Due Time', localValue: asText(payload.due_time), serverValue: String(current.due_time || '') },
      { label: 'Estimated Hours (h)', localValue: asText(payload.estimated_hours), serverValue: String(current.estimated_hours ?? '') },
      { label: 'Actual Hours (h)', localValue: asText(payload.actual_hours), serverValue: String(current.actual_hours ?? '') },
    ];
  }

  async function resetToLatestServer(): Promise<void> {
    draftSession?.dispose();
    await draftStore.clear(userId, draftScope);
    const [, freshMeta] = await Promise.all([fetchExisting(), api(`/api/projects/${encodeURIComponent(projectKey)}`)]);
    if (freshMeta) {
      state.projectMeta = freshMeta;
      meta = freshMeta;
    }
    mergeExistingCategories();
    restoredDraft = null;
    serverChangedSinceDraft = false;
    lockUpdatedAt = existing?.updated_at;
    baseValues = buildBaseValues();
    initialValues = { ...baseValues };
    selectedParentId = initialValues.parent_issue_id;
    selectedParentLabel = initialValues.parent_label;
    selectedAssigneeIds = [...initialValues.assignee_ids];
    selectedReviewerIds = [...initialValues.reviewer_ids];
    extraCategoryIds = initialValues.category_ids.slice(1);
    extraCategoriesOpen = false;
    relatedIssueKeys = [];
    notifyUserIds.clear();
    draw();
  }

  function withPrimary(primaryId: number): number[] {
    return [...(primaryId ? [primaryId] : []), ...extraCategoryIds.filter((id) => id !== primaryId)];
  }

  function extraCategoriesHtml(primaryId: number): string {
    const others = meta.categories.filter((c: ApiData) => Number(c.id) !== primaryId && !extraCategoryIds.includes(Number(c.id)));
    if (extraCategoryIds.length === 0 && !extraCategoriesOpen) {
      return primaryId && others.length > 0
        ? '<button type="button" class="text-xs" id="form-cat-more" style="background:none;border:none;color:var(--link);cursor:pointer;padding:2px 0;white-space:nowrap;">+ Add another category</button>'
        : '';
    }
    const chips = extraCategoryIds
      .map((id) => {
        const c = meta.categories.find((cat: ApiData) => Number(cat.id) === id);
        return c ? `<button type="button" class="notify-chip selected" data-cat-remove="${id}" title="Remove">${esc(c.name)} ×</button>` : '';
      })
      .join('');
    const add = others.length
      ? `<select class="form-control" id="form-cat-add" style="width:auto;" aria-label="Add another category"><option value="">Add another category</option>${optionsHtml(others, '')}</select>`
      : '';
    return `<div class="notify-chips" style="align-items:center;flex-basis:100%;">${chips}${add}</div>`;
  }

  function draw() {
    draftSession?.dispose();
    // The holder options also cover non-members: the current holder and a
    // deliberate pick restored from a draft.
    const ballOptions = [...(meta.members || [])];
    for (const holderId of [existing?.ball_holder_id, initialValues.ball_holder_id]) {
      if (holderId != null && holderId !== '' && !ballOptions.some((m: ApiData) => Number(m.id) === Number(holderId))) {
        ballOptions.push({
          id: holderId,
          name: Number(holderId) === Number(existing?.ball_holder_id) ? existing.ball_holder_name || 'Non-member' : 'Non-member',
        });
      }
    }
    const timesShown = Boolean(initialValues.start_time || initialValues.due_time);
    const currentStatusObj = meta.statuses.find((s: ApiData) => String(s.id) === String(initialValues.status_id)) || meta.statuses[0];

    container.innerHTML = `
      <div style="max-width:1080px;margin:0 auto;">
        <div class="bl-section-head" style="margin-bottom:12px;">
          <div>
            <h2 class="bl-section-h2" style="margin-bottom:6px;">${existing ? `Edit Issue (${esc(existing.issue_key)})` : 'Add Issue'}</h2>
            ${
              meta.project.subtasking_enabled
                ? `<button type="button" id="pick-parent-btn" style="background:none;border:none;padding:0;color:var(--link);font-size:12px;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;gap:5px;">
              ${ICONS.subtask}
              <span id="parent-label-text">${selectedParentLabel ? `Parent Issue: ${esc(selectedParentLabel)} (Change)` : 'Set Parent Issue'}</span>
            </button>`
                : ''
            }
          </div>
          <div class="flex items-center gap-2">
            ${draftStatusHtml('issue-draft-status')}
            <button type="button" class="btn" id="top-preview-btn">Preview</button>
            <button type="button" class="btn btn-dark" id="top-submit-btn" style="min-width:86px;">${existing ? 'Save' : 'Add'}</button>
          </div>
        </div>

        ${restoredDraft ? draftBannerHtml({ savedAt: restoredDraft.savedAt, serverChanged: serverChangedSinceDraft, discardBtnId: 'issue-draft-discard-btn' }) : ''}

        <form id="issue-form">
          <input type="hidden" name="parent_issue_id" id="parent-issue-id-in" value="${esc(selectedParentId)}" />

          <div class="flex items-center gap-3 mb-2" style="flex-wrap:wrap;">
            <div style="width:210px;">
              <select class="form-control" name="issue_type_id" id="form-type-sel" aria-label="Issue Type">
                ${optionsHtml(meta.issueTypes, initialValues.issue_type_id)}
              </select>
            </div>
            ${
              !existing && templates.length > 0
                ? `<div class="flex items-center gap-2">
                    <span class="text-xs text-muted" style="display:inline-flex;align-items:center;gap:4px;">${ICONS.template} Template:</span>
                    <select class="form-control" id="form-template-sel" style="width:220px;">
                      <option value="">Select a template to apply...</option>
                      ${optionsHtml(templates)}
                    </select>
                  </div>`
                : ''
            }
          </div>

          <div class="mb-3">
            <input class="form-control" name="summary" id="issue-summary-in" required value="${esc(initialValues.summary)}" placeholder="Summary" style="height:38px;font-size:14px;" />
          </div>

          <div class="card">
            <div class="card-body" style="padding:18px 20px;">
              <div class="md-editor-box mb-3" id="issue-md-editor">
                <textarea name="description" id="issue-desc-input" style="min-height:210px;" placeholder="Issue description (type @ to notify members, paste or drag & drop images)">${esc(initialValues.description)}</textarea>
                <div id="issue-desc-preview" class="md-body" style="display:none;padding:14px;min-height:210px;background:#fafafa;"></div>
                ${renderMarkdownToolbarHtml('issue')}
              </div>

              <!-- Related issues bar -->
              <div style="border:1px solid #e0e0e0;border-radius:4px;padding:9px 14px;background:#fafafa;margin-bottom:14px;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
                <div class="flex items-center gap-2" style="flex-wrap:wrap;">
                  <button type="button" id="add-related-btn" style="background:none;border:none;padding:0;font-weight:700;color:#333;cursor:pointer;font-size:12px;">+ Add Related Issue</button>
                </div>
                <div id="related-chips" class="flex gap-1" style="flex-wrap:wrap;">
                  ${relatedIssueKeys.map((k) => `<span class="subtask-badge">${esc(k)}</span>`).join('')}
                </div>
              </div>

              <!-- 2-Column Metadata Grid -->
              <div class="issue-meta-table" style="margin-top:8px;">
                <div class="issue-meta-row">
                  <span class="issue-meta-label">Status</span>
                  <div class="issue-meta-val">
                    <span class="status-dot" id="status-preview-dot" style="background:${safeColor(currentStatusObj?.color, '#E5484D')}"></span>
                    <select class="form-control" name="status_id" id="form-status-sel">
                      ${meta.statuses
                        .map(
                          (s: ApiData) =>
                            `<option value="${s.id}" data-color="${esc(s.color)}" ${Number(initialValues.status_id) === s.id ? 'selected' : ''}>${esc(s.name)}</option>`
                        )
                        .join('')}
                    </select>
                  </div>
                </div>

                <div class="issue-meta-row">
                  <span class="issue-meta-label">Assignee</span>
                  <div class="issue-meta-val" style="flex-wrap:wrap;">
                    <div id="form-assignees-host" style="flex:1;min-width:180px;"></div>
                    <button type="button" class="btn-pill" id="assign-me-btn" style="flex-shrink:0;">${ICONS.me} Assign to me</button>
                  </div>
                </div>

                <div class="issue-meta-row">
                  <span class="issue-meta-label">Reviewer</span>
                  <div class="issue-meta-val">
                    <div id="form-reviewers-host" style="flex:1;min-width:180px;"></div>
                  </div>
                </div>

                <div class="issue-meta-row">
                  <span class="issue-meta-label">Ball Holder</span>
                  <div class="issue-meta-val">
                    <select class="form-control" name="ball_holder_id" id="form-ball-sel">
                      <option value="">Unset</option>
                      ${optionsHtml(ballOptions, initialValues.ball_holder_id)}
                    </select>
                    <button type="button" class="btn-pill" id="ball-me-btn" style="flex-shrink:0;">${ICONS.send} Take ball</button>
                  </div>
                </div>

                <div class="issue-meta-row">
                  <span class="issue-meta-label">Priority</span>
                  <div class="issue-meta-val">
                    <select class="form-control" name="priority_id" id="form-priority-sel">
                      ${optionsHtml(state.priorities, initialValues.priority_id)}
                    </select>
                  </div>
                </div>

                <div class="issue-meta-row">
                  <span class="issue-meta-label">Milestone</span>
                  <div class="issue-meta-val">
                    <select class="form-control" name="milestone_id" id="form-ms-sel">
                      <option value=""></option>
                      ${optionsHtml(meta.milestones, initialValues.milestone_id)}
                    </select>
                    <button type="button" class="btn-circle" id="quick-add-ms" title="Add Milestone">+</button>
                  </div>
                </div>

                <div class="issue-meta-row">
                  <span class="issue-meta-label">Category</span>
                  <div class="issue-meta-val" style="flex-wrap:wrap;">
                    <select class="form-control" name="category_id" id="form-cat-sel" style="flex:1 1 0;min-width:0;">
                      <option value=""></option>
                      ${optionsHtml(meta.categories, initialValues.category_ids[0] ?? '')}
                    </select>
                    <button type="button" class="btn-circle" id="quick-add-cat" title="Add Category">+</button>
                    <span id="form-cat-extra" style="display:contents;">${extraCategoriesHtml(initialValues.category_ids[0] ?? 0)}</span>
                  </div>
                </div>

                <div class="issue-meta-row${timesShown ? ' has-times' : ''}" id="form-dates-row">
                  <span class="issue-meta-label">Start Date / Due Date<button type="button" class="btn btn-xs mt-2" id="form-time-toggle">${timesShown ? 'Remove time' : 'Set time'}</button></span>
                  <div class="issue-meta-val">
                    <input class="form-control" type="date" name="start_date" value="${esc(initialValues.start_date)}" aria-label="Start Date" />
                    <input class="form-control issue-time-input" type="time" name="start_time" value="${esc(initialValues.start_time)}" aria-label="Start Time" ${timesShown ? '' : 'hidden'} />
                    <span class="text-muted">to</span>
                    <input class="form-control" type="date" name="due_date" value="${esc(initialValues.due_date)}" aria-label="Due Date" />
                    <input class="form-control issue-time-input" type="time" name="due_time" value="${esc(initialValues.due_time)}" aria-label="Due Time" ${timesShown ? '' : 'hidden'} />
                  </div>
                </div>

                <div class="issue-meta-row">
                  <span class="issue-meta-label">Estimated Hours (h)</span>
                  <div class="issue-meta-val">
                    <input class="form-control" type="number" step="0.5" min="0" name="estimated_hours" value="${esc(initialValues.estimated_hours)}" placeholder="e.g. 4.0" />
                  </div>
                </div>

                <div class="issue-meta-row">
                  <span class="issue-meta-label">Actual Hours (h)</span>
                  <div class="issue-meta-val">
                    <input class="form-control" type="number" step="0.5" min="0" name="actual_hours" value="${esc(initialValues.actual_hours)}" placeholder="e.g. 2.5" />
                  </div>
                </div>
                ${customFieldRowsHtml(meta.customFields || [], initialValues.custom_fields)}
              </div>

              <!-- Notify Users Multi-Select (in-app + email notification) -->
              <div class="mt-3" style="padding:12px 14px;border:1px solid #e4e4e4;border-radius:4px;background:#fafafa;">
                <div class="text-xs" style="font-weight:700;color:#444;margin-bottom:8px;display:flex;align-items:center;gap:5px;">
                  ${ICONS.bell} Notify Users (in-app and email notifications)
                </div>
                <div id="issue-notify-host">${renderNotifyChipsHtml(meta.members, notifyUserIds, 'issue-notify')}</div>
              </div>

              ${
                !existing
                  ? `<div class="mt-3" id="issue-dropzone" style="padding:14px;border:1px dashed #bdbdbd;border-radius:4px;background:#fafafa;text-align:center;">
                      <label style="cursor:pointer;color:var(--link);font-weight:600;font-size:12px;display:inline-flex;align-items:center;gap:5px;">
                        ${ICONS.paperclip} Attach files or images (multiple selection / drag & drop supported, stored on Cloudflare R2)
                        <input type="file" id="issue-attach-input" multiple style="display:none;" />
                      </label>
                      <div id="attach-file-list" class="flex gap-2 mt-2" style="justify-content:center;flex-wrap:wrap;"></div>
                    </div>`
                  : ''
              }

              <div class="flex justify-between items-center mt-3" style="padding-top:14px;border-top:1px solid #ececec;">
                <button type="button" class="btn" id="cancel-issue-btn">Cancel</button>
                <div class="flex gap-2">
                  <button type="button" class="btn" id="bottom-preview-btn">Preview</button>
                  <button type="submit" class="btn btn-dark" style="min-width:96px;">${existing ? 'Save' : 'Add'}</button>
                </div>
              </div>
            </div>
          </div>
        </form>
      </div>
    `;

    const form = container.querySelector<HTMLFormElement>('#issue-form')!;
    const statusEl = container.querySelector<HTMLElement>('#issue-draft-status');
    const descInput = container.querySelector<HTMLTextAreaElement>('#issue-desc-input')!;
    const descPreview = container.querySelector<HTMLElement>('#issue-desc-preview')!;
    const editorRoot = container.querySelector<HTMLElement>('#issue-md-editor')!;
    const notifyHost = container.querySelector<HTMLElement>('#issue-notify-host')!;

    bindMarkdownToolbar(editorRoot, descInput, descPreview, 'issue', meta.members, {
      projectKey,
      previewButtons: container.querySelectorAll<HTMLElement>('#top-preview-btn, #bottom-preview-btn'),
      issueId: existing?.id || null,
    });
    bindNotifyChips(notifyHost, notifyUserIds);

    // Sending an untouched holder would undo a handoff made since this form loaded,
    // so only a deliberate pick (here or restored from a draft) counts as explicit.
    let ballHolderExplicit = initialValues.ball_holder_explicit;
    const isBallHolderExplicit = (value: string) => ballHolderExplicit || value !== initialValues.ball_holder_id;

    const readFormDraft = (): Required<IssueFormDraft> => {
      const raw: Record<string, unknown> = Object.fromEntries(new FormData(form).entries());
      const customFields = normalizeCustomFields(takeCustomFieldValues(raw));
      return {
        summary: asText(raw.summary),
        description: asText(raw.description),
        issue_type_id: asText(raw.issue_type_id),
        status_id: asText(raw.status_id),
        priority_id: asText(raw.priority_id) || '3',
        assignee_id: selectedAssigneeIds.length > 0 ? String(selectedAssigneeIds[0]) : '',
        assignee_ids: [...selectedAssigneeIds],
        reviewer_ids: [...selectedReviewerIds],
        ball_holder_id: asText(raw.ball_holder_id),
        ball_holder_explicit: isBallHolderExplicit(asText(raw.ball_holder_id)),
        category_ids: withPrimary(Number(raw.category_id) || 0),
        milestone_id: asText(raw.milestone_id),
        start_date: asText(raw.start_date),
        due_date: asText(raw.due_date),
        start_time: asText(raw.start_time),
        due_time: asText(raw.due_time),
        estimated_hours: asText(raw.estimated_hours),
        actual_hours: asText(raw.actual_hours),
        parent_issue_id: selectedParentId,
        parent_label: selectedParentLabel,
        related_issue_keys: [...relatedIssueKeys],
        notify_user_ids: [...notifyUserIds],
        custom_fields: customFields,
      };
    };

    const session = createDraftSession<Required<IssueFormDraft>>({
      userId,
      scope: draftScope,
      getData: readFormDraft,
      isDirty: (data) => isIssueDraftDirty(data, baseValues),
      getMeta: () => (lockUpdatedAt ? { baseUpdatedAt: lockUpdatedAt } : {}),
      onSaved: () => setDraftStatus(statusEl, 'saved'),
      onCleared: () => setDraftStatus(statusEl, 'idle'),
    });
    draftSession = session;
    if (restoredDraft) setDraftStatus(statusEl, 'saved');

    form.addEventListener('input', () => session.schedule());
    form.addEventListener('change', () => session.schedule());
    notifyHost.addEventListener('click', () => session.schedule());

    const discardBtn = container.querySelector<HTMLElement>('#issue-draft-discard-btn');
    if (discardBtn) {
      discardBtn.onclick = async () => {
        await resetToLatestServer();
        toast('Draft discarded and reverted to latest version');
      };
    }

    const assigneePicker = mountPeoplePicker(container.querySelector<HTMLElement>('#form-assignees-host')!, {
      members: meta.members || [],
      selectedIds: selectedAssigneeIds,
      variant: 'assignee',
      onChange: (ids) => {
        selectedAssigneeIds = ids;
        session.schedule();
      },
    });
    const reviewerPicker = mountPeoplePicker(container.querySelector<HTMLElement>('#form-reviewers-host')!, {
      members: meta.members || [],
      selectedIds: selectedReviewerIds,
      variant: 'reviewer',
      onChange: (ids) => {
        selectedReviewerIds = ids;
        session.schedule();
      },
    });

    container.querySelector<HTMLElement>('#top-submit-btn')!.onclick = () => form.requestSubmit();
    container.querySelector<HTMLElement>('#cancel-issue-btn')!.onclick = () => history.back();

    // Template apply
    const tplSel = container.querySelector<HTMLSelectElement>('#form-template-sel');
    if (tplSel) {
      tplSel.onchange = () => {
        const tpl = templates.find((t: ApiData) => String(t.id) === tplSel.value);
        if (!tpl) return;
        if (tpl.issue_type_id) container.querySelector<HTMLSelectElement>('#form-type-sel')!.value = String(tpl.issue_type_id);
        if (tpl.summary_template) container.querySelector<HTMLInputElement>('#issue-summary-in')!.value = tpl.summary_template;
        if (tpl.description_template) descInput.value = tpl.description_template;
        if (tpl.default_priority_id)
          container.querySelector<HTMLSelectElement>('#form-priority-sel')!.value = String(tpl.default_priority_id);
        if (tpl.default_assignee_id) {
          selectedAssigneeIds = [Number(tpl.default_assignee_id)];
          assigneePicker.setSelected(selectedAssigneeIds);
        }
        session.schedule();
        toast(`Applied template "${tpl.name}"`);
      };
    }

    // Status color dot sync
    container.querySelector<HTMLSelectElement>('#form-status-sel')!.onchange = (e: Event) => {
      const opt = (e.target as HTMLSelectElement).selectedOptions.item(0);
      const dot = container.querySelector<HTMLElement>('#status-preview-dot');
      if (dot && opt?.dataset.color) dot.style.background = opt.dataset.color;
    };

    container.querySelector<HTMLSelectElement>('#form-ball-sel')?.addEventListener('change', (e) => {
      // Changing back to the first-shown value cancels the operation, unless that
      // value was itself a deliberate pick restored from a draft.
      ballHolderExplicit = initialValues.ball_holder_explicit || (e.target as HTMLSelectElement).value !== initialValues.ball_holder_id;
    });

    // "Assign to me" and "Take ball" quick buttons
    container.querySelector<HTMLElement>('#assign-me-btn')!.onclick = () => {
      const uid = state.user?.id ? Number(state.user.id) : null;
      if (!uid) return;
      if (!selectedAssigneeIds.includes(uid)) {
        selectedAssigneeIds = [...selectedAssigneeIds, uid];
        assigneePicker.setSelected(selectedAssigneeIds);
        session.schedule();
      }
    };
    container.querySelector<HTMLElement>('#ball-me-btn')!.onclick = () => {
      const sel = container.querySelector<HTMLSelectElement>('#form-ball-sel')!;
      if (state.user?.id) {
        // A non-member (e.g. a space admin) has no option yet; add one so the
        // selection, and the id sent on save, is really theirs.
        if (![...sel.options].some((option) => option.value === String(state.user.id))) {
          const option = container.ownerDocument.createElement('option');
          option.value = String(state.user.id);
          option.textContent = state.user.name || 'Non-member';
          sel.appendChild(option);
        }
        sel.value = String(state.user.id);
        ballHolderExplicit = true;
        session.schedule();
      }
    };

    // Multi-file attachment preview & drag-drop
    const renderPendingFiles = () => {
      const listEl = container.querySelector<HTMLElement>('#attach-file-list');
      if (!listEl) return;
      listEl.innerHTML = pendingFiles
        .map(
          (f: File, idx: number) =>
            `<span class="subtask-badge" style="padding:3px 8px;">${ICONS.paperclip} ${esc(f.name)} <button type="button" data-rm-pf="${idx}" style="border:none;background:none;cursor:pointer;padding:0 2px;color:#888;">×</button></span>`
        )
        .join('');
      listEl.querySelectorAll<HTMLElement>('[data-rm-pf]').forEach((b) => {
        b.onclick = () => {
          pendingFiles.splice(Number(b.dataset.rmPf), 1);
          renderPendingFiles();
        };
      });
    };
    const fileIn = container.querySelector<HTMLInputElement>('#issue-attach-input');
    if (fileIn) {
      fileIn.onchange = () => {
        for (const f of fileIn.files || []) pendingFiles.push(f);
        fileIn.value = '';
        renderPendingFiles();
      };
    }
    const dz = container.querySelector<HTMLElement>('#issue-dropzone');
    if (dz) {
      dz.addEventListener('dragover', (e: DragEvent) => {
        e.preventDefault();
        dz.style.borderColor = 'var(--brand-primary)';
      });
      dz.addEventListener('dragleave', () => {
        dz.style.borderColor = '#bdbdbd';
      });
      dz.addEventListener('drop', (e: DragEvent) => {
        e.preventDefault();
        dz.style.borderColor = '#bdbdbd';
        for (const f of e.dataTransfer?.files || []) pendingFiles.push(f);
        renderPendingFiles();
      });
    }

    // Parent issue interactive picker
    const pickParentBtn = container.querySelector<HTMLElement>('#pick-parent-btn');
    if (pickParentBtn)
      pickParentBtn.onclick = () => {
        const fetchCandidates = async (keyword: string) => {
          const q = new URLSearchParams({ limit: '50', keyword });
          const res = await api(`/api/projects/${encodeURIComponent(projectKey)}/issues?${q.toString()}`);
          return (res.issues || []).filter((it: ApiData) => !existing || (it.id !== existing.id && it.parent_issue_id !== existing.id));
        };
        const candidateRows = (list: ApiData[]) =>
          list
            .map(
              (it: ApiData) => `<div class="dropdown-item" data-pid="${it.id}" data-plbl="${esc(it.issue_key)} ${esc(it.summary)}">
              <strong style="color:var(--link);">${esc(it.issue_key)}</strong>
              <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(it.summary)}</span>
            </div>`
            )
            .join('') || '<div class="dropdown-empty">No matching issues</div>';
        openModal(
          'Select Parent Issue',
          `
          <input class="form-control mb-2" id="parent-search" placeholder="Search by issue key or summary..." autofocus />
          <div style="max-height:320px;overflow-y:auto;border:1px solid #e5e5e5;border-radius:4px;">
            <div class="dropdown-item" data-pid="" data-plbl=""><em>(No parent issue)</em></div>
            <div id="parent-list"><div class="dropdown-empty">Loading...</div></div>
          </div>
        `,
          (box, close) => {
            const listEl = box.querySelector<HTMLElement>('#parent-list')!;
            const bindRows = () => {
              box.querySelectorAll<HTMLElement>('[data-pid]').forEach((el) => {
                el.onclick = () => {
                  selectedParentId = el.dataset.pid!;
                  selectedParentLabel = el.dataset.plbl!;
                  container.querySelector<HTMLInputElement>('#parent-issue-id-in')!.value = selectedParentId;
                  container.querySelector<HTMLElement>('#parent-label-text')!.textContent = selectedParentLabel
                    ? `Parent Issue: ${selectedParentLabel} (Change)`
                    : 'Set Parent Issue';
                  session.schedule();
                  close();
                };
              });
            };
            let latest = '';
            const search = async (keyword: string) => {
              latest = keyword;
              try {
                const list = await fetchCandidates(keyword);
                if (latest !== keyword) return;
                listEl.innerHTML = candidateRows(list);
                bindRows();
              } catch (err) {
                toast((err as Error).message, 'error');
              }
            };
            let timer: ReturnType<typeof setTimeout> | undefined;
            box.querySelector<HTMLInputElement>('#parent-search')!.oninput = (ev: Event) => {
              clearTimeout(timer);
              const keyword = (ev.target as HTMLInputElement).value.trim();
              timer = setTimeout(() => search(keyword), 250);
            };
            bindRows();
            void search('');
          }
        );
      };

    // Related issue quick add
    container.querySelector<HTMLElement>('#add-related-btn')!.onclick = () => {
      const key = prompt(`Enter related issue key (e.g. ${projectKey}-1)`);
      if (key && !relatedIssueKeys.includes(key.trim().toUpperCase())) {
        relatedIssueKeys.push(key.trim().toUpperCase());
        container.querySelector<HTMLElement>('#related-chips')!.innerHTML = relatedIssueKeys
          .map((k) => `<span class="subtask-badge">${esc(k)}</span>`)
          .join('');
        session.schedule();
      }
    };

    // Quick add milestone / category
    container.querySelector<HTMLElement>('#quick-add-ms')!.onclick = async () => {
      const name = prompt('New milestone name');
      if (!name) return;
      const res = await api(`/api/projects/${encodeURIComponent(projectKey)}/milestones`, { method: 'POST', body: { name } });
      meta.milestones.push(res.milestone);
      const sel = container.querySelector<HTMLElement>('#form-ms-sel')!;
      sel.insertAdjacentHTML('beforeend', `<option value="${res.milestone.id}" selected>${esc(res.milestone.name)}</option>`);
      session.schedule();
      toast(`Added milestone "${name}"`);
    };
    const catSel = container.querySelector<HTMLSelectElement>('#form-cat-sel')!;
    const catExtra = container.querySelector<HTMLElement>('#form-cat-extra')!;
    const renderExtraCategories = () => {
      const primaryId = Number(catSel.value) || 0;
      const validIds = new Set<number>(meta.categories.map((c: ApiData) => Number(c.id)));
      extraCategoryIds = extraCategoryIds.filter((id) => id !== primaryId && validIds.has(id));
      catExtra.innerHTML = extraCategoriesHtml(primaryId);
      catExtra.querySelector<HTMLElement>('#form-cat-more')?.addEventListener('click', () => {
        extraCategoriesOpen = true;
        renderExtraCategories();
      });
      catExtra.querySelectorAll<HTMLElement>('[data-cat-remove]').forEach((chip) => {
        chip.onclick = () => {
          extraCategoryIds = extraCategoryIds.filter((id) => id !== Number(chip.dataset.catRemove));
          renderExtraCategories();
          session.schedule();
        };
      });
      const add = catExtra.querySelector<HTMLSelectElement>('#form-cat-add');
      if (add) {
        add.onchange = () => {
          if (!add.value) return;
          extraCategoryIds = [...extraCategoryIds, Number(add.value)];
          renderExtraCategories();
          session.schedule();
        };
      }
    };
    catSel.addEventListener('change', renderExtraCategories);
    renderExtraCategories();
    const timeInputs = [...form.querySelectorAll<HTMLInputElement>('input[type="time"]')];
    const timeToggle = container.querySelector<HTMLButtonElement>('#form-time-toggle')!;
    timeToggle.onclick = () => {
      const show = timeInputs.every((input) => input.hidden);
      for (const input of timeInputs) {
        input.hidden = !show;
        if (!show) input.value = '';
      }
      container.querySelector('#form-dates-row')!.classList.toggle('has-times', show);
      timeToggle.textContent = show ? 'Remove time' : 'Set time';
      session.schedule();
    };
    for (const [dateName, timeName] of [
      ['start_date', 'start_time'],
      ['due_date', 'due_time'],
    ]) {
      const date = form.querySelector<HTMLInputElement>(`input[name="${dateName}"]`)!;
      const time = form.querySelector<HTMLInputElement>(`input[name="${timeName}"]`)!;
      date.addEventListener('change', () => {
        if (!date.value) time.value = '';
      });
    }
    container.querySelector<HTMLElement>('#quick-add-cat')!.onclick = async () => {
      const name = prompt('New category name');
      if (!name) return;
      const res = await api(`/api/projects/${encodeURIComponent(projectKey)}/categories`, { method: 'POST', body: { name } });
      meta.categories.push(res.category);
      catSel.insertAdjacentHTML('beforeend', `<option value="${res.category.id}" selected>${esc(res.category.name)}</option>`);
      renderExtraCategories();
      session.schedule();
      toast(`Added category "${name}"`);
    };

    // Submit form
    form.onsubmit = async (e: SubmitEvent) => {
      e.preventDefault();
      const fd = new FormData(e.target as HTMLFormElement);
      const payload: Record<string, unknown> = Object.fromEntries(fd.entries());
      payload.assignee_ids = assigneePicker.getSelected();
      payload.reviewer_ids = reviewerPicker.getSelected();
      // Omit an untouched holder on edit so the latest holder is kept (including on
      // a conflict overwrite); send a deliberate pick, including clearing it to null
      // or pressing "Take ball" for the value already shown.
      if (existing && !isBallHolderExplicit(asText(payload.ball_holder_id))) delete payload.ball_holder_id;
      else payload.ball_holder_id = payload.ball_holder_id ? Number(payload.ball_holder_id) : null;
      payload.category_ids = withPrimary(Number(payload.category_id) || 0);
      payload.notify_user_ids = [...notifyUserIds];
      payload.custom_fields = takeCustomFieldValues(payload);
      const addRelations = async (issueKey: string) => {
        const failed: string[] = [];
        await Promise.all(
          relatedIssueKeys.map(async (rk) => {
            try {
              await api(`/api/issues/${encodeURIComponent(issueKey)}/relations`, { method: 'POST', body: { related_issue_key: rk } });
            } catch (err) {
              failed.push(`${rk} (${(err as Error).message})`);
            }
          })
        );
        if (failed.length > 0) toast(`Failed to add related issues: ${failed.join(', ')}`, 'error');
      };

      const submitUpdate = async (expectedUpdatedAt?: string): Promise<void> => {
        const body = expectedUpdatedAt ? { ...payload, expected_updated_at: expectedUpdatedAt } : payload;
        try {
          const res = await api(`/api/issues/${encodeURIComponent(existing.issue_key)}`, { method: 'PATCH', body });
          session.dispose();
          await draftStore.clear(userId, draftScope);
          await addRelations(existing.issue_key);
          toast(res.commentId ? `Updated ${existing.issue_key}` : 'No changes');
          navigate(`/view/${existing.issue_key}`);
        } catch (err) {
          if (isConflictError(err)) {
            openConflictModal({
              entityLabel: `Issue ${existing.issue_key}`,
              titleLabel: 'Summary',
              localTitle: asText(payload.summary),
              serverTitle: String(err.current.summary || ''),
              bodyLabel: 'Description',
              localBody: asText(payload.description),
              serverBody: String(err.current.description || ''),
              extraFields: buildConflictFields(payload, err.current),
              serverUpdatedAt: err.current.updated_at,
              serverUpdatedBy: err.current.updated_by_name,
              onReloadLatest: async () => {
                await resetToLatestServer();
                toast('Loaded latest version');
              },
              onOverwrite: async () => {
                await submitUpdate(err.current.updated_at);
              },
            });
            return;
          }
          toast((err as Error).message, 'error');
        }
      };

      if (existing) {
        await submitUpdate(lockUpdatedAt);
        return;
      }

      try {
        const res = await api(`/api/projects/${encodeURIComponent(projectKey)}/issues`, { method: 'POST', body: payload });
        session.dispose();
        await draftStore.clear(userId, draftScope);
        await Promise.all([
          addRelations(res.issue.issue_key),
          ...pendingFiles.map((f) => {
            const up = new FormData();
            up.append('file', f);
            up.append('issue_id', String(res.issue.id));
            return api(`/api/projects/${encodeURIComponent(projectKey)}/files/upload`, { method: 'POST', body: up });
          }),
        ]);
        toast(`Created issue ${res.issue.issue_key}`);
        navigate(`/view/${res.issue.issue_key}`);
      } catch (err) {
        toast((err as Error).message, 'error');
      }
    };
  }

  draw();
}
