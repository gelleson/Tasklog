import '../css/share.css';
import { api, state, esc, refreshView, toast, formatDateTime, optionsHtml, ICONS, openModal, copyText } from '../api.ts';
import type { ApiData } from '../api.ts';

const sharesPath = (projectKey: string) => `/api/projects/${encodeURIComponent(projectKey)}/files/shares`;

function showShareUrl(url: string, filenames: string[], withPassword: boolean): void {
  // Keep every one-time URL in its own top-layer dialog so a slow response never replaces another URL or open modal.
  let dlg = document.querySelector<HTMLDialogElement>('#fshare-result-dialog[open]');
  if (!dlg) {
    dlg = document.createElement('dialog');
    dlg.id = 'fshare-result-dialog';
    dlg.className = 'tasklog-dialog';
    dlg.setAttribute('closedby', 'any');
    dlg.innerHTML = `
      <div class="modal-header">
        <h1>Share Link Created</h1>
        <button type="button" class="icon-btn" id="fshare-result-close" aria-label="Close">${ICONS.close}</button>
      </div>
      <div class="modal-body"><div class="share-modal-body" id="fshare-result-list"></div></div>
    `;
    dlg.addEventListener('close', () => dlg!.remove());
    dlg.querySelector<HTMLElement>('#fshare-result-close')!.onclick = () => dlg!.close();
    document.body.appendChild(dlg);
    dlg.showModal();
  }
  const box = document.createElement('div');
  box.className = 'share-url-box';
  box.innerHTML = `
    <strong style="font-size:12px;color:#334155;">Share URL (${esc(filenames.join(', '))})</strong>
    <div class="share-url-row">
      <input class="form-control" readonly value="${esc(url)}" aria-label="Share URL" />
      <button type="button" class="btn btn-sm">${ICONS.copy} Copy</button>
    </div>
    <div class="text-xs text-muted">This URL is shown only once. You won't be able to view it again after closing.${withPassword ? ' Please share the password separately.' : ''}</div>
  `;
  box.querySelector<HTMLElement>('button')!.onclick = () => void copyText(url, 'Share URL copied');
  dlg.querySelector<HTMLElement>('#fshare-result-list')!.appendChild(box);
}

function openShareCreateDialog(projectKey: string, files: ApiData[]): void {
  const body = `
    <form id="fshare-create-form" class="share-modal-body">
      <div>
        <div class="form-label">Files to share (${files.length})</div>
        <div class="text-sm">${files.map((f) => esc(f.filename)).join('<br>')}</div>
      </div>
      <div class="share-toggle-list">
        <label class="share-toggle-item"><input type="radio" name="fshare-access" value="open" checked /><span>Anyone with the link</span></label>
        <label class="share-toggle-item"><input type="radio" name="fshare-access" value="password" /><span>People with the password</span></label>
        <input class="form-control" type="password" id="fshare-password" placeholder="Password (8-128 characters)" maxlength="128" autocomplete="new-password" hidden />
      </div>
      <div class="share-modal-actions">
        <button type="button" class="btn btn-sm" id="fshare-cancel">Close</button>
        <button type="submit" class="btn btn-primary btn-sm" id="fshare-create">${ICONS.link} Create Share Link</button>
      </div>
    </form>
  `;
  openModal('Create Share Link', body, (dlg, close) => {
    const form = dlg.querySelector<HTMLFormElement>('#fshare-create-form')!;
    const password = dlg.querySelector<HTMLInputElement>('#fshare-password')!;
    const locked = () => dlg.querySelector<HTMLInputElement>('input[name="fshare-access"]:checked')!.value === 'password';
    dlg.querySelectorAll<HTMLInputElement>('input[name="fshare-access"]').forEach((radio) => {
      radio.onchange = () => {
        password.hidden = !locked();
        if (!password.hidden) password.focus();
      };
    });
    dlg.querySelector<HTMLElement>('#fshare-cancel')!.onclick = close;
    const create = dlg.querySelector<HTMLButtonElement>('#fshare-create')!;
    form.onsubmit = async (e) => {
      e.preventDefault();
      const withPassword = locked();
      const userId = state.user?.id;
      create.disabled = true;
      try {
        const created = await api(sharesPath(projectKey), {
          method: 'POST',
          body: { attachment_ids: files.map((f) => f.id), ...(withPassword ? { password: password.value } : {}) },
        });
        if (dlg.isConnected && dlg.open) close();
        if (state.user?.id !== userId) return;
        showShareUrl(
          `${location.origin}/${created.share_path}`,
          files.map((f) => String(f.filename || '')),
          withPassword
        );
      } catch (err) {
        create.disabled = false;
        toast((err as Error).message, 'error');
      }
    };
  });
}

function openShareListDialog(projectKey: string): void {
  openModal('Share Links', '<div class="share-modal-body text-sm text-muted">Loading...</div>', (dlg) => {
    const body = dlg.querySelector<HTMLElement>('.modal-body')!;
    const render = async () => {
      const { links } = await api(sharesPath(projectKey));
      const rows = links.map(
        (l: ApiData) => `
          <tr>
            <td class="text-xs text-muted">#${l.id}</td>
            <td class="text-sm">${l.filenames.map((name: string) => esc(name)).join('<br>') || '<span class="text-muted">(File was deleted)</span>'}</td>
            <td class="text-sm">${l.has_password ? `${ICONS.lock} Password` : 'Anyone with the link'}</td>
            <td class="text-xs text-muted">${esc(l.created_by_name || '')}<br>${esc(formatDateTime(l.created_at).slice(0, 16))}</td>
            <td><button type="button" class="btn btn-xs share-btn-danger" data-unshare="${l.id}">${ICONS.trash} Delete</button></td>
          </tr>
        `
      );
      body.innerHTML = `
        <div class="share-modal-body">
          ${rows.length ? `<table class="data-table"><tbody>${rows.join('')}</tbody></table>` : '<div class="empty-state">No share links yet</div>'}
        </div>
      `;
      body.querySelectorAll<HTMLElement>('[data-unshare]').forEach((btn) => {
        btn.onclick = async () => {
          if (!confirm('Delete this share link? Anyone with the URL will no longer be able to open it.')) return;
          try {
            await api(`${sharesPath(projectKey)}/${btn.dataset.unshare}`, { method: 'DELETE' });
            toast('Share link deleted');
            await render();
          } catch (err) {
            toast((err as Error).message, 'error');
          }
        };
      });
    };
    render().catch((err: Error) => toast(err.message, 'error'));
  });
}

function fileBadgeHtml(filename: string | null | undefined, isFolder: boolean): string {
  if (isFolder) {
    return `<span style="display:inline-flex;vertical-align:-3px;margin-right:6px;color:#eab308;">${ICONS.folder}</span>`;
  }
  const ext = (filename || '').split('.').pop()!.toLowerCase();
  const map: Partial<Record<string, { bg: string; lbl: string }>> = {
    pdf: { bg: '#d9383a', lbl: 'PDF' },
    xlsx: { bg: '#15803d', lbl: 'XLS' },
    xls: { bg: '#15803d', lbl: 'XLS' },
    csv: { bg: '#15803d', lbl: 'CSV' },
    docx: { bg: '#3b82f6', lbl: 'DOC' },
    doc: { bg: '#3b82f6', lbl: 'DOC' },
    png: { bg: '#8b5cf6', lbl: 'IMG' },
    jpg: { bg: '#8b5cf6', lbl: 'IMG' },
    jpeg: { bg: '#8b5cf6', lbl: 'IMG' },
    zip: { bg: '#f59e0b', lbl: 'ZIP' },
  };
  const info = map[ext] || { bg: '#64748b', lbl: 'FILE' };
  return `<span style="display:inline-flex;align-items:center;justify-content:center;width:28px;height:18px;border-radius:3px;background:${info.bg};color:#fff;font-size:9px;font-weight:700;margin-right:7px;vertical-align:1px;">${info.lbl}</span>`;
}

export async function renderFiles(container: HTMLElement, projectKey: string) {
  const meta = state.projectMeta;
  let currentFolder = '/';
  let searchQ = '';
  let uploaderId = '';
  let selectedIds = new Set<number>();
  const canShare = !(state.user?.role === 'guest' || meta?.project?.my_role === 'guest');

  async function load() {
    const q = new URLSearchParams({ folder: currentFolder });
    if (searchQ) q.set('q', searchQ);
    if (uploaderId) q.set('uploaderId', uploaderId);

    const data = await api(`/api/projects/${encodeURIComponent(projectKey)}/files?${q.toString()}`);
    const items = data.items || [];
    const recentFiles = data.recentFiles || [];

    const crumbs = currentFolder === '/' ? [''] : ['', ...currentFolder.split('/').filter(Boolean)];
    const crumbHtml = crumbs
      .map((part, idx) => {
        const path = idx === 0 ? '/' : '/' + crumbs.slice(1, idx + 1).join('/');
        if (idx === 0 && crumbs.length === 1) return `<span style="color:#222;">Files</span>`;
        return `<a href="#" data-folder="${esc(path)}" style="font-weight:700;${idx === 0 ? 'color:#222;' : ''}">${idx === 0 ? 'Files' : esc(part)}</a>`;
      })
      .join(' / ');

    const bulkBarHtml = (pos: string) => `
      <div class="flex justify-between items-center" style="padding:10px 14px;${pos === 'top' ? 'border-bottom:1px solid #e6e6e6;' : 'border-top:1px solid #e6e6e6;'}flex-wrap:wrap;gap:8px;">
        <label class="flex items-center gap-2 text-sm" style="cursor:pointer;">
          <input type="checkbox" class="file-chk-all" ${items.length > 0 && selectedIds.size === items.length ? 'checked' : ''} /> Select all
        </label>
        <div class="flex items-center gap-2">
          <span class="text-xs text-muted">Selected items:</span>
          <button type="button" class="btn btn-xs file-act-rename" data-needs="member" ${selectedIds.size !== 1 ? 'disabled' : ''}>Rename</button>
          <button type="button" class="btn btn-xs file-act-delete" data-needs="member" ${selectedIds.size === 0 ? 'disabled' : ''}>Delete</button>
          <button type="button" class="btn btn-xs file-act-download" ${selectedIds.size === 0 ? 'disabled' : ''}>Download</button>
          ${canShare ? `<button type="button" class="btn btn-xs file-act-share" ${selectedIds.size === 0 ? 'disabled' : ''}>${ICONS.link} Create Share Link</button>` : ''}
        </div>
      </div>
    `;

    container.innerHTML = `
      <div class="files-layout">
        <div>
          <div class="bl-section-head">
            <div style="font-size:15px;font-weight:700;">${crumbHtml}</div>
            <div class="flex gap-2">
              ${canShare ? `<button type="button" class="btn-pill" id="file-share-links">${ICONS.link} Share Links</button>` : ''}
              <button type="button" class="btn-pill" id="file-new-folder" data-needs="member">${ICONS.folderPlus} New Folder</button>
              <label class="btn-pill" data-needs="member" style="cursor:pointer;">
                ${ICONS.filePlus} New File
                <input type="file" id="file-upload-input" style="display:none;" />
              </label>
            </div>
          </div>

          <div class="card">
            ${bulkBarHtml('top')}
            <div class="table-scroll-region">
              <table class="data-table">
                <thead>
                  <tr>
                    <th style="width:34px;"></th>
                    <th>Name</th>
                    <th style="width:96px;">Size</th>
                    <th style="width:120px;">Uploaded by</th>
                    <th style="width:136px;">Uploaded at</th>
                  </tr>
                </thead>
                <tbody>
                  ${
                    currentFolder !== '/' && !searchQ
                      ? `<tr><td></td><td colspan="4"><a href="#" id="file-go-up" style="font-weight:600;display:inline-flex;align-items:center;gap:4px;">${ICONS.arrowUp} Up one level</a></td></tr>`
                      : ''
                  }
                  ${
                    items.length
                      ? items
                          .map((it: ApiData) => {
                            if (it.is_folder) {
                              const parentPath = it.folder_path || '/';
                              const nextPath = parentPath === '/' ? `/${it.filename}` : `${parentPath}/${it.filename}`;
                              return `
                                <tr>
                                  <td style="text-align:center;"><input type="checkbox" class="file-chk" data-fid="${it.id}" ${selectedIds.has(it.id) ? 'checked' : ''} /></td>
                                  <td>${fileBadgeHtml(it.filename, true)}<a href="#" data-folder="${esc(nextPath)}" style="font-weight:600;">${esc(it.filename)}</a></td>
                                  <td class="text-muted">-</td>
                                  <td class="text-sm">${esc(it.uploader_name || '')}</td>
                                  <td class="text-xs text-muted">${esc(formatDateTime(it.created_at).slice(0, 16))}</td>
                                </tr>
                              `;
                            }
                            return `
                              <tr>
                                <td style="text-align:center;"><input type="checkbox" class="file-chk" data-fid="${it.id}" ${selectedIds.has(it.id) ? 'checked' : ''} /></td>
                                <td>${fileBadgeHtml(it.filename, false)}<a href="/api/attachments/${it.id}/download" target="_blank" rel="noopener" style="font-weight:600;">${esc(it.filename)}</a></td>
                                <td class="text-sm text-muted">${Math.max(1, Math.round((it.size_bytes || 0) / 1024))} KB</td>
                                <td class="text-sm">${esc(it.uploader_name || '')}</td>
                                <td class="text-xs text-muted">${esc(formatDateTime(it.created_at).slice(0, 16))}</td>
                              </tr>
                            `;
                          })
                          .join('')
                      : '<tr><td colspan="5"><div class="empty-state">No files in this folder (stored in Cloudflare R2)</div></td></tr>'
                  }
                </tbody>
              </table>
            </div>
            ${bulkBarHtml('bottom')}
          </div>
        </div>

        <!-- Right Sidebar -->
        <div class="flex" style="flex-direction:column;gap:18px;">
          <section>
            <div class="bl-section-head"><strong style="font-size:13px;">Recently Added Files</strong></div>
            <div class="card">
              ${
                recentFiles.length
                  ? recentFiles
                      .map(
                        (f: ApiData) => `
                      <div style="padding:10px 14px;border-bottom:1px solid #ececec;">
                        <div>${fileBadgeHtml(f.filename, false)}<a href="/api/attachments/${f.id}/download" target="_blank" rel="noopener" style="font-size:12px;font-weight:600;">${esc(f.filename)}</a></div>
                        <div class="text-xs text-muted" style="text-align:right;margin-top:3px;">${esc(formatDateTime(f.created_at).slice(0, 16))} / ${esc(f.uploader_name || '')}</div>
                      </div>
                    `
                      )
                      .join('')
                  : '<div class="empty-state" style="padding:20px;">No recently added files</div>'
              }
            </div>
          </section>

          <section>
            <div class="bl-section-head"><strong style="font-size:13px;">Search Files</strong></div>
            <div class="card card-body" style="padding:14px;">
              <form id="files-search-form">
                <div class="form-group">
                  <label class="form-label">Uploaded by</label>
                  <div class="assignee-filter-wrap">
                    <select class="form-control" id="files-uploader-sel">
                      <option value=""></option>
                      ${optionsHtml(meta?.filterPeople?.uploader ?? meta?.members ?? [], uploaderId)}
                    </select>
                    <button type="button" class="btn-circle ${String(uploaderId) === String(state.user?.id) ? 'active' : ''}" id="files-uploader-me" data-needs="member" title="Uploaded by me">${ICONS.me}</button>
                  </div>
                </div>
                <div class="form-group mb-2">
                  <label class="form-label">Keyword</label>
                  <input class="form-control" id="files-kw-input" value="${esc(searchQ)}" placeholder="Enter filename" />
                </div>
                <div class="flex justify-between">
                  <button type="button" class="btn btn-xs" id="files-search-clear">Clear</button>
                  <button type="submit" class="btn btn-dark btn-sm">Search</button>
                </div>
              </form>
            </div>
          </section>
        </div>
      </div>
    `;

    // Folder navigation
    container.querySelectorAll<HTMLElement>('[data-folder]').forEach((a) => {
      a.onclick = (e) => {
        e.preventDefault();
        currentFolder = a.dataset.folder!;
        searchQ = '';
        selectedIds.clear();
        void load();
      };
    });
    const up = container.querySelector<HTMLElement>('#file-go-up');
    if (up) {
      up.onclick = (e) => {
        e.preventDefault();
        const parts = currentFolder.split('/').filter(Boolean);
        parts.pop();
        currentFolder = parts.length ? '/' + parts.join('/') : '/';
        selectedIds.clear();
        void load();
      };
    }

    // Checkboxes & Bulk actions
    container.querySelectorAll<HTMLInputElement>('.file-chk-all').forEach((cb) => {
      cb.onchange = () => {
        if (cb.checked) items.forEach((it: ApiData) => selectedIds.add(it.id));
        else selectedIds.clear();
        void load();
      };
    });
    container.querySelectorAll<HTMLInputElement>('.file-chk').forEach((cb) => {
      cb.onchange = () => {
        const id = Number(cb.dataset.fid);
        if (cb.checked) selectedIds.add(id);
        else selectedIds.delete(id);
        void load();
      };
    });

    container.querySelectorAll<HTMLElement>('.file-act-rename').forEach((btn) => {
      btn.onclick = async () => {
        const [id] = [...selectedIds];
        const target = items.find((x: ApiData) => x.id === id);
        if (!target) return;
        const nextName = prompt('Enter a new name', target.filename);
        if (!nextName || nextName === target.filename) return;
        await api(`/api/attachments/${id}`, { method: 'PATCH', body: { filename: nextName } });
        toast('Renamed');
        selectedIds.clear();
        await load();
      };
    });
    container.querySelectorAll<HTMLElement>('.file-act-delete').forEach((btn) => {
      btn.onclick = async () => {
        const folders = items.filter((x: ApiData) => selectedIds.has(x.id) && x.is_folder).length;
        const note = folders > 0 ? `\nAll files inside the ${folders} selected folder(s) will also be deleted.` : '';
        if (!confirm(`Delete ${selectedIds.size} selected item(s)?${note}`)) return;
        const results = await Promise.all([...selectedIds].map((id) => api(`/api/attachments/${id}`, { method: 'DELETE' })));
        const deleted = results.reduce((sum, r) => sum + Number(r.deleted || 0), 0);
        toast(`Deleted ${deleted} item(s)`);
        selectedIds.clear();
        await load();
      };
    });
    container.querySelectorAll<HTMLElement>('.file-act-download').forEach((btn) => {
      btn.onclick = () => {
        const files = items.filter((x: ApiData) => selectedIds.has(x.id) && !x.is_folder);
        if (files.length === 0) {
          toast('Folders cannot be downloaded. Please select files.', 'error');
          return;
        }
        // Download links, unlike new windows, are not stopped by the popup blocker after the first one.
        for (const item of files) {
          const link = document.createElement('a');
          link.href = `/api/attachments/${item.id}/download?download=1`;
          link.download = item.filename;
          link.click();
        }
        if (files.length < selectedIds.size) toast('Selected folders were skipped from download');
      };
    });

    container.querySelectorAll<HTMLElement>('.file-act-share').forEach((btn) => {
      btn.onclick = () => {
        const chosen = items.filter((x: ApiData) => selectedIds.has(x.id));
        if (chosen.some((x: ApiData) => x.is_folder)) {
          toast('Folders cannot be shared. Please select only files.', 'error');
          return;
        }
        openShareCreateDialog(projectKey, chosen);
      };
    });
    const shareLinks = container.querySelector<HTMLElement>('#file-share-links');
    if (shareLinks) shareLinks.onclick = () => openShareListDialog(projectKey);

    // Create folder & upload
    container.querySelector<HTMLElement>('#file-new-folder')!.onclick = async () => {
      const name = prompt('Enter a folder name');
      if (!name) return;
      await api(`/api/projects/${encodeURIComponent(projectKey)}/files/folder`, {
        method: 'POST',
        body: { name, folder: currentFolder },
      });
      toast(`Created folder "${name}"`);
      await load();
    };
    container.querySelector<HTMLInputElement>('#file-upload-input')!.onchange = async (e: Event) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      const fd = new FormData();
      fd.append('file', file);
      fd.append('folder', currentFolder);
      try {
        await api(`/api/projects/${encodeURIComponent(projectKey)}/files/upload`, { method: 'POST', body: fd });
      } catch (err) {
        toast((err as Error).message, 'error');
        return;
      }
      toast(`Uploaded ${file.name}`);
      await refreshView(load);
    };

    // Search sidebar
    container.querySelector<HTMLFormElement>('#files-search-form')!.onsubmit = (e) => {
      e.preventDefault();
      searchQ = container.querySelector<HTMLInputElement>('#files-kw-input')!.value.trim();
      uploaderId = container.querySelector<HTMLSelectElement>('#files-uploader-sel')!.value;
      selectedIds.clear();
      void load();
    };
    container.querySelector<HTMLElement>('#files-uploader-me')!.onclick = () => {
      const myId = String(state.user?.id || '');
      uploaderId = String(uploaderId) === myId ? '' : myId;
      selectedIds.clear();
      void load();
    };
    container.querySelector<HTMLElement>('#files-search-clear')!.onclick = () => {
      searchQ = '';
      uploaderId = '';
      selectedIds.clear();
      void load();
    };
  }

  await load();
}
