import { BUILD } from '../spec/build.ts';
import type { UpdateJob } from '../spec/updates.ts';
import { api, copyText, esc, state } from './api.ts';

const settings = '/org?section=updates';
const endpoint = '/api/org/updates';
// A route may replace its sidebar while the once-per-version claim is still in flight.
let pendingNotice: { key: string; claim: Promise<unknown> } | undefined;
function addExpandButton(row: HTMLElement) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'update-expand';
  button.setAttribute('aria-label', 'Show available update');
  button.title = 'Show available update';
  button.textContent = '↑';
  button.onclick = () => document.getElementById('sidebar-collapse-btn')?.click();
  row.append(button);
}
const labels = {
  queued: 'Queued',
  checking: 'Preparing',
  switching: 'Applying',
  verifying: 'Verifying',
  unknown: 'Checking',
  done: 'Updated',
  failed: 'Update failed',
  restored: 'Rolled back',
};
const reasons: Record<string, string> = {
  install: 'The registered environment does not match the running version.',
  expired: 'The check window has expired. Please wait for the next check.',
  manual: 'Please update to this version manually.',
  check: 'Could not verify the release artifact or deployment target.',
  timeout: 'The update did not finish in time. Please verify the deployment target and history.',
  offline: 'Could not confirm that the dedicated updater Worker is running.',
  permission: 'Could not verify the request window or execution permissions.',
  migrate: 'Could not complete the database migration. Please check D1 status and the deployment target.',
  verify: 'Post-update verification failed.',
  blocked: 'This candidate cannot be retried. Please check the update history.',
};
interface Snapshot {
  build: typeof BUILD;
  history: UpdateJob[];
  candidate: { id: string; version: string; seen: boolean } | null;
  checkedAt: number | null;
  reason: string | null;
}
function versionText(build: typeof BUILD | null) {
  return build ? `v${build.version} · ${build.buildId} (${build.distribution})` : 'Unknown';
}
export function versionMenu() {
  return `<div class="dropdown-divider"></div>
    <button type="button" class="dropdown-item version-copy" title="Copy version info">
      Tasklog v${esc(BUILD.version)} · ${esc(BUILD.buildId.slice(0, 7))} <span>Copy</span>
    </button>
    ${state.canUpdate ? `<a class="dropdown-item" href="${settings}" data-nav="${settings}">Version and Updates</a>` : ''}`;
}

export function bindVersionMenu(menu: HTMLElement) {
  menu.querySelector<HTMLButtonElement>('.version-copy')!.onclick = () => {
    void copyText(`Tasklog\nClient ${versionText(BUILD)}\nServer ${versionText(state.serverBuild)}`, 'Version info copied');
  };
  void api('/api/health')
    .then(({ build }) => {
      if (!build) return;
      state.serverBuild = build;
      const version = document.querySelector('#sidebar-version > :is(a, span):first-child');
      if (version) version.textContent = 'v' + build.version;
      if (build.buildId !== BUILD.buildId && menu.isConnected) {
        const hint = document.createElement('div');
        hint.className = 'version-hint';
        hint.textContent = `The server is running v${build.version}. Save your work and reload the page.`;
        menu.querySelector('.version-copy')?.after(hint);
      }
    })
    .catch(() => {
      menu.querySelector('.version-copy')?.setAttribute('title', 'Could not check the latest server version. Copying the last known version info.');
    });
}

function details({ history, candidate, checkedAt, reason, build }: Snapshot) {
  const when = (seconds: number) => new Date(seconds * 1000).toLocaleString('en-US');
  const notes = candidate
    ? `<p><a target="_blank" rel="noopener noreferrer" href="https://github.com/natsumeaurlia/Tasklog/releases/tag/v${esc(candidate.version)}">Release notes for v${esc(candidate.version)}</a></p>`
    : '';
  return `<section class="card update-details">
    <h2>Version and Updates</h2>
    <p>Running: ${esc(versionText(build))}</p>
    <p>Last checked: ${checkedAt ? when(checkedAt) : 'Never'}</p>
    <p>Updates apply to all projects in this environment. You can close this page and the update will continue in the background.</p>
    ${notes}${reason ? `<p>${esc(reasons[reason] ?? 'Could not check.')}</p>` : ''}
    <div data-action aria-live="polite"></div>
    <h3>Update History</h3>${history.map((job) => `<p>${when(job.created_at)} v${esc(job.target_version)} ${esc(labels[job.status])} ${esc(reasons[job.reason ?? ''] ?? '')}</p>`).join('') || 'No history yet'}
  </section>`;
}

export function showUpdates(root: HTMLElement, full = false) {
  const viewer = state.user?.id;
  let watching: string | undefined;
  let polls = 0;
  function paintVersion() {
    const version = esc('v' + (state.serverBuild?.version ?? BUILD.version));
    root.innerHTML = state.canUpdate
      ? `<a href="${settings}" data-nav="${settings}" title="Version and Updates">${version}</a>`
      : `<span>${version}</span>`;
  }
  if (!full) paintVersion();
  if (!state.canUpdate) return;

  function schedule(row: HTMLElement, unknown = false) {
    // Keep checking past the 20-minute Worker timeout and the following Cron tick.
    if (!unknown && ++polls <= 64) {
      setTimeout(refresh, Math.min(polls * 5000, 30000));
      return;
    }
    row.innerHTML = (unknown ? labels.unknown + ' ' : '') + '<button type="button" class="update-patch">Retry check</button>';
    row.querySelector('button')!.onclick = () => {
      polls = 0;
      void refresh();
    };
  }
  async function offer(row: HTMLElement, candidate: NonNullable<Snapshot['candidate']>) {
    if (!full) {
      const key = JSON.stringify([viewer, candidate.id]);
      if (candidate.seen && pendingNotice?.key !== key) return;
      const defer = () => {
        if (root.closest('.collapsed')) {
          addExpandButton(row);
          return true;
        }
        const rect = root.getBoundingClientRect();
        if (!document.hidden && rect.top < window.innerHeight && rect.bottom > 0) return false;
        setTimeout(() => {
          if (row.isConnected && state.user?.id === viewer) void offer(row, candidate).catch(() => row.remove());
        }, 1000);
        return true;
      };
      if (defer()) return;
      if (pendingNotice?.key !== key)
        pendingNotice = { key, claim: api(endpoint + '/notice', { method: 'POST', body: { candidateId: candidate.id } }) };
      const notice = pendingNotice;
      try {
        const claim = await notice.claim;
        if (pendingNotice !== notice) return;
        if (claim && (!row.isConnected || state.user?.id !== viewer || defer())) return;
        pendingNotice = undefined;
        if (!claim) return;
      } catch (err) {
        if (pendingNotice === notice) pendingNotice = undefined;
        throw err;
      }
    }
    const target = esc(candidate.version);
    const label = `Update all of Tasklog to v${target}`;
    row.innerHTML =
      `<button type="button" class="${full ? 'btn btn-primary' : 'update-patch'}" title="${label}" aria-label="${label}">↑ Update to v${target}</button>` +
      (full ? '' : '<button type="button" class="update-dismiss" title="Later" aria-label="Later">×</button>');
    if (!full) addExpandButton(row);
    const close = row.querySelector<HTMLButtonElement>('.update-dismiss');
    if (close) close.onclick = () => row.remove();
    row.querySelector('button')!.onclick = async () => {
      row.textContent = 'Queued';
      try {
        const receipt = await api(endpoint + '/apply', { method: 'POST', body: { candidateId: candidate.id } });
        watching = receipt.jobId;
        await refresh();
      } catch (err) {
        row.textContent = err instanceof Error && 'status' in err ? err.message : 'Check status in settings';
        schedule(row);
      }
    };
  }
  async function refresh() {
    if (!document.contains(root)) return;
    try {
      const data: Snapshot = await api(endpoint);
      if (!root.isConnected || state.user?.id !== viewer) return;
      state.serverBuild = data.build;
      if (full) root.innerHTML = details(data);
      else paintVersion();
      const row = full ? root.querySelector<HTMLElement>('[data-action]')! : document.createElement('span');
      if (!full) root.append(row);
      const job = data.history.at(0);
      if (job && !['done', 'failed', 'restored'].includes(job.status)) {
        watching = job.id;
        row.textContent = labels[job.status];
        schedule(row, job.status === 'unknown');
      } else if (job && watching === job.id) row.textContent = labels[job.status];
      else if (data.candidate) await offer(row, data.candidate);
      else if (full && !data.reason) row.textContent = 'No updates available';
    } catch (err) {
      if (full || watching) root.textContent = err instanceof Error && 'status' in err ? err.message : 'Could not check update status';
      if (watching) schedule(root);
    }
  }
  void refresh();
}
