import { asText } from '../spec/values.ts';
import { ICONS, icon } from './icons.ts';
import { api, type ApiData, type ApiError } from './api-request.ts';

export { api, type ApiData, type ApiError, type ApiOptions } from './api-request.ts';

export { ICONS, icon, asText };

export interface AppState {
  serverBuild: typeof import('../spec/build.ts').BUILD | null;
  canUpdate: boolean;
  diagramsEnabled: boolean;
  space: ApiData | null;
  user: ApiData | null;
  needsSetup: boolean;
  ssoEnabled: boolean;
  ssoProviderName: string;
  unreadNotifications: number;
  /** Signups waiting for approval; counted for admins only. */
  pendingUsers: number;
  projects: ApiData[];
  users: ApiData[];
  currentProject: ApiData | null;
  projectMeta: ApiData | null;
  sidebarCollapsed: boolean;
  priorities: { id: number; name: string }[];
  resolutions: { id: number; name: string }[];
  themes: { id: string; name: string; sidebar: string; accent: string; header?: string }[];
}

export const state: AppState = {
  serverBuild: null,
  canUpdate: false,
  diagramsEnabled: false,
  space: null,
  user: null,
  needsSetup: false,
  ssoEnabled: false,
  ssoProviderName: 'SSO',
  unreadNotifications: 0,
  pendingUsers: 0,
  projects: [],
  users: [],
  currentProject: null,
  projectMeta: null,
  sidebarCollapsed: typeof window !== 'undefined' && window.innerWidth <= 820,
  priorities: [
    { id: 2, name: 'High' },
    { id: 3, name: 'Normal' },
    { id: 4, name: 'Low' },
  ],
  resolutions: [
    { id: 0, name: 'Fixed' },
    { id: 1, name: "Won't Fix" },
    { id: 2, name: 'Invalid' },
    { id: 3, name: 'Duplicate' },
    { id: 4, name: 'Cannot Reproduce' },
  ],
  themes: [
    { id: 'indigo', name: 'Indigo', sidebar: '#4655c4', accent: '#3341a8', header: '#eef0fa' },
    { id: 'teal', name: 'Teal', sidebar: '#0d9488', accent: '#0f766e', header: '#eef8f6' },
    { id: 'emerald', name: 'Emerald', sidebar: '#059669', accent: '#047857', header: '#ecfdf5' },
    { id: 'charcoal', name: 'Charcoal', sidebar: '#393939', accent: '#393939', header: '#f0f0f0' },
    { id: 'rose', name: 'Rose', sidebar: '#c97279', accent: '#b0565d' },
    { id: 'navy', name: 'Navy', sidebar: '#3f5f82', accent: '#2d4b6c' },
    { id: 'sky', name: 'Sky Blue', sidebar: '#4f9ac7', accent: '#2f7aa8' },
    { id: 'forest', name: 'Forest', sidebar: '#437c57', accent: '#326344' },
    { id: 'lavender', name: 'Lavender', sidebar: '#7b639b', accent: '#604882' },
    { id: 'warm-orange', name: 'Warm Orange', sidebar: '#d48244', accent: '#b56528' },
  ],
};

/** The signed-in user administers the space: organization settings, users, teams and every project. */
export function isSpaceAdmin(): boolean {
  return state.user?.role === 'admin';
}

/** A share link session, which drags nothing since a drag cannot be hidden like a control. */
export const isShareLink = (): boolean => !!state.user?.link;

/** The signed-in user may change `project`'s settings, members and integrations. */
export function canManageProject(project: ApiData | null | undefined): boolean {
  return project?.my_role === 'admin';
}

/** The notice a screen shows in place of its content when the signed-in user may not use it. */
export function forbiddenHtml(message: string): string {
  return `<div class="card"><div class="empty-state">${esc(message)}</div></div>`;
}

// The bell and inbox share one order. A late response cannot undo a write or a newer applied count.
let unreadRequest = 0;
let appliedUnread = 0;
let unreadSession = 0;
export const beginUnreadRequest = () => ({ order: ++unreadRequest, session: unreadSession, userId: state.user?.id });
export const isCurrentUnreadSession = (request: ReturnType<typeof beginUnreadRequest>) =>
  request.session === unreadSession && request.userId === state.user?.id;

export function resetUnreadNotifications(count: number) {
  unreadSession++;
  setUnreadNotifications(count);
}

export function setUnreadNotifications(count: number, request = beginUnreadRequest()): boolean {
  if (!isCurrentUnreadSession(request) || request.order < appliedUnread) return false;
  appliedUnread = request.order;
  renderUnreadNotifications(count);
  return true;
}

function renderUnreadNotifications(count: number) {
  state.unreadNotifications = Math.max(0, count);
  const button = document.getElementById('nav-notif-btn');
  if (!button) return;
  const badge = button.querySelector<HTMLElement>('.badge-dot');
  if (!state.unreadNotifications) {
    badge?.remove();
    return;
  }
  const dot = badge ?? document.createElement('span');
  dot.className = 'badge-dot';
  dot.textContent = String(state.unreadNotifications);
  if (!badge) button.appendChild(dot);
}

export function toast(message: string, type = 'success'): void {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.setAttribute('role', 'status');
  el.textContent = message;
  root.appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

/** Re-renders a view after a mutation without confusing a refresh failure with the mutation itself. */
export async function refreshView(reload: () => Promise<unknown>): Promise<void> {
  try {
    await reload();
  } catch (err) {
    if ((err as Partial<ApiError>).code === 'MFA_SETUP_REQUIRED') throw err;
    const detail = err instanceof Error && err.message ? ` (${err.message})` : '';
    toast(`Failed to reload the view. Please refresh the page${detail}`, 'error');
  }
}

/**
 * Native <dialog> modal (showModal, closedby="any" + Safari fallback).
 */
export function openModal(title: string, bodyHtml: string, onMount?: (dlg: HTMLDialogElement, close: () => void) => void): () => void {
  const root = document.getElementById('modal-root')!;
  const titleId = `dlg-title-${Date.now()}`;
  root.innerHTML = `
    <dialog class="tasklog-dialog" closedby="any" aria-labelledby="${titleId}">
      <div class="modal-header">
        <h1 id="${titleId}">${esc(title)}</h1>
        <button type="button" class="icon-btn" id="modal-close-btn" aria-label="Close">${ICONS.close}</button>
      </div>
      <div class="modal-body">${bodyHtml}</div>
    </dialog>
  `;
  const dlg = root.querySelector('dialog')!;
  const close = () => {
    if (dlg.open) dlg.close();
    root.innerHTML = '';
  };
  dlg.addEventListener('close', () => {
    root.innerHTML = '';
  });
  root.querySelector<HTMLElement>('#modal-close-btn')!.onclick = close;

  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const outside = (e: PointerEvent) => {
      const r = dlg.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    dlg.addEventListener('pointerdown', (e) => {
      pressedOutside = outside(e);
    });
    dlg.addEventListener('pointerup', (e) => {
      if (pressedOutside && outside(e)) close();
    });
  }

  dlg.showModal();
  if (onMount) onMount(dlg, close);
  return close;
}

/** Returns `src` only when it is safe to render/open in the image lightbox. */
function safeLightboxSrc(src: string | null | undefined): string {
  const s = String(src || '').trim();
  if (!s) return '';
  if (s.startsWith('/') && !s.startsWith('//')) return s;
  if (/^data:image\/(png|jpe?g|gif|webp|avif);base64,/i.test(s)) return s;
  return safeHttpUrl(s);
}

export function openImageLightbox(src: string | null | undefined, title = ''): void {
  const root = document.getElementById('modal-root');
  const safeSrc = safeLightboxSrc(src);
  if (!root || !safeSrc) return;
  root.innerHTML = `
    <dialog class="lightbox-dialog" closedby="any" aria-label="Image preview">
      <div class="lightbox-inner">
        <div class="flex justify-between items-center" style="width:100%;color:#fff;gap:12px;">
          <span class="text-sm" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(title || 'Image preview')}</span>
          <div class="flex items-center gap-2">
            <a href="${esc(safeSrc)}" target="_blank" rel="noopener" class="btn btn-xs" style="background:#333;color:#fff;border-color:#555;">Open in new tab</a>
            <button type="button" class="icon-btn" id="lb-close" style="color:#fff;" aria-label="Close">${ICONS.close}</button>
          </div>
        </div>
        <img src="${esc(safeSrc)}" alt="${esc(title)}" />
      </div>
    </dialog>
  `;
  const dlg = root.querySelector('dialog')!;
  const close = () => {
    if (dlg.open) dlg.close();
    root.innerHTML = '';
  };
  dlg.addEventListener('close', () => {
    root.innerHTML = '';
  });
  root.querySelector<HTMLElement>('#lb-close')!.onclick = close;
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) close();
  });
  dlg.showModal();
}

export function esc(str: unknown): string {
  return asText(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** Returns `url` only when it uses http(s), preventing `javascript:` / `data:` links from API data. */
export function safeHttpUrl(url: unknown): string {
  if (typeof url !== 'string' || !url.trim()) return '';
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : '';
  } catch {
    return '';
  }
}

const pad2 = (n: number) => String(n).padStart(2, '0');
const JA_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const EN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function parseDateValue(str: unknown, dateOnly = false): Date | null {
  if (!str) return null;
  if (str instanceof Date) return Number.isNaN(str.getTime()) ? null : str;
  const raw = asText(str);
  if (!raw) return null;
  const s = dateOnly ? raw.slice(0, 10) : raw;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const [y, m, d] = s.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    return Number.isNaN(dt.getTime()) ? null : dt;
  }
  const iso = dateOnly ? raw : s.includes('T') ? s : s.includes(' ') ? s.replace(' ', 'T') + 'Z' : s;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function formatDateTime(str: unknown): string {
  const d = parseDateValue(str);
  if (!d) return asText(str).replace('T', ' ').replace(/-/g, '/').slice(0, 19);
  return `${d.getFullYear()}/${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function formatDateShort(str: unknown): string {
  if (!str) return '';
  const d = parseDateValue(str, true);
  return d ? `${d.getFullYear()}/${pad2(d.getMonth() + 1)}/${pad2(d.getDate())}` : asText(str).slice(0, 10).replace(/-/g, '/');
}

export function formatDateWithTime(date: unknown, time: unknown): string {
  const day = formatDateShort(date);
  return day && time ? `${day} ${asText(time)}` : day;
}

export function formatMonthDayJa(str: string | null | undefined): string {
  if (!str) return '';
  const d = parseDateValue(str, true);
  return d ? `${EN_MONTHS[d.getMonth()]} ${d.getDate()}` : str;
}

export function formatDateHeaderJa(ymd: string | null | undefined): string {
  if (!ymd) return '';
  const d = parseDateValue(ymd, true);
  return d ? `${d.getFullYear()}/${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} (${JA_DAYS[d.getDay()]})` : ymd;
}

export function formatRelativeTimeJa(str: unknown): string {
  const d = parseDateValue(str);
  if (!d) return formatDateTime(str);
  const diffSec = Math.floor((Date.now() - d.getTime()) / 1000);
  if (diffSec < 60) return 'just now';
  if (diffSec <= 89) return '1 min ago';
  const min = Math.round(diffSec / 60);
  if (min <= 44) return `${Math.max(1, min)} min ago`;
  if (min <= 89) return '1 hr ago';
  const hr = Math.round(diffSec / 3600);
  if (hr <= 21) return `${Math.max(1, hr)} hr ago`;
  if (hr <= 35) return '1 day ago';
  const day = Math.round(diffSec / 86400);
  if (day <= 25) return `${Math.max(1, day)} days ago`;
  if (day <= 45) return '1 mo ago';
  const mon = Math.round(day / 30);
  if (mon <= 10) return `${Math.max(1, mon)} mo ago`;
  if (mon <= 17) return '1 yr ago';
  return `${Math.max(1, Math.round(day / 365))} yr ago`;
}

export function isOverdue(dueDate: unknown, isClosed: unknown): boolean {
  if (!dueDate || isClosed) return false;
  const raw = asText(dueDate);
  if (!raw) return false;
  const now = new Date();
  const today = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
  return raw.slice(0, 10) < today;
}

export function flameIconHtml(): string {
  return `<span class="flame-icon" title="Overdue">${ICONS.flame}</span>`;
}

export function priorityIconHtml(priorityId: number): string {
  if (priorityId === 2) {
    return `<span class="priority-icon priority-2" title="High">${ICONS.arrowUp}</span>`;
  }
  if (priorityId === 4) {
    return `<span class="priority-icon priority-4" title="Low">${ICONS.arrowDown}</span>`;
  }
  return `<span class="priority-icon priority-3" title="Normal">${ICONS.arrowRight}</span>`;
}

export function priorityLabel(priorityId: number): string {
  return priorityId === 2 ? 'High' : priorityId === 4 ? 'Low' : 'Normal';
}

/** Category names of an issue, primary first, joined by `, `; empty when none are set. */
export function categoryNamesHtml(issue: ApiData): string {
  const list: ApiData[] = Array.isArray(issue?.categories) ? issue.categories : issue?.category_name ? [{ name: issue.category_name }] : [];
  return list.map((c) => esc(c.name)).join('<span class="text-muted">, </span>');
}

export function safeColor(color: unknown, fallback = '#4655C4'): string {
  const s = typeof color === 'string' ? color.trim() : '';
  return /^#[0-9a-fA-F]{3}([0-9a-fA-F]{3}|[0-9a-fA-F]{5})?$/.test(s) ? s : fallback;
}

export function avatarHtml(name: string | null | undefined, color = '#4655C4', sizeClass = ''): string {
  const initial = (name || '?').trim().slice(0, 1).toUpperCase();
  return `<span class="avatar ${sizeClass}" style="background:${safeColor(color)}" title="${esc(name || '')}">${esc(initial)}</span>`;
}

/**
 * Copies `text` and says `done`. The clipboard exists only in a secure context (HTTPS or localhost); elsewhere,
 * or when the browser refuses the write, it says that nothing was copied.
 */
export async function copyText(text: string, done: string): Promise<void> {
  try {
    if (!window.isSecureContext) throw new Error('The clipboard needs a secure context');
    await navigator.clipboard.writeText(text);
    toast(done);
  } catch (err) {
    console.error('Clipboard write failed:', err);
    toast('Could not copy. Please check that the page is open over HTTPS and that your browser allows clipboard access.', 'error');
  }
}

export function activityVerbParts(type: number): { noun: string; label: string; color: string } {
  const map: Partial<Record<number, { noun: string; label: string; color: string }>> = {
    1: { noun: 'issue', label: 'Added', color: 'var(--brand-primary)' },
    2: { noun: 'issue', label: 'Updated', color: 'var(--brand-primary)' },
    3: { noun: 'issue', label: 'Commented', color: 'var(--brand-primary)' },
    4: { noun: 'issue', label: 'Deleted', color: 'var(--brand-primary)' },
    5: { noun: 'Wiki', label: 'Added', color: 'var(--brand-primary)' },
    6: { noun: 'Wiki', label: 'Updated', color: 'var(--brand-primary)' },
    8: { noun: 'file', label: 'Added', color: 'var(--brand-primary)' },
    12: { noun: 'Git', label: 'Pushed', color: '#6754b5' },
    18: { noun: 'pull request', label: 'Created', color: '#2da44e' },
    19: { noun: 'pull request', label: 'Updated', color: '#8250df' },
  };
  return map[type] || { noun: 'issue', label: 'Updated', color: 'var(--brand-primary)' };
}

export function optionsHtml(
  items: ApiData[],
  selected: unknown = '',
  getValue: (item: ApiData) => unknown = (item) => item.id,
  getLabel: (item: ApiData) => unknown = (item) => item.name
): string {
  const sel = asText(selected);
  return items
    .map((item) => {
      const val = asText(getValue(item));
      return `<option value="${esc(val)}" ${val === sel ? 'selected' : ''}>${esc(getLabel(item) ?? '')}</option>`;
    })
    .join('');
}

export function toggleAnchoredMenu(e: MouseEvent, html: string, minWidth = '180px'): HTMLElement | null {
  e.stopPropagation();
  const host = (e.currentTarget as HTMLElement).parentElement!;
  const existing = host.querySelector('.dropdown-menu');
  if (existing) {
    existing.remove();
    return null;
  }
  const menu = document.createElement('div');
  menu.className = 'dropdown-menu align-right';
  menu.style.minWidth = minWidth;
  menu.innerHTML = html;
  host.appendChild(menu);
  return menu;
}

export function bindSelectOnClick(root: ParentNode): void {
  root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('[data-select-on-click]').forEach((el) => {
    el.onclick = () => el.select();
  });
}

export function bindStarButtons(root: ParentNode): void {
  root.querySelectorAll<HTMLElement>('[data-star-type]').forEach((btn) => {
    btn.onclick = async (e: MouseEvent) => {
      e.stopPropagation();
      try {
        const res = await api('/api/stars', {
          method: 'POST',
          body: { target_type: btn.dataset.starType, target_id: Number(btn.dataset.starId) },
        });
        btn.classList.add('starred');
        const span = btn.querySelector('span');
        if (span) span.textContent = res.count;
      } catch (err) {
        toast((err as ApiError).message, 'error');
      }
    };
  });
}

let aiPanelPromise: Promise<typeof import('./views/ai-panel.ts')> | null = null;
export function loadAiPanel() {
  return (aiPanelPromise ??= import('./views/ai-panel.ts'));
}
export async function openAiDrawer(presetMessage: string | null | undefined = null): Promise<void> {
  const mod = await loadAiPanel();
  mod.toggleAiDrawer(presetMessage);
}
export async function clearAiIfLoaded(): Promise<void> {
  if (!aiPanelPromise) return;
  const mod = await aiPanelPromise;
  mod.clearAiConversations();
}

export function navigate(path: string): void {
  if (location.pathname + location.search !== path) {
    history.pushState({}, '', path);
  }
  window.dispatchEvent(new CustomEvent('tasklog:navigate'));
}
