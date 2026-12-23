import { api, bindStarButtons, esc, formatDateShort, ICONS, openAiDrawer, safeColor, type ApiData } from '../api.ts';
import { bindSharedCropRetries, sharedCropImages } from '../diagrams/shared-crop-images.ts';
import { burndownChart, releasePath } from './burndown.ts';
import { ACT_FILTER_LABELS, bindActivityFilterMenu, renderActivityList, startFeedVisit } from './dashboard.ts';

function homeChart(data: ApiData, projectKey: string, selected: string) {
  const chart = data.burndown;
  const milestoneId = Number(selected || chart?.milestone.id);
  const choices = data.milestoneStats.filter((m: ApiData) => m.start_date && m.release_due_date && m.start_date <= m.release_due_date);
  const releases = (data.releases ?? []).filter((r: ApiData) => r.milestone_id === milestoneId);
  const picker = choices.length
    ? `<select class="form-control" id="home-burndown-plan" aria-label="Burndown milestone">
    <option value="">Auto-select active milestone</option>
    ${choices.map((m: ApiData) => `<option value="${m.id}" ${milestoneId === m.id ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}
  </select>`
    : '';
  const history = releases
    .map((r: ApiData) => {
      const href = esc(releasePath(projectKey, r.id));
      return `<a href="${href}" data-nav="${href}" class="flex items-center justify-between gap-2 text-xs" style="padding:8px 0;border-top:1px solid var(--border-light);overflow-wrap:anywhere">
      <strong>${ICONS.package} ${esc(r.tag)}</strong> <span>${esc(formatDateShort(r.published_at))} · ${r.remaining} remaining at release ${ICONS.chevronRight}</span></a>`;
    })
    .join('');
  const graph = chart
    ? `<div class="text-xs text-muted mt-2 flex justify-between"><span><strong>${chart.remaining}</strong> remaining</span><span>${chart.closed} / ${chart.total} closed</span></div>
    ${burndownChart(chart, releases, true)}${releases.length ? '<div class="text-xs text-muted">Release dates and daily remaining counts (UTC)</div>' : ''}`
    : '<p class="text-xs text-muted mt-2">Select a milestone with a start date, release due date, and issues to view progress.</p>';
  return picker + graph + history;
}

export async function renderProjectHome(container: HTMLElement, projectKey: string) {
  let activityFilter = 'all';
  let milestoneId = new URLSearchParams(location.search).get('milestoneId') ?? '';
  let request = 0;
  const newSince = startFeedVisit(`project:${projectKey}`);

  async function load() {
    const seq = ++request;
    const query = new URLSearchParams({ activityFilter });
    if (milestoneId) query.set('milestoneId', milestoneId);
    const data = await api(`/api/projects/${encodeURIComponent(projectKey)}/home?${query}`);
    if (seq !== request) return;
    const totalIssues = data.statusStats.reduce((sum: number, s: ApiData) => sum + Number(s.count || 0), 0);
    const closedIssues = data.statusStats
      .filter((s: ApiData) => s.is_closed)
      .reduce((sum: number, s: ApiData) => sum + Number(s.count || 0), 0);
    const closedPct = totalIssues > 0 ? Math.round((closedIssues / totalIssues) * 100) : 0;

    const stackedBar = totalIssues
      ? data.statusStats
          .filter((s: ApiData) => s.count > 0)
          .map(
            (s: ApiData) =>
              `<div style="width:${(s.count / totalIssues) * 100}%;background:${esc(s.color)}" title="${esc(s.name)}: ${s.count}"></div>`
          )
          .join('')
      : '';

    const statusGrid = data.statusStats
      .map(
        (s: ApiData) => `
        <a href="/projects/${esc(projectKey)}/issues?statusId=${s.id}" data-nav="/projects/${esc(projectKey)}/issues?statusId=${s.id}" class="status-stat-item">
          <span class="status-stat-name" title="${esc(s.name)}">${esc(s.name)}</span>
          <span class="status-stat-pill" style="--pill:${safeColor(s.color, '#3E63DD')}">${s.count}</span>
        </a>
      `
      )
      .join('');

    const milestoneList = data.milestoneStats.length
      ? data.milestoneStats
          .map((m: ApiData) => {
            const pct = m.total_count > 0 ? Math.round((m.closed_count / m.total_count) * 100) : 0;
            return `
              <div style="padding:12px 16px;border-bottom:1px solid #ececec;">
                <div class="flex justify-between items-center">
                  <a href="/projects/${esc(projectKey)}/issues?milestoneId=${m.id}" data-nav="/projects/${esc(projectKey)}/issues?milestoneId=${m.id}" style="font-weight:700;font-size:13px;">${esc(m.name)}</a>
                  <span class="text-xs text-muted">${pct}% closed</span>
                </div>
                ${m.release_due_date ? `<div class="text-xs text-muted mt-2">Due Date: ${esc(formatDateShort(m.release_due_date))}</div>` : ''}
              </div>
            `;
          })
          .join('')
      : '<div style="padding:16px;" class="text-sm text-muted">No milestones yet.</div>';

    const catRow = (categoryId: string | number, name: string, closed: number, total: number) => `
      <div class="flex justify-between items-center" style="padding:9px 16px;border-bottom:1px solid #ececec;">
        <a href="/projects/${esc(projectKey)}/issues?categoryId=${categoryId}" data-nav="/projects/${esc(projectKey)}/issues?categoryId=${categoryId}" style="font-weight:600;">${esc(name)}</a>
        <span class="text-xs text-muted">${closed || 0} / ${total || 0} closed</span>
      </div>
    `;
    const catList =
      (data.categoryStats.length
        ? data.categoryStats.map((c: ApiData) => catRow(c.id, c.name, c.closed_count, c.total_count)).join('')
        : '<div style="padding:16px;" class="text-sm text-muted">No categories yet.</div>') +
      (data.uncategorized.total_count > 0 ? catRow('none', 'Unset', data.uncategorized.closed_count, data.uncategorized.total_count) : '');

    container.innerHTML = `
      <div class="project-home-grid">
        <!-- Left Main Stream -->
        <div>
          <div class="bl-section-head">
            <div class="flex items-center gap-2">
              <strong style="font-size:14px;">Project Home</strong>
              <span class="text-muted">:</span>
              <span style="font-size:13px;font-weight:600;color:#444;">Recent Updates</span>
            </div>
            <div class="flex items-center gap-2" style="position:relative;">
              <span class="text-xs text-muted">Filter: ${esc(ACT_FILTER_LABELS[activityFilter] || 'All')}</span>
              <button type="button" class="btn-pill" id="ph-act-filter-btn">${ICONS.sliders} Display Settings</button>
            </div>
          </div>

          ${sharedCropImages(data.diagram_crops)}

          <div class="ai-suggest-box">
            <div class="ai-suggest-title">
              <span style="color:var(--ai-purple);">${ICONS.sparkle}</span>
              <span>Ask the AI Assistant</span>
            </div>
            <button type="button" class="ai-suggest-link" data-ai-q="Give me an overview of this project">→ Give me an overview of this project</button>
            <button type="button" class="ai-suggest-link" data-ai-q="Analyze current project progress and overdue issues">→ Tell me about current project progress</button>
          </div>

          <div class="card">
            ${renderActivityList(data.activities, newSince)}
          </div>
        </div>

        <!-- Right Sidebar Widgets -->
        <div class="flex" style="flex-direction:column;gap:20px;">
          <section>
            <div class="bl-section-head">
              <strong style="font-size:14px;">Status</strong>
            </div>
            <div class="card card-body" style="padding:14px 16px;">
              <div class="status-stacked-bar">${stackedBar}</div>
              <div style="text-align:right;font-size:12px;color:#555;margin-bottom:6px;">${closedPct}% closed</div>
              <div class="status-pill-grid">${statusGrid}</div>
            </div>
          </section>

          ${
            data.project.chart_enabled
              ? `<section>
            <div class="bl-section-head">
              <strong style="font-size:14px;">Burndown Chart</strong>
            </div>
            <div class="card card-body" style="padding:12px 14px;">
              ${homeChart(data, projectKey, milestoneId)}
            </div>
          </section>`
              : ''
          }

          <section>
            <div class="bl-section-head">
              <strong style="font-size:14px;">Milestone</strong>
              <div class="flex gap-1">
                ${data.project.chart_enabled ? `<a href="/projects/${esc(projectKey)}/gantt" data-nav="/projects/${esc(projectKey)}/gantt" class="btn-circle" title="View Gantt Chart">${ICONS.gantt}</a>` : ''}
                <a href="/projects/${esc(projectKey)}/settings?tab=milestones" data-nav="/projects/${esc(projectKey)}/settings?tab=milestones" class="btn-circle" data-needs="member" title="Edit Milestones">${ICONS.edit}</a>
              </div>
            </div>
            <div class="card">${milestoneList}</div>
          </section>

          <section>
            <div class="bl-section-head">
              <strong style="font-size:14px;">Category</strong>
              <a href="/projects/${esc(projectKey)}/settings?tab=categories" data-nav="/projects/${esc(projectKey)}/settings?tab=categories" class="btn-circle" data-needs="member" title="Edit Categories">${ICONS.edit}</a>
            </div>
            <div class="card">${catList}</div>
          </section>
        </div>
      </div>
    `;

    const picker = container.querySelector<HTMLSelectElement>('#home-burndown-plan');
    if (picker)
      picker.onchange = () => {
        milestoneId = picker.value;
        void load();
      };
    bindSharedCropRetries(container);
    bindActivityFilterMenu(container.querySelector<HTMLElement>('#ph-act-filter-btn')!, activityFilter, (next) => {
      activityFilter = next;
      void load();
    });

    // AI quick prompts
    container.querySelectorAll<HTMLElement>('[data-ai-q]').forEach((btn) => {
      btn.onclick = () => void openAiDrawer(btn.dataset.aiQ);
    });

    bindStarButtons(container);
  }

  await load();
}
