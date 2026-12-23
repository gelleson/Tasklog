import { api, bindSelectOnClick, esc, refreshView, safeHttpUrl, toast, openModal, formatDateTime, ICONS } from '../api.ts';
import type { ApiData } from '../api.ts';

export async function renderGit(container: HTMLElement, projectKey: string) {
  let repos: ApiData[] = [];
  let selectedRepoId: number | null = null;
  let activeTab = 'pulls'; // files | commits | branches | tags | pulls | webhook
  let prState = 'open';
  let currentPath = '';

  function openAddRepoModal() {
    openModal(
      'Connect GitHub Repository',
      `
        <form id="gh-add-repo-form">
          <div class="form-group">
            <label class="form-label">GitHub Repository (owner/repo or URL) *</label>
            <input class="form-control" name="full_name" required placeholder="e.g. your-org/your-repo" />
          </div>
          <div class="form-group">
            <label class="form-label">Default Branch</label>
            <input class="form-control" name="default_branch" value="main" />
          </div>
          <div class="form-group">
            <label class="form-label">GitHub Personal Access Token (for private repositories)</label>
            <input class="form-control" type="password" name="access_token" placeholder="ghp_... or github_pat_... (Space admins may leave blank to use the shared token)" />
          </div>
          <div class="form-group">
            <label class="form-label">Webhook Secret (required; optional only for space admins when GITHUB_WEBHOOK_SECRET is configured)</label>
            <input class="form-control" name="webhook_secret" placeholder="Secret string matching your GitHub Webhook settings" />
          </div>
          <div class="form-group">
            <label class="flex items-center gap-2" style="cursor:pointer;">
              <input type="checkbox" name="auto_close_issues" checked />
              Automatically close issues with <code>fixes ${esc(projectKey)}-123</code> in commits/PRs
            </label>
          </div>
          <div class="modal-footer" style="padding:12px 0 0;border:none;">
            <button type="button" class="btn" id="gh-cancel">Cancel</button>
            <button type="submit" class="btn btn-primary">Connect</button>
          </div>
        </form>
      `,
      (box, close) => {
        box.querySelector<HTMLElement>('#gh-cancel')!.onclick = close;
        box.querySelector<HTMLFormElement>('#gh-add-repo-form')!.onsubmit = async (e: SubmitEvent) => {
          e.preventDefault();
          const fd = new FormData(e.target as HTMLFormElement);
          const body: Record<string, unknown> = Object.fromEntries(fd.entries());
          body.auto_close_issues = !!(e.target as HTMLFormElement).auto_close_issues.checked;
          let res: ApiData;
          try {
            res = await api(`/api/projects/${encodeURIComponent(projectKey)}/git/repos`, { method: 'POST', body });
          } catch (err) {
            toast((err as Error).message, 'error');
            return;
          }
          toast(`Connected GitHub repository ${res.repo.owner}/${res.repo.repo}`);
          selectedRepoId = res.repo.id;
          close();
          await refreshView(load);
        };
      }
    );
  }

  function openEditRepoModal(repo: ApiData) {
    openModal(
      `Integration Settings for ${repo.owner}/${repo.repo}`,
      `
        <form id="gh-edit-repo-form">
          <div class="form-group">
            <label class="form-label">Display Name</label>
            <input class="form-control" name="display_name" value="${esc(repo.display_name || '')}" placeholder="${esc(repo.owner)}/${esc(repo.repo)}" />
          </div>
          <div class="form-group">
            <label class="form-label">Default Branch</label>
            <input class="form-control" name="default_branch" value="${esc(repo.default_branch || 'main')}" />
          </div>
          <div class="form-group">
            <label class="form-label">GitHub Personal Access Token (${repo.has_token ? 'configured' : 'not set'})</label>
            <input class="form-control" type="password" name="access_token" autocomplete="off" placeholder="${repo.has_token ? 'Enter only to change' : 'ghp_... or github_pat_...'}" />
            ${repo.has_token ? '<label class="flex items-center gap-2 text-sm mt-2" style="cursor:pointer;"><input type="checkbox" name="clear_access_token" /> Remove configured token</label>' : ''}
          </div>
          <div class="form-group">
            <label class="form-label">Webhook Secret (${repo.has_webhook_secret ? 'configured' : 'not set'})</label>
            <input class="form-control" type="password" name="webhook_secret" autocomplete="off" placeholder="${repo.has_webhook_secret ? 'Enter only to change' : 'Secret string matching your GitHub Webhook settings'}" />
            ${repo.has_webhook_secret ? '<label class="flex items-center gap-2 text-sm mt-2" style="cursor:pointer;"><input type="checkbox" name="clear_webhook_secret" /> Remove configured Secret</label>' : ''}
          </div>
          <div class="form-group">
            <label class="flex items-center gap-2" style="cursor:pointer;">
              <input type="checkbox" name="auto_close_issues" ${repo.auto_close_issues ? 'checked' : ''} />
              Automatically close issues with <code>fixes ${esc(projectKey)}-123</code> in commits/PRs
            </label>
          </div>
          <div class="modal-footer" style="padding:12px 0 0;border:none;">
            <button type="button" class="btn" id="gh-edit-cancel">Cancel</button>
            <button type="submit" class="btn btn-primary">Save</button>
          </div>
        </form>
      `,
      (box, close) => {
        box.querySelector<HTMLElement>('#gh-edit-cancel')!.onclick = close;
        const form = box.querySelector<HTMLFormElement>('#gh-edit-repo-form')!;
        form.onsubmit = async (e: SubmitEvent) => {
          e.preventDefault();
          const fd = new FormData(form);
          const body: Record<string, unknown> = {
            display_name: fd.get('display_name'),
            default_branch: fd.get('default_branch'),
            auto_close_issues: fd.has('auto_close_issues'),
          };
          // A secret that is left blank keeps its value. Clearing one takes its checkbox.
          for (const secret of ['access_token', 'webhook_secret']) {
            if (fd.has(`clear_${secret}`)) body[secret] = '';
            else if (fd.get(secret)) body[secret] = fd.get(secret);
          }
          try {
            await api(`/api/projects/${encodeURIComponent(projectKey)}/git/repos/${repo.id}`, { method: 'PATCH', body });
          } catch (err) {
            toast((err as Error).message, 'error');
            return;
          }
          toast('Integration settings saved');
          close();
          await refreshView(load);
        };
      }
    );
  }

  async function renderTabBody(repo: ApiData) {
    const bodyEl = container.querySelector<HTMLElement>('#git-tab-body');
    if (!bodyEl) return;

    if (activeTab === 'webhook') {
      const webhookUrl = `${location.origin}/api/webhooks/github`;
      bodyEl.innerHTML = `
        <div class="card">
          <div class="card-header"><span>GitHub Webhook Configuration</span></div>
          <div class="card-body">
            <p>Configure the following under <strong>Settings -> Webhooks -> Add webhook</strong> in your GitHub repository to link pushes and pull requests to issues, and record releases when published.</p>
            <div class="form-group">
              <label class="form-label">Payload URL</label>
              <input class="form-control" readonly value="${esc(webhookUrl)}" data-select-on-click />
            </div>
            <div class="form-group">
              <label class="form-label">Content type</label>
              <input class="form-control" readonly value="application/json" />
            </div>
            <div class="form-group">
              <label class="form-label">Events</label>
              <div class="text-sm text-muted">Select "Pushes" and "Pull requests". To import published releases as well, also select "Releases".</div>
            </div>
            <div class="auth-hint">
              <strong>Auto-linking syntax:</strong> Including <code>${esc(projectKey)}-12</code> in a commit message or PR title automatically links it to the issue. Including <code>fixes ${esc(projectKey)}-12</code> or <code>closes ${esc(projectKey)}-12</code> in a commit to the default branch or a PR merged into the default branch automatically moves the issue to a closed status (when auto-close is enabled for the integration).
            </div>
          </div>
        </div>
      `;
      bindSelectOnClick(bodyEl);
      return;
    }

    bodyEl.innerHTML = '<div class="card"><div class="empty-state">Fetching data from GitHub...</div></div>';
    try {
      let endpoint = `/api/projects/${encodeURIComponent(projectKey)}/git/repos/${repo.id}/${activeTab}`;
      if (activeTab === 'pulls') endpoint += `?state=${prState}`;
      if (activeTab === 'files') {
        endpoint = `/api/projects/${encodeURIComponent(projectKey)}/git/repos/${repo.id}/contents?path=${encodeURIComponent(currentPath)}`;
      }
      const res = await api(endpoint);
      const notice = res.github_error
        ? `<div style="padding:8px 12px;background:var(--brand-tint);border:1px solid color-mix(in srgb, var(--brand-primary) 25%, #fff);border-radius:4px;color:var(--link-hover);font-size:12px;margin-bottom:12px;">
            Could not fetch data from GitHub (${esc(res.github_error)}). ${
              res.source === 'local_cache'
                ? 'Showing events received via GitHub Webhooks.'
                : 'Check the repository name and access token (for private repositories).'
            }
          </div>`
        : '';

      if (activeTab === 'pulls') {
        const items = res.items || [];
        bodyEl.innerHTML = `
          ${notice}
          <div class="flex justify-between items-center mb-2">
            <div class="filter-pills">
              <button class="filter-pill ${prState === 'open' ? 'active' : ''}" data-pr-state="open">Open</button>
              <button class="filter-pill ${prState === 'closed' ? 'active' : ''}" data-pr-state="closed">Closed / Merged</button>
              <button class="filter-pill ${prState === 'all' ? 'active' : ''}" data-pr-state="all">All</button>
            </div>
            <a href="https://github.com/${esc(repo.owner)}/${esc(repo.repo)}/pulls" target="_blank" rel="noopener" class="btn btn-xs">Open in GitHub ${ICONS.externalLink}</a>
          </div>
          <div class="card">
            <table class="data-table">
              <thead>
                <tr>
                  <th style="width:64px;">#</th>
                  <th>Title</th>
                  <th style="width:130px;">Related Issues</th>
                  <th style="width:120px;">Author</th>
                  <th style="width:90px;">Status</th>
                  <th style="width:150px;">Updated</th>
                </tr>
              </thead>
              <tbody>
                ${
                  items.length
                    ? items
                        .map((pr: ApiData) => {
                          const num = pr.number || pr.ref_number || '';
                          const stateCls =
                            pr.state === 'merged' ? 'pill-pr-merged' : pr.state === 'closed' ? 'pill-pr-closed' : 'pill-pr-open';
                          const keys = pr.linked_issue_keys || [];
                          const safeUrl = safeHttpUrl(pr.url);
                          return `
                            <tr>
                              <td><strong>#${esc(num)}</strong></td>
                              <td>
                                ${safeUrl ? `<a href="${esc(safeUrl)}" target="_blank" rel="noopener" style="font-weight:600;color:#222;">${esc(pr.title)}</a>` : `<strong>${esc(pr.title)}</strong>`}
                                ${pr.head ? `<div class="text-xs text-muted">${esc(pr.head)} → ${esc(pr.base || '')}</div>` : ''}
                              </td>
                              <td>
                                ${keys.map((k: string) => `<a href="/view/${esc(k)}" data-nav="/view/${esc(k)}" style="font-weight:700;margin-right:4px;">${esc(k)}</a>`).join('') || '<span class="text-muted">-</span>'}
                              </td>
                              <td class="text-sm">${esc(pr.user || pr.author || '')}</td>
                              <td><span class="pill ${stateCls}">${esc(pr.state || 'open')}</span></td>
                              <td class="text-xs text-muted">${esc(formatDateTime(pr.updated_at || pr.created_at))}</td>
                            </tr>
                          `;
                        })
                        .join('')
                    : '<tr><td colspan="6"><div class="empty-state">No pull requests</div></td></tr>'
                }
              </tbody>
            </table>
          </div>
        `;
        bodyEl.querySelectorAll<HTMLElement>('[data-pr-state]').forEach((b) => {
          b.onclick = () => {
            prState = b.dataset.prState!;
            void renderTabBody(repo);
          };
        });
      } else if (activeTab === 'commits') {
        const items = res.items || [];
        bodyEl.innerHTML = `
          ${notice}
          <div class="card">
            <table class="data-table">
              <thead>
                <tr>
                  <th style="width:90px;">SHA</th>
                  <th>Commit Message</th>
                  <th style="width:130px;">Related Issues</th>
                  <th style="width:120px;">Author</th>
                  <th style="width:150px;">Date</th>
                </tr>
              </thead>
              <tbody>
                ${
                  items.length
                    ? items
                        .map((c: ApiData) => {
                          const msg = (c.message || c.title || '').split('\n')[0];
                          const keys = c.linked_issue_keys || [];
                          const safeUrl = safeHttpUrl(c.url);
                          return `
                            <tr>
                              <td><code>${esc(c.sha || '')}</code></td>
                              <td>${safeUrl ? `<a href="${esc(safeUrl)}" target="_blank" rel="noopener" style="color:#222;">${esc(msg)}</a>` : esc(msg)}</td>
                              <td>${keys.map((k: string) => `<a href="/view/${esc(k)}" data-nav="/view/${esc(k)}" style="font-weight:700;margin-right:4px;">${esc(k)}</a>`).join('') || '-'}</td>
                              <td class="text-sm">${esc(c.author || '')}</td>
                              <td class="text-xs text-muted">${esc(formatDateTime(c.date || c.created_at))}</td>
                            </tr>
                          `;
                        })
                        .join('')
                    : '<tr><td colspan="5"><div class="empty-state">No commit history</div></td></tr>'
                }
              </tbody>
            </table>
          </div>
        `;
      } else if (activeTab === 'branches' || activeTab === 'tags') {
        const items = Array.isArray(res.items) ? res.items : [];
        bodyEl.innerHTML = `
          ${notice}
          <div class="card">
            <table class="data-table">
              <thead><tr><th>Name</th><th>Commit SHA</th></tr></thead>
              <tbody>
                ${
                  items.length
                    ? items
                        .map(
                          (x: ApiData) =>
                            `<tr><td><strong>${esc(x.name)}</strong></td><td><code>${esc((x.commit?.sha || '').slice(0, 10))}</code></td></tr>`
                        )
                        .join('')
                    : `<tr><td colspan="2"><div class="empty-state">No data (set a GitHub token to view private repositories)</div></td></tr>`
                }
              </tbody>
            </table>
          </div>
        `;
      } else if (activeTab === 'files') {
        const items = res.items;
        if (items && !Array.isArray(items) && typeof items.content === 'string') {
          let decoded = '';
          try {
            const bytes = Uint8Array.from(atob(items.content.replace(/\n/g, '')), (ch) => ch.charCodeAt(0));
            decoded = new TextDecoder('utf-8').decode(bytes);
          } catch {
            decoded = '(Could not decode file)';
          }
          bodyEl.innerHTML = `
            <div class="mb-2"><a href="#" id="gh-back-dir" style="display:inline-flex;align-items:center;gap:4px;">${ICONS.chevronLeft} Back to folder listing</a> / <strong>${esc(items.path)}</strong></div>
            <div class="card"><pre style="margin:0;padding:14px;overflow:auto;font-size:12px;"><code>${esc(decoded)}</code></pre></div>
          `;
          bodyEl.querySelector<HTMLElement>('#gh-back-dir')!.onclick = (e: MouseEvent) => {
            e.preventDefault();
            currentPath = currentPath.split('/').slice(0, -1).join('/');
            void renderTabBody(repo);
          };
        } else {
          const list = Array.isArray(items) ? items : [];
          bodyEl.innerHTML = `
            ${notice}
            <div class="card">
              <div class="card-header">
                <span>${esc(repo.owner)}/${esc(repo.repo)} / ${esc(currentPath || '')}</span>
                ${currentPath ? `<button class="btn btn-xs" id="gh-up-dir">${ICONS.arrowUp} Up</button>` : ''}
              </div>
              <table class="data-table">
                <tbody>
                  ${
                    list.length
                      ? list
                          .sort((a: ApiData, b: ApiData) => (a.type === 'dir' ? -1 : 1) - (b.type === 'dir' ? -1 : 1))
                          .map(
                            (f: ApiData) => `
                        <tr>
                          <td><span class="icon-inline" style="color:${f.type === 'dir' ? '#eab308' : '#64748b'};margin-right:5px;">${f.type === 'dir' ? ICONS.folder : ICONS.file}</span><a href="#" data-gh-path="${esc(f.path)}">${esc(f.name)}</a></td>
                          <td class="text-xs text-muted" style="width:90px;">${f.size ? `${Math.max(1, Math.round(f.size / 1024))} KB` : '-'}</td>
                        </tr>
                      `
                          )
                          .join('')
                      : '<tr><td><div class="empty-state">Could not fetch file list (check your GitHub integration settings)</div></td></tr>'
                  }
                </tbody>
              </table>
            </div>
          `;
          const upBtn = bodyEl.querySelector<HTMLElement>('#gh-up-dir');
          if (upBtn) {
            upBtn.onclick = () => {
              currentPath = currentPath.split('/').slice(0, -1).join('/');
              void renderTabBody(repo);
            };
          }
          bodyEl.querySelectorAll<HTMLElement>('[data-gh-path]').forEach((a) => {
            a.onclick = (e: MouseEvent) => {
              e.preventDefault();
              currentPath = a.dataset.ghPath!;
              void renderTabBody(repo);
            };
          });
        }
      }
    } catch (err) {
      bodyEl.innerHTML = `<div class="card"><div class="empty-state">${esc((err as Error).message)}</div></div>`;
    }
  }

  async function load() {
    const data = await api(`/api/projects/${encodeURIComponent(projectKey)}/git/repos`);
    repos = data.repos || [];
    if (!selectedRepoId && repos.length > 0) selectedRepoId = repos[0].id;
    const activeRepo = repos.find((r: ApiData) => r.id === selectedRepoId) || repos[0];

    container.innerHTML = `
      <div class="flex justify-between items-center mb-3" style="flex-wrap:wrap;gap:10px;">
        <div class="flex items-center gap-2">
          <strong style="font-size:16px;color:var(--link);">Git</strong>
          ${
            repos.length
              ? `<select class="form-control" id="gh-repo-select" style="width:auto;font-weight:700;">
                  ${repos.map((r: ApiData) => `<option value="${r.id}" ${r.id === activeRepo?.id ? 'selected' : ''}>${esc(r.owner)}/${esc(r.repo)}</option>`).join('')}
                </select>`
              : ''
          }
        </div>
        <div class="flex gap-2">
          ${activeRepo ? `<button class="btn btn-xs" id="gh-edit-repo">Integration Settings</button>` : ''}
          ${activeRepo ? `<button class="btn btn-xs" id="gh-del-repo" style="color:#D9534F;">Disconnect</button>` : ''}
          <button class="btn btn-primary btn-sm" id="gh-add-repo-btn">+ Connect GitHub Repository</button>
        </div>
      </div>

      ${
        activeRepo
          ? `
            <div class="tabs-bar">
              <button class="tab-btn ${activeTab === 'files' ? 'active' : ''}" data-git-tab="files">Files</button>
              <button class="tab-btn ${activeTab === 'commits' ? 'active' : ''}" data-git-tab="commits">Commits</button>
              <button class="tab-btn ${activeTab === 'branches' ? 'active' : ''}" data-git-tab="branches">Branches</button>
              <button class="tab-btn ${activeTab === 'tags' ? 'active' : ''}" data-git-tab="tags">Tags</button>
              <button class="tab-btn ${activeTab === 'pulls' ? 'active' : ''}" data-git-tab="pulls">Pull Requests</button>
              <button class="tab-btn ${activeTab === 'webhook' ? 'active' : ''}" data-git-tab="webhook">Webhook Settings</button>
            </div>
            <div id="git-tab-body"></div>
          `
          : `
            <div class="card">
              <div class="empty-state">
                <p style="font-size:15px;font-weight:700;color:#333;">No GitHub repository is connected yet</p>
                <p>Connect your GitHub repository to browse files, view commit history, track pull requests, and auto-close issues.</p>
                <button class="btn btn-primary" id="gh-add-repo-empty">+ Connect GitHub Repository</button>
              </div>
            </div>
          `
      }
    `;

    container.querySelector<HTMLElement>('#gh-add-repo-btn')!.onclick = openAddRepoModal;
    const emptyBtn = container.querySelector<HTMLElement>('#gh-add-repo-empty');
    if (emptyBtn) emptyBtn.onclick = openAddRepoModal;

    const sel = container.querySelector<HTMLSelectElement>('#gh-repo-select');
    if (sel) {
      sel.onchange = (e: Event) => {
        selectedRepoId = Number((e.target as HTMLSelectElement).value);
        currentPath = '';
        void load();
      };
    }
    const editBtn = container.querySelector<HTMLElement>('#gh-edit-repo');
    if (editBtn && activeRepo) editBtn.onclick = () => openEditRepoModal(activeRepo);
    const delBtn = container.querySelector<HTMLElement>('#gh-del-repo');
    if (delBtn && activeRepo) {
      delBtn.onclick = async () => {
        if (!confirm(`Disconnect ${activeRepo.owner}/${activeRepo.repo}?`)) return;
        await api(`/api/projects/${encodeURIComponent(projectKey)}/git/repos/${activeRepo.id}`, { method: 'DELETE' });
        toast('Disconnected repository');
        selectedRepoId = null;
        await load();
      };
    }

    container.querySelectorAll<HTMLElement>('[data-git-tab]').forEach((btn) => {
      btn.onclick = () => {
        activeTab = btn.dataset.gitTab!;
        currentPath = '';
        container.querySelectorAll<HTMLElement>('[data-git-tab]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        void renderTabBody(activeRepo);
      };
    });

    if (activeRepo) void renderTabBody(activeRepo);
  }

  await load();
}
