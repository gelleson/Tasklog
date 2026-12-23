import '../css/releases.css';
import { api, esc, formatDateShort, formatDateTime, ICONS, state, toast, type ApiData } from '../api.ts';
import { burndownChart, releasePath } from './burndown.ts';
import { openReleaseForm } from './release-form.ts';

function repoPath(r: ApiData) {
  return `https://github.com/${encodeURIComponent(r.owner)}/${encodeURIComponent(r.repo)}`;
}

function source(r: ApiData) {
  return r.repo ? `${esc(r.owner)}/${esc(r.repo)}` : 'Manual';
}

function issueRow(issue: ApiData, plan: ApiData, included?: Set<number>) {
  const href = '/view/' + encodeURIComponent(issue.issue_key);
  const labels: string[] = [];
  if (included) {
    if (included.has(issue.id)) labels.push('Included');
    if (issue.is_closed) labels.push('Now closed');
    else if (issue.milestone_id !== plan.id) labels.push(issue.milestone_name ? `Moved to ${issue.milestone_name}` : 'Removed from milestone');
  } else {
    if (issue.issue_type_name) labels.push(issue.issue_type_name);
    if (issue.planned === false) {
      const early = issue.due && plan.release_due_date && issue.due > plan.release_due_date;
      labels.push(early ? `Early · planned for ${issue.milestone_name}` : 'Unplanned');
    }
  }
  return `<a class="release-issue" href="${href}" data-nav="${href}">
    <span class="release-key">${esc(issue.issue_key)}</span>
    <span class="release-summary">${esc(issue.summary)}</span>
    <span class="release-status">${labels.map((l) => `<span>${esc(l)}</span>`).join('')}
    ${included && issue.is_closed ? '' : esc(issue.status_name || '')}</span>
  </a>`;
}

function issueList(items: ApiData[], plan: ApiData, included?: Set<number>) {
  if (items.length === 0)
    return `<p class="release-message">${included ? 'No open issues.' : 'No issues are linked yet.'}</p>`;
  return items.map((i) => issueRow(i, plan, included)).join('');
}

function changes(data: ApiData) {
  const { release, pulls } = data;
  const sections = new Map<string, string[]>([
    ['Features', []],
    ['Fixes', []],
    ['Other Changes', []],
  ]);
  for (const pull of pulls) {
    const kind = /^(?:feat(?:ure)?\b|機能追加|新機能)/i.test(pull.title)
      ? 'Features'
      : /^(?:fix\b|bugfix\b|修正|不具合)/i.test(pull.title)
        ? 'Fixes'
        : 'Other Changes';
    sections.get(kind)!
      .push(`<a href="${repoPath(release)}/pull/${pull.number}" target="_blank" rel="noopener noreferrer" class="release-pr">
      <strong>#${pull.number}</strong> <span>${esc(pull.title || 'Pull Request')}</span> ${ICONS.externalLink}</a>`);
  }
  return (
    Array.from(sections, ([name, links]) => (links.length ? `<h4>${name} <span>${links.length}</span></h4>${links.join('')}` : '')).join(
      ''
    ) +
    (release.notes
      ? `<details class="release-notes" ${pulls.length ? '' : 'open'}><summary>Release Notes</summary><p>${esc(release.notes)}</p></details>`
      : '')
  );
}

function progress(data: ApiData, current: boolean) {
  const view = current ? data.current : data.snapshot;
  const { milestone, total, remaining, closed, open_issues } = view;
  const range = [milestone.start_date, milestone.release_due_date].map(formatDateShort).join(' - ');
  const missing = remaining - open_issues.length;
  const graph = burndownChart(view, [data.release]);
  const included = new Set<number>(data.issues.map((i: ApiData) => i.id));
  return `<div class="release-heading">
    <div><h3>Milestone ${esc(milestone.name)}</h3>
      ${milestone.start_date && milestone.release_due_date ? `<small>${esc(range)}</small>` : ''}
    </div>
    ${
      data.current
        ? `<div class="release-switch" role="group" aria-label="Snapshot time">
      <button data-at="published" aria-pressed="${!current}">At release</button>
      <button data-at="current" aria-pressed="${current}">Current</button>
    </div>`
        : ''
    }
  </div>
  <div class="release-totals">
    <span><strong>${remaining}</strong> remaining</span>
    <span>${closed} / ${total} closed</span>
    ${graph ? '<small>Daily · UTC</small>' : ''}
  </div>
  ${graph}
  <div class="release-heading release-subhead">
    <h4>${current ? 'Current open issues' : 'Open issues at release'} <span>${remaining}</span></h4>
    ${remaining ? '<small>Current status</small>' : ''}
  </div>
  ${remaining && !open_issues.length ? '' : issueList(open_issues, milestone, included)}
  ${missing > 0 ? `<small>${missing} issue(s) cannot be shown because they were deleted or are inaccessible.</small>` : ''}`;
}

function releaseContent(data: ApiData, canManage: boolean) {
  const { release: r, issues, snapshot } = data;
  const external = r.repo
    ? `<a href="${repoPath(r)}/releases/tag/${encodeURIComponent(r.tag)}" target="_blank" rel="noopener noreferrer">${source(r)} ${ICONS.externalLink}</a>`
    : source(r);
  const coverage =
    r.coverage === 'notes'
      ? 'Displayed from release notes. Right after publishing, comparing tags may take a moment to finish.'
      : r.coverage === 'partial'
        ? 'Some changes or PRs could not be fetched, so the included issues list may be incomplete.'
        : '';
  const content = changes(data);
  return `<div class="card release-overview">
    <div class="release-heading">
      <div><h2>${esc(r.tag)}</h2>
      <div class="release-meta"><span>Published ${esc(formatDateTime(r.published_at))}</span> ${external}</div></div>
      ${canManage ? `<button class="btn btn-sm" data-edit>${ICONS.settings} Settings</button>` : ''}
    </div>
    ${
      snapshot
        ? `<section class="release-progress" aria-label="Milestone progress">${progress(data, false)}</section>`
        : `<p class="release-message">No milestone linked.${canManage ? ' Link one in Settings to view remaining issues at release.' : ''}</p>`
    }
  </div>
  <section class="card release-section">
    <h3>Included Issues <span>${issues.length}</span></h3>
    ${coverage ? `<p class="release-notice">${coverage}</p>` : ''}
    ${issueList(issues, snapshot?.milestone)}
  </section>
  ${content ? `<section class="card release-section"><h3>Changes</h3>${content}</section>` : ''}`;
}

function historyEntry(projectKey: string, row: ApiData, selected: string) {
  return `<a href="${esc(releasePath(projectKey, row.id))}" data-release="${esc(row.id)}" ${row.id === selected ? 'aria-current="page"' : ''}>
    <strong>${esc(row.tag)}</strong>
    <small>${esc(formatDateTime(row.published_at).slice(0, 10))} · ${source(row)}</small>
    ${row.milestone_name ? `<span>${ICONS.flag} ${esc(row.milestone_name)} · ${row.remaining} remaining at release</span>` : '<span>No milestone</span>'}
  </a>`;
}

export async function renderReleases(container: HTMLElement, projectKey: string) {
  const apiPath = '/api/projects/' + encodeURIComponent(projectKey) + '/releases';
  const page = await api(apiPath);
  const list: ApiData[] = page.releases;
  let selected = new URLSearchParams(location.search).get('release') || list[0]?.id;
  const canManage = page.can_manage;
  const guide =
    state.currentProject?.git_enabled && state.projectMeta?.githubRepos?.length
      ? 'Select "Releases" in your GitHub webhook to automatically register published releases.'
      : 'Manually register published versions and their included issues.';
  container.innerHTML = `<div class="release-page">
    <header class="release-heading"><h1>Releases</h1>
    ${canManage ? `<button class="btn btn-primary" data-add>${ICONS.plus} Register Release</button>` : ''}</header>
    ${
      selected
        ? `<div class="release-layout">
      <nav class="card release-history" aria-label="Release history">
        <h2 class="card-header">Release History</h2>
        <div data-versions></div>
        <button class="btn btn-sm" data-more ${page.has_more ? '' : 'hidden'}>Load more</button>
      </nav>
      <div class="release-detail"></div>
    </div>`
        : `<div class="card empty-state"><h2>No releases yet</h2>
      <p>${canManage ? guide : 'Once a Project Admin registers a release, its included issues and milestone progress will appear here.'}</p></div>`
    }
  </div>`;
  const add = container.querySelector<HTMLButtonElement>('[data-add]');
  if (add) add.onclick = () => openReleaseForm(projectKey);
  if (!selected) return;
  const versions = container.querySelector<HTMLElement>('[data-versions]')!;
  const detail = container.querySelector<HTMLElement>('.release-detail')!;
  const more = container.querySelector<HTMLButtonElement>('[data-more]')!;
  function drawList() {
    versions.innerHTML = list.map((row) => historyEntry(projectKey, row, selected)).join('');
    const active = versions.querySelector<HTMLElement>('[aria-current]');
    if (active) {
      if (versions.scrollWidth > versions.clientWidth) versions.scrollLeft = active.offsetLeft;
      if (active.offsetTop < versions.scrollTop || active.offsetTop + active.offsetHeight > versions.scrollTop + versions.clientHeight) {
        versions.scrollTop = active.offsetTop;
      }
    }
  }
  let request = 0;
  async function show(id: string) {
    selected = id;
    const seq = ++request;
    drawList();
    detail.innerHTML = '<p role="status">Loading release...</p>';
    try {
      const data = await api(apiPath + '/' + encodeURIComponent(id));
      if (seq !== request) return;
      if (!list.some((r) => r.id === id)) {
        list.unshift({ ...data.release, milestone_name: data.snapshot?.milestone.name, remaining: data.snapshot?.remaining });
        drawList();
      }
      detail.innerHTML = releaseContent(data, canManage);
      const edit = detail.querySelector<HTMLButtonElement>('[data-edit]');
      if (edit) edit.onclick = () => openReleaseForm(projectKey, data.release);
      const chart = detail.querySelector<HTMLElement>('.release-progress');
      if (chart)
        chart.onclick = (e) => {
          const button = (e.target as Element).closest<HTMLButtonElement>('[data-at]');
          if (!button || button.getAttribute('aria-pressed') === 'true') return;
          chart.innerHTML = progress(data, button.dataset.at === 'current');
          chart.querySelector<HTMLButtonElement>('[aria-pressed=true]')?.focus({ preventScroll: true });
        };
    } catch (err) {
      if (seq !== request) return;
      detail.innerHTML = `<div class="card card-body" role="alert">${esc((err as Error).message)} <button class="btn">Retry</button></div>`;
      detail.querySelector('button')!.onclick = () => void show(id);
    }
  }
  versions.onclick = (e) => {
    const link = (e.target as Element).closest<HTMLAnchorElement>('a[data-release]');
    if (!link || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    const id = link.dataset.release!;
    if (selected !== id) history.pushState({}, '', releasePath(projectKey, id));
    void show(id);
  };
  let offset = list.length;
  more.onclick = async () => {
    more.disabled = true;
    try {
      const next = await api(apiPath + '?offset=' + offset);
      offset += next.releases.length;
      const ids = new Set(list.map((r) => r.id));
      list.push(...next.releases.filter((r: ApiData) => !ids.has(r.id)));
      more.hidden = !next.has_more;
      drawList();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      more.disabled = false;
    }
  };
  await show(selected);
}
