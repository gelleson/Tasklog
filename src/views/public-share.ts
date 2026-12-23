import '../css/share.css';
import { api, avatarHtml, esc, formatDateWithTime, formatDateTime, ICONS, safeColor, toast } from '../api.ts';
import type { ApiData, ApiError } from '../api.ts';
import { bindSharedCropRetries, sharedCropImages } from '../diagrams/shared-crop-images.ts';
import { renderMarkdown } from '../markdown.ts';

const AUTHOR_STORAGE_KEY = 'tasklog_share_author_name';

function readStoredAuthorName(): string {
  try {
    return sessionStorage.getItem(AUTHOR_STORAGE_KEY) || '';
  } catch (err) {
    console.error('Failed to read share author name from sessionStorage:', err);
    return '';
  }
}

function saveStoredAuthorName(name: string): void {
  try {
    sessionStorage.setItem(AUTHOR_STORAGE_KEY, name);
  } catch (err) {
    console.error('Failed to write share author name to sessionStorage:', err);
  }
}

function approvalBadgeHtml(status: string): string {
  if (status === 'approved') return '<span class="share-approval-chip is-approved">Approved</span>';
  if (status === 'changes_requested') return '<span class="share-approval-chip is-changes">Changes Requested</span>';
  return '<span class="share-approval-chip is-pending">Pending Review</span>';
}

function approvalBannerHtml(share: ApiData): string {
  if (share.approval_status === 'approved') {
    return `
      <div class="share-review-banner is-approved">
        <div style="font-weight:700;font-size:14px;">Approved</div>
        <div class="text-xs" style="margin-top:4px;">
          Approved by: ${esc(share.approved_by_name || '')} / ${esc(formatDateTime(share.approved_at))}
        </div>
        ${share.approval_note ? `<div style="margin-top:6px;white-space:pre-wrap;font-size:13px;">${esc(share.approval_note)}</div>` : ''}
      </div>
    `;
  }
  if (share.approval_status === 'changes_requested') {
    return `
      <div class="share-review-banner is-changes">
        <div style="font-weight:700;font-size:14px;">Changes Requested</div>
        <div class="text-xs" style="margin-top:4px;">
          Requested by: ${esc(share.approved_by_name || '')} / ${esc(formatDateTime(share.approved_at))}
        </div>
        ${share.approval_note ? `<div style="margin-top:6px;white-space:pre-wrap;font-size:13px;">${esc(share.approval_note)}</div>` : ''}
      </div>
    `;
  }
  return `
    <div class="share-review-banner">
      <div style="font-weight:700;font-size:13px;">Please review the details below and approve or request changes.</div>
    </div>
  `;
}

export async function renderPublicShare(container: HTMLElement, token: string): Promise<void> {
  let authorName = readStoredAuthorName();

  async function load(): Promise<void> {
    container.innerHTML = `
      <div class="share-portal-page">
        <header class="share-portal-header">
          <div class="share-portal-brand">
            <span class="share-portal-logo">T</span>
            <strong>Tasklog</strong>
            <span class="share-portal-badge">External Share Portal</span>
          </div>
        </header>
        <main class="share-portal-main">
          <div class="share-portal-card share-portal-empty">Loading...</div>
        </main>
      </div>
    `;

    let data: ApiData;
    try {
      data = await api(`/api/share/${encodeURIComponent(token)}`);
    } catch (err) {
      const msg = (err as ApiError).message || 'This Share Link was not found or is no longer active.';
      container.innerHTML = `
        <div class="share-portal-page">
          <header class="share-portal-header">
            <div class="share-portal-brand">
              <span class="share-portal-logo">T</span>
              <strong>Tasklog</strong>
              <span class="share-portal-badge">External Share Portal</span>
            </div>
          </header>
          <main class="share-portal-main">
            <div class="share-portal-card share-portal-empty">
              <h2 style="margin:0 0 8px;font-size:17px;color:#0f172a;">Unable to display Share Link</h2>
              <p style="margin:0;">${esc(msg)}</p>
              <p class="text-xs text-muted" style="margin-top:8px;">Please check with the assignee that the URL is correct and sharing has not been disabled.</p>
            </div>
          </main>
        </div>
      `;
      return;
    }

    const issue = data.issue;
    const share = data.share;
    const comments: ApiData[] = data.comments || [];

    const commentsHtml = comments.length
      ? `<div class="share-comments-list">${comments
          .map(
            (cm) => `
          <div class="share-comment-item ${cm.is_client ? 'is-client' : ''}">
            <div class="flex items-center gap-2 mb-2">
              ${avatarHtml(cm.author_name, cm.author_color, 'avatar-sm')}
              <strong style="font-size:13px;">${esc(cm.author_name)}</strong>
              ${cm.is_client ? '<span class="client-author-badge">Client</span>' : ''}
              <span class="text-xs text-muted" style="margin-left:auto;">${esc(formatDateTime(cm.created_at))}</span>
            </div>
            <div class="md-body">${renderMarkdown(cm.content, { hidePrivateDiagrams: true })}</div>
          </div>
        `
          )
          .join('')}</div>`
      : '<div class="share-portal-empty" style="padding:18px 0;">No public comments yet.</div>';

    container.innerHTML = `
      <div class="share-portal-page">
        <header class="share-portal-header">
          <div class="share-portal-brand">
            <span class="share-portal-logo">T</span>
            <strong>Tasklog</strong>
            <span class="share-portal-badge">External Share Portal</span>
          </div>
          <div class="flex items-center gap-2">
            <span class="pill pill-status" style="background:${safeColor(issue.status_color, '#E5484D')}">${esc(issue.status_name || 'Open')}</span>
            ${approvalBadgeHtml(share.approval_status)}
          </div>
        </header>

        <main class="share-portal-main">
          <section class="share-portal-card">
            <div class="share-portal-issue-top">
              <div class="flex items-center gap-2">
                ${issue.issue_type_name ? `<span class="pill pill-type" style="background:${safeColor(issue.issue_type_color, '#1C7ED6')}">${esc(issue.issue_type_name)}</span>` : ''}
                <strong style="font-size:14px;color:#334155;">${esc(issue.issue_key)}</strong>
              </div>
              <span class="text-xs text-muted">Updated: ${esc(formatDateTime(issue.updated_at))}</span>
            </div>

            <h1 class="share-portal-title">${esc(issue.summary)}</h1>

            <div class="share-portal-meta">
              <span>Status: <strong>${esc(issue.status_name || 'Open')}</strong></span>
              <span>Priority: <strong>${esc(issue.priority_name || 'Normal')}</strong></span>
              ${issue.start_date ? `<span>Start Date: <strong>${esc(formatDateWithTime(issue.start_date, issue.start_time))}</strong></span>` : ''}
              <span>Due Date: <strong>${esc(formatDateWithTime(issue.due_date, issue.due_time) || 'Unset')}</strong></span>
            </div>

            <div class="md-body">${renderMarkdown(issue.description || '(No description provided)', { hidePrivateDiagrams: true })}</div>
            ${sharedCropImages(data.diagram_crops, token)}
          </section>

          ${
            share.allow_approval || share.approval_status !== 'pending'
              ? `<section class="share-portal-card">
                  <h2 style="margin:0 0 12px;font-size:15px;color:#0f172a;">Review and Approval</h2>
                  ${approvalBannerHtml(share)}
                  ${
                    share.allow_approval
                      ? `<form id="share-approval-form">
                          <div class="form-group">
                            <label class="form-label" for="share-approve-author">Your Name *</label>
                            <input class="form-control" id="share-approve-author" name="author_name" required maxlength="80" value="${esc(authorName)}" placeholder="e.g., Jane Doe (Acme Corp.)" />
                          </div>
                          <div class="form-group">
                            <label class="form-label" for="share-approve-note">Comment / Notes (optional)</label>
                            <textarea class="form-control" id="share-approve-note" name="note" rows="3" maxlength="5000" placeholder="Add any approval notes or requested changes"></textarea>
                          </div>
                          <div class="share-review-actions">
                            <button type="button" class="btn share-btn-approve" id="share-btn-approve">${ICONS.check} Approve</button>
                            <button type="button" class="btn share-btn-changes" id="share-btn-changes">${ICONS.edit} Request Changes</button>
                          </div>
                        </form>`
                      : ''
                  }
                </section>`
              : ''
          }

          <section class="share-portal-card">
            <h2 style="margin:0 0 14px;font-size:15px;color:#0f172a;">Comments (${comments.length})</h2>
            ${commentsHtml}
            ${
              share.allow_comments
                ? `<form id="share-comment-form" style="margin-top:18px;padding-top:16px;border-top:1px solid #e2e8f0;">
                    <div class="form-group">
                      <label class="form-label" for="share-comment-author">Your Name *</label>
                      <input class="form-control" id="share-comment-author" name="author_name" required maxlength="80" value="${esc(authorName)}" placeholder="e.g., Jane Doe (Acme Corp.)" />
                    </div>
                    <div class="form-group">
                      <label class="form-label" for="share-comment-content">Comment *</label>
                      <textarea class="form-control" id="share-comment-content" name="content" rows="4" required maxlength="10000" placeholder="Enter your questions or feedback"></textarea>
                    </div>
                    <div class="flex justify-end">
                      <button type="submit" class="btn btn-primary">${ICONS.send} Send Comment</button>
                    </div>
                  </form>`
                : '<p class="text-xs text-muted" style="margin:14px 0 0;">Comments are disabled on this shared page.</p>'
            }
          </section>
        </main>
      </div>
    `;

    bindSharedCropRetries(container);
    const syncAuthorInputs = (val: string) => {
      authorName = val;
      saveStoredAuthorName(val);
      const a1 = container.querySelector<HTMLInputElement>('#share-approve-author');
      const a2 = container.querySelector<HTMLInputElement>('#share-comment-author');
      if (a1 && a1.value !== val) a1.value = val;
      if (a2 && a2.value !== val) a2.value = val;
    };

    const approveAuthorEl = container.querySelector<HTMLInputElement>('#share-approve-author');
    const commentAuthorEl = container.querySelector<HTMLInputElement>('#share-comment-author');
    if (approveAuthorEl) approveAuthorEl.oninput = () => syncAuthorInputs(approveAuthorEl.value);
    if (commentAuthorEl) commentAuthorEl.oninput = () => syncAuthorInputs(commentAuthorEl.value);

    const submitApproval = async (status: 'approved' | 'changes_requested') => {
      const nameInput = container.querySelector<HTMLInputElement>('#share-approve-author')!;
      const noteInput = container.querySelector<HTMLTextAreaElement>('#share-approve-note')!;
      const nameVal = nameInput.value.trim();
      if (!nameVal) {
        toast('Please enter your name', 'error');
        nameInput.focus();
        return;
      }
      syncAuthorInputs(nameVal);
      const approveBtn = container.querySelector<HTMLButtonElement>('#share-btn-approve')!;
      const changesBtn = container.querySelector<HTMLButtonElement>('#share-btn-changes')!;
      approveBtn.disabled = true;
      changesBtn.disabled = true;
      try {
        await api(`/api/share/${encodeURIComponent(token)}/approve`, {
          method: 'POST',
          body: { status, author_name: nameVal, note: noteInput.value.trim() },
        });
        toast(status === 'approved' ? 'Approval submitted' : 'Change request submitted');
        await load();
      } catch (err) {
        toast((err as ApiError).message, 'error');
        approveBtn.disabled = false;
        changesBtn.disabled = false;
      }
    };

    const approveBtn = container.querySelector<HTMLButtonElement>('#share-btn-approve');
    const changesBtn = container.querySelector<HTMLButtonElement>('#share-btn-changes');
    if (approveBtn) approveBtn.onclick = () => submitApproval('approved');
    if (changesBtn) changesBtn.onclick = () => submitApproval('changes_requested');

    const commentForm = container.querySelector<HTMLFormElement>('#share-comment-form');
    if (commentForm) {
      commentForm.onsubmit = async (e: SubmitEvent) => {
        e.preventDefault();
        const nameInput = container.querySelector<HTMLInputElement>('#share-comment-author')!;
        const contentInput = container.querySelector<HTMLTextAreaElement>('#share-comment-content')!;
        const nameVal = nameInput.value.trim();
        const contentVal = contentInput.value.trim();
        if (!nameVal || !contentVal) {
          toast('Please enter your name and comment', 'error');
          return;
        }
        syncAuthorInputs(nameVal);
        const submitBtn = commentForm.querySelector<HTMLButtonElement>('button[type="submit"]')!;
        submitBtn.disabled = true;
        try {
          await api(`/api/share/${encodeURIComponent(token)}/comments`, {
            method: 'POST',
            body: { author_name: nameVal, content: contentVal },
          });
          toast('Comment sent');
          await load();
        } catch (err) {
          toast((err as ApiError).message, 'error');
          submitBtn.disabled = false;
        }
      };
    }
  }

  await load();
}
