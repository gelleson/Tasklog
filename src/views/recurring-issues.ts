import {
  api,
  asText,
  state,
  esc,
  safeColor,
  toast,
  avatarHtml,
  formatDateTime,
  priorityLabel,
  ICONS,
  optionsHtml,
  type ApiData,
  type ApiError,
} from '../api.ts';
import '../css/recurring.css';

const WEEKDAYS = [
  { value: 0, label: 'Sunday', short: 'Sun' },
  { value: 1, label: 'Monday', short: 'Mon' },
  { value: 2, label: 'Tuesday', short: 'Tue' },
  { value: 3, label: 'Wednesday', short: 'Wed' },
  { value: 4, label: 'Thursday', short: 'Thu' },
  { value: 5, label: 'Friday', short: 'Fri' },
  { value: 6, label: 'Saturday', short: 'Sat' },
] as const;

const COMMON_TIMEZONES = ['Asia/Tokyo', 'UTC', 'America/New_York', 'America/Los_Angeles', 'Europe/London', 'Asia/Singapore'] as const;

const TEMPLATE_TOKENS = ['{{date}}', '{{year}}', '{{month}}', '{{day}}', '{{weekday}}'] as const;

const pad2 = (n: number): string => String(n).padStart(2, '0');

function localDateParts(date: Date, timeZone: string): { year: number; month: number; day: number; weekday: number } {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
  } catch (err) {
    if (!(err instanceof RangeError)) throw err;
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Tokyo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
  }
  let year = date.getUTCFullYear();
  let month = date.getUTCMonth() + 1;
  let day = date.getUTCDate();
  for (const p of parts) {
    if (p.type === 'year') year = Number(p.value);
    else if (p.type === 'month') month = Number(p.value);
    else if (p.type === 'day') day = Number(p.value);
  }
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return { year, month, day, weekday };
}

function previewSummaryTemplate(template: string, timeZone: string): string {
  const loc = localDateParts(new Date(), timeZone);
  const map: Record<string, string> = {
    date: `${loc.year}-${pad2(loc.month)}-${pad2(loc.day)}`,
    year: String(loc.year),
    month: pad2(loc.month),
    day: pad2(loc.day),
    weekday: WEEKDAYS[loc.weekday].short,
  };
  return template.replace(/\{\{\s*(date|year|month|day|weekday)\s*\}\}/g, (_, key: string) => map[key]);
}

function previewDueDate(timeZone: string, offsetRaw: string): string {
  const trimmed = offsetRaw.trim();
  if (!trimmed) return '';
  const offset = Number(trimmed);
  if (!Number.isInteger(offset) || offset < 0 || offset > 365) return '';
  const loc = localDateParts(new Date(), timeZone);
  const d = new Date(Date.UTC(loc.year, loc.month - 1, loc.day + offset));
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function formatScheduleLabel(rule: ApiData): string {
  const hour = `${pad2(Number(rule.run_hour) || 0)}:00`;
  const interval = Number(rule.interval_value) || 1;
  const tz = String(rule.timezone || 'Asia/Tokyo');
  if (rule.frequency === 'daily') {
    const unit = interval === 1 ? 'Daily' : `Every ${interval} days`;
    return `${unit} ${hour} (${tz})`;
  }
  if (rule.frequency === 'weekly') {
    const dow = WEEKDAYS[Number(rule.day_of_week) || 0]?.short ?? 'Mon';
    const unit = interval === 1 ? `Weekly ${dow}` : `Every ${interval} weeks ${dow}`;
    return `${unit} ${hour} (${tz})`;
  }
  const dom = Number(rule.day_of_month) || 1;
  const unit = interval === 1 ? `Monthly day ${dom}` : `Every ${interval} months day ${dom}`;
  return `${unit} ${hour} (${tz})`;
}

function intervalUnitLabel(frequency: string): string {
  if (frequency === 'daily') return 'day(s)';
  if (frequency === 'weekly') return 'week(s)';
  return 'month(s)';
}

export async function renderRecurringIssuesPanel(container: HTMLElement, projectKey: string, meta: ApiData): Promise<void> {
  let rules: ApiData[] = [];
  let editingId: number | null = null;
  const basePath = `/api/projects/${encodeURIComponent(projectKey)}/recurring-issues`;

  async function refresh(): Promise<void> {
    const res = await api(basePath);
    rules = res.rules || [];
    draw();
  }

  function currentEditingRule(): ApiData | null {
    if (editingId === null) return null;
    return rules.find((r) => r.id === editingId) ?? null;
  }

  function draw(): void {
    const editing = currentEditingRule();
    const freq = editing?.frequency || 'weekly';
    const intervalVal = editing?.interval_value ?? 1;
    const dowVal = editing?.day_of_week ?? 1;
    const domVal = editing?.day_of_month ?? 1;
    const runHourVal = editing?.run_hour ?? 9;
    const tzVal = editing?.timezone || 'Asia/Tokyo';
    const dueOffsetVal = editing?.due_offset_days ?? '';
    const summaryVal = editing?.summary_template || '';
    const descVal = editing?.description_template || '';
    const priorityVal = editing?.priority_id ?? 3;
    const activeChecked = editing ? editing.active !== 0 : true;
    const tzList = COMMON_TIMEZONES.includes(tzVal as (typeof COMMON_TIMEZONES)[number])
      ? [...COMMON_TIMEZONES]
      : [tzVal, ...COMMON_TIMEZONES];

    const hourOptions = Array.from(
      { length: 24 },
      (_, h) => `<option value="${h}" ${h === Number(runHourVal) ? 'selected' : ''}>${pad2(h)}:00</option>`
    ).join('');
    const domOptions = Array.from({ length: 31 }, (_, i) => {
      const d = i + 1;
      return `<option value="${d}" ${d === Number(domVal) ? 'selected' : ''}>Day ${d}</option>`;
    }).join('');
    const dowOptions = WEEKDAYS.map(
      (w) => `<option value="${w.value}" ${w.value === Number(dowVal) ? 'selected' : ''}>${w.label}</option>`
    ).join('');

    container.innerHTML = `
      <div class="recurring-panel">
        <div class="recurring-header">
          <div>
            <h2>Recurring Issues (${rules.length})</h2>
            <p class="text-sm text-muted" style="margin:0;">
              Cloudflare Cron Triggers run at the top of every hour to automatically create issues from rules that are due.
            </p>
          </div>
        </div>

        <form id="recurring-rule-form" class="card recurring-form-card ${editing ? 'is-editing' : ''}">
          <div class="card-header recurring-form-header">
            <span>${editing ? `${ICONS.edit} Edit rule: ${esc(editing.name)}` : `${ICONS.plus} Add recurring rule`}</span>
            ${editing ? '<button type="button" class="btn btn-xs" id="recurring-cancel-edit">Back to new rule</button>' : ''}
          </div>
          <div class="card-body">
            <div class="recurring-grid-wide">
              <div class="recurring-field">
                <label for="rec-name">Rule Name <span style="color:#d9383a;">*</span></label>
                <input class="form-control" id="rec-name" name="name" required maxlength="120" value="${esc(editing?.name || '')}" placeholder="e.g., Weekly status report" />
              </div>
              <div class="recurring-field">
                <label for="rec-tz">Timezone</label>
                <select class="form-control" id="rec-tz" name="timezone">
                  ${tzList.map((z) => `<option value="${esc(z)}" ${z === tzVal ? 'selected' : ''}>${esc(z)}</option>`).join('')}
                </select>
              </div>
            </div>

            <div class="recurring-grid">
              <div class="recurring-field">
                <label for="rec-freq">Frequency</label>
                <select class="form-control" id="rec-freq" name="frequency">
                  <option value="daily" ${freq === 'daily' ? 'selected' : ''}>Daily</option>
                  <option value="weekly" ${freq === 'weekly' ? 'selected' : ''}>Weekly</option>
                  <option value="monthly" ${freq === 'monthly' ? 'selected' : ''}>Monthly</option>
                </select>
              </div>
              <div class="recurring-field">
                <label for="rec-interval">Interval</label>
                <div class="recurring-interval-row">
                  <input class="form-control" id="rec-interval" name="interval_value" type="number" min="1" max="52" required value="${esc(intervalVal)}" />
                  <span class="text-xs text-muted" id="rec-interval-unit">${intervalUnitLabel(freq)}</span>
                </div>
              </div>
              <div class="recurring-field" id="rec-dow-wrap" style="${freq === 'weekly' ? '' : 'display:none;'}">
                <label for="rec-dow">Day of Week</label>
                <select class="form-control" id="rec-dow" name="day_of_week">${dowOptions}</select>
              </div>
              <div class="recurring-field" id="rec-dom-wrap" style="${freq === 'monthly' ? '' : 'display:none;'}">
                <label for="rec-dom">Day of Month</label>
                <select class="form-control" id="rec-dom" name="day_of_month">${domOptions}</select>
              </div>
              <div class="recurring-field">
                <label for="rec-hour">Run Hour</label>
                <select class="form-control" id="rec-hour" name="run_hour">${hourOptions}</select>
              </div>
              <div class="recurring-field">
                <label for="rec-due-offset">Due Date (N days after run)</label>
                <input class="form-control" id="rec-due-offset" name="due_offset_days" type="number" min="0" max="365" value="${esc(dueOffsetVal)}" placeholder="Unset" />
              </div>
            </div>

            <div class="form-group mb-2">
              <label class="form-label" for="rec-summary">Summary Template <span style="color:#d9383a;">*</span></label>
              <input class="form-control" id="rec-summary" name="summary_template" required maxlength="255" value="${esc(summaryVal)}" placeholder="e.g., [Weekly] {{date}} ({{weekday}}) Progress check" />
              <div class="recurring-token-bar">
                <span class="text-xs text-muted">Insert variable:</span>
                ${TEMPLATE_TOKENS.map((tok) => `<button type="button" class="recurring-token-chip" data-insert-token="${tok}">${tok}</button>`).join('')}
              </div>
              <div class="recurring-preview-box">
                <span class="recurring-preview-label">Preview:</span>
                <span class="recurring-preview-value" id="rec-summary-preview"></span>
                <span class="recurring-preview-due" id="rec-due-preview"></span>
              </div>
            </div>

            <div class="form-group mb-2">
              <label class="form-label" for="rec-desc">Description Template (Markdown supported)</label>
              <textarea class="form-control" id="rec-desc" name="description_template" style="min-height:90px;" placeholder="Add a checklist or standard notes (variables such as {{date}} are supported)">${esc(descVal)}</textarea>
            </div>

            <div class="recurring-grid">
              <div class="recurring-field">
                <label for="rec-type">Issue Type</label>
                <select class="form-control" id="rec-type" name="issue_type_id">
                  <option value="">Default (first issue type)</option>
                  ${optionsHtml(meta.issueTypes || [], editing?.issue_type_id ?? '')}
                </select>
              </div>
              <div class="recurring-field">
                <label for="rec-priority">Priority</label>
                <select class="form-control" id="rec-priority" name="priority_id">
                  ${state.priorities.map((pr) => `<option value="${pr.id}" ${pr.id === Number(priorityVal) ? 'selected' : ''}>${esc(pr.name)}</option>`).join('')}
                </select>
              </div>
              <div class="recurring-field">
                <label for="rec-assignee">Assignee</label>
                <select class="form-control" id="rec-assignee" name="assignee_id">
                  <option value="">Unassigned</option>
                  ${optionsHtml(meta.members || [], editing?.assignee_id ?? '')}
                </select>
              </div>
              <div class="recurring-field">
                <label for="rec-category">Category</label>
                <select class="form-control" id="rec-category" name="category_id">
                  <option value="">Unset</option>
                  ${optionsHtml(meta.categories || [], editing?.category_id ?? '')}
                </select>
              </div>
              <div class="recurring-field">
                <label for="rec-milestone">Milestone</label>
                <select class="form-control" id="rec-milestone" name="milestone_id">
                  <option value="">Unset</option>
                  ${optionsHtml(meta.milestones || [], editing?.milestone_id ?? '')}
                </select>
              </div>
            </div>

            <div class="recurring-form-actions">
              <label class="text-xs flex items-center gap-1" style="margin-right:auto;cursor:pointer;">
                <input type="checkbox" name="active" ${activeChecked ? 'checked' : ''} /> Active
              </label>
              ${editing ? '<button type="button" class="btn btn-sm" id="recurring-cancel-btn">Cancel</button>' : ''}
              <button type="submit" class="btn btn-primary btn-sm">${editing ? 'Save Changes' : 'Add Rule'}</button>
            </div>
          </div>
        </form>

        ${
          rules.length > 0
            ? `<table class="data-table recurring-table">
                <thead>
                  <tr>
                    <th>Rule / Schedule</th>
                    <th style="width:160px;">Next Run</th>
                    <th style="width:155px;">Last Created</th>
                    <th style="width:220px;">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  ${rules
                    .map(
                      (r) => `
                    <tr>
                      <td>
                        <div class="recurring-rule-title">
                          <span class="recurring-status-badge ${r.active ? 'active' : 'paused'}">${r.active ? 'Active' : 'Paused'}</span>
                          <span>${esc(r.name)}</span>
                        </div>
                        <div class="text-xs text-muted" style="margin-top:2px;">${esc(r.summary_template)}</div>
                        <div class="recurring-meta-row">
                          <span class="recurring-schedule-text">${ICONS.clock} ${esc(formatScheduleLabel(r))}</span>
                          ${r.due_offset_days !== null && r.due_offset_days !== undefined ? `<span class="recurring-due-tag">Due +${esc(r.due_offset_days)}d</span>` : ''}
                          ${r.issue_type_name ? `<span class="pill pill-type" style="background:${safeColor(r.issue_type_color, '#1C7ED6')}">${esc(r.issue_type_name)}</span>` : ''}
                          <span class="text-xs text-muted">Priority: ${esc(priorityLabel(Number(r.priority_id) || 3))}</span>
                          ${r.assignee_name ? `<span class="flex items-center gap-1 text-xs">${avatarHtml(r.assignee_name, r.assignee_color || '#4655C4', 'avatar-xs')} ${esc(r.assignee_name)}</span>` : ''}
                        </div>
                      </td>
                      <td class="text-xs">${r.active ? esc(formatDateTime(r.next_run_at)) : '<span class="text-muted">Paused</span>'}</td>
                      <td class="text-xs">
                        ${
                          r.last_issue_key
                            ? `<div><a href="/view/${esc(r.last_issue_key)}" data-nav="/view/${esc(r.last_issue_key)}"><strong>${esc(r.last_issue_key)}</strong></a></div><div class="text-muted">${esc(formatDateTime(r.last_run_at))}</div>`
                            : '<span class="text-muted">Never run</span>'
                        }
                      </td>
                      <td>
                        <div class="recurring-actions">
                          <button type="button" class="btn btn-xs" data-rec-run="${r.id}">${ICONS.send} Run Now</button>
                          <button type="button" class="btn btn-xs" data-rec-edit="${r.id}">Edit</button>
                          <button type="button" class="btn btn-xs" data-rec-toggle="${r.id}" data-rec-active="${r.active ? '1' : '0'}">${r.active ? 'Pause' : 'Resume'}</button>
                          <button type="button" class="btn btn-xs recurring-danger-btn" data-rec-del="${r.id}">Delete</button>
                        </div>
                      </td>
                    </tr>
                  `
                    )
                    .join('')}
                </tbody>
              </table>`
            : '<div class="card"><div class="empty-state">No recurring issues yet. Create your first rule using the form above.</div></div>'
        }
      </div>
    `;

    bindEvents();
  }

  function bindEvents(): void {
    const form = container.querySelector<HTMLFormElement>('#recurring-rule-form');
    if (!form) return;

    const freqSel = form.querySelector<HTMLSelectElement>('#rec-freq')!;
    const dowWrap = form.querySelector<HTMLElement>('#rec-dow-wrap')!;
    const domWrap = form.querySelector<HTMLElement>('#rec-dom-wrap')!;
    const unitEl = form.querySelector<HTMLElement>('#rec-interval-unit')!;
    const summaryInput = form.querySelector<HTMLInputElement>('#rec-summary')!;
    const tzSel = form.querySelector<HTMLSelectElement>('#rec-tz')!;
    const dueOffsetInput = form.querySelector<HTMLInputElement>('#rec-due-offset')!;
    const summaryPreview = form.querySelector<HTMLElement>('#rec-summary-preview')!;
    const duePreview = form.querySelector<HTMLElement>('#rec-due-preview')!;

    const updatePreview = () => {
      const tz = tzSel.value || 'Asia/Tokyo';
      const raw = summaryInput.value.trim();
      summaryPreview.textContent = raw ? previewSummaryTemplate(raw, tz) : '(Enter a summary template to see a preview)';
      const due = previewDueDate(tz, dueOffsetInput.value);
      duePreview.textContent = due ? `Due Date: ${due}` : '';
    };

    const syncFrequency = () => {
      const f = freqSel.value;
      dowWrap.style.display = f === 'weekly' ? '' : 'none';
      domWrap.style.display = f === 'monthly' ? '' : 'none';
      unitEl.textContent = intervalUnitLabel(f);
    };

    freqSel.onchange = syncFrequency;
    summaryInput.oninput = updatePreview;
    tzSel.onchange = updatePreview;
    dueOffsetInput.oninput = updatePreview;
    updatePreview();

    form.querySelectorAll<HTMLButtonElement>('[data-insert-token]').forEach((btn) => {
      btn.onclick = () => {
        const token = btn.dataset.insertToken || '';
        const start = summaryInput.selectionStart ?? summaryInput.value.length;
        const end = summaryInput.selectionEnd ?? summaryInput.value.length;
        summaryInput.value = `${summaryInput.value.slice(0, start)}${token}${summaryInput.value.slice(end)}`;
        summaryInput.focus();
        summaryInput.setSelectionRange(start + token.length, start + token.length);
        updatePreview();
      };
    });

    const cancelEdit = () => {
      editingId = null;
      draw();
    };
    const cancelBtn = form.querySelector<HTMLButtonElement>('#recurring-cancel-btn');
    if (cancelBtn) cancelBtn.onclick = cancelEdit;
    const cancelHeaderBtn = form.querySelector<HTMLButtonElement>('#recurring-cancel-edit');
    if (cancelHeaderBtn) cancelHeaderBtn.onclick = cancelEdit;

    form.onsubmit = async (e: SubmitEvent) => {
      e.preventDefault();
      const fd = new FormData(form);
      const frequency = asText(fd.get('frequency')) || 'weekly';
      const dueRaw = asText(fd.get('due_offset_days')).trim();
      const payload: Record<string, unknown> = {
        name: asText(fd.get('name')).trim(),
        summary_template: asText(fd.get('summary_template')).trim(),
        description_template: asText(fd.get('description_template')),
        frequency,
        interval_value: Number(fd.get('interval_value') || 1),
        day_of_week: frequency === 'weekly' ? Number(fd.get('day_of_week') || 0) : null,
        day_of_month: frequency === 'monthly' ? Number(fd.get('day_of_month') || 1) : null,
        run_hour: Number(fd.get('run_hour') || 9),
        timezone: asText(fd.get('timezone')) || 'Asia/Tokyo',
        due_offset_days: dueRaw === '' ? null : Number(dueRaw),
        issue_type_id: fd.get('issue_type_id') ? Number(fd.get('issue_type_id')) : null,
        priority_id: Number(fd.get('priority_id') || 3),
        assignee_id: fd.get('assignee_id') ? Number(fd.get('assignee_id')) : null,
        category_id: fd.get('category_id') ? Number(fd.get('category_id')) : null,
        milestone_id: fd.get('milestone_id') ? Number(fd.get('milestone_id')) : null,
        active: (form.elements.namedItem('active') as HTMLInputElement).checked,
      };
      try {
        if (editingId !== null) {
          await api(`${basePath}/${editingId}`, { method: 'PATCH', body: payload });
          toast('Recurring rule updated');
          editingId = null;
        } else {
          await api(basePath, { method: 'POST', body: payload });
          toast('Recurring rule added');
        }
        await refresh();
      } catch (err) {
        toast((err as ApiError).message, 'error');
      }
    };

    container.querySelectorAll<HTMLButtonElement>('[data-rec-edit]').forEach((btn) => {
      btn.onclick = () => {
        editingId = Number(btn.dataset.recEdit);
        draw();
        container.querySelector('#recurring-rule-form')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      };
    });

    container.querySelectorAll<HTMLButtonElement>('[data-rec-toggle]').forEach((btn) => {
      btn.onclick = async () => {
        const id = Number(btn.dataset.recToggle);
        const nextActive = btn.dataset.recActive !== '1';
        try {
          await api(`${basePath}/${id}`, { method: 'PATCH', body: { active: nextActive } });
          toast(nextActive ? 'Rule enabled' : 'Rule paused');
          await refresh();
        } catch (err) {
          toast((err as ApiError).message, 'error');
        }
      };
    });

    container.querySelectorAll<HTMLButtonElement>('[data-rec-run]').forEach((btn) => {
      btn.onclick = async () => {
        const id = Number(btn.dataset.recRun);
        btn.disabled = true;
        try {
          const res = await api(`${basePath}/${id}/run`, { method: 'POST' });
          toast(`Created ${res.issue.issue_key}`);
          await refresh();
        } catch (err) {
          btn.disabled = false;
          toast((err as ApiError).message, 'error');
        }
      };
    });

    container.querySelectorAll<HTMLButtonElement>('[data-rec-del]').forEach((btn) => {
      btn.onclick = async () => {
        const id = Number(btn.dataset.recDel);
        if (!confirm('Delete this recurring rule?')) return;
        try {
          await api(`${basePath}/${id}`, { method: 'DELETE' });
          if (editingId === id) editingId = null;
          toast('Rule deleted');
          await refresh();
        } catch (err) {
          toast((err as ApiError).message, 'error');
        }
      };
    });
  }

  await refresh();
}
