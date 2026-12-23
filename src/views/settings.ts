import {
  api,
  bindSelectOnClick,
  state,
  esc,
  safeColor,
  toast,
  refreshView,
  openModal,
  navigate,
  copyText,
  avatarHtml,
  formatDateTime,
  ICONS,
  isSpaceAdmin,
  canManageProject,
  optionsHtml,
} from '../api.ts';
import type { ApiData } from '../api.ts';
import { decodeCsvBytes } from '../csv-encoding.ts';
import { CUSTOM_FIELD_TYPE_LABELS } from './custom-fields.ts';
import { renderRecurringIssuesPanel } from './recurring-issues.ts';
import { bindSettingsLists, categorySettingsHtml, readProject, statusTableHtml } from './settings-lists.ts';
import '../css/apikeys.css';
import '../css/share.css';

const PROJECT_FEATURES: [string, string][] = [
  ['chart_enabled', 'Enable Charts (Gantt Chart and Burndown Chart)'],
  ['subtasking_enabled', 'Enable Subtasks'],
  ['wiki_enabled', 'Enable Wiki'],
  ['files_enabled', 'Enable File Sharing (Cloudflare R2)'],
  ['git_enabled', 'Enable Git (GitHub Integration)'],
];

export async function renderProjectSettings(
  container: HTMLElement,
  projectKey: string,
  projectId: number,
  reloadMeta: (() => Promise<unknown>) | null | undefined,
  initialTab = 'general'
) {
  let tab = initialTab || 'general';

  const navItems = [
    { id: 'general', label: 'General' },
    { id: 'members', label: 'Members' },
    { id: 'theme', label: 'Theme' },
    { id: 'types', label: 'Issue Types' },
    { id: 'statuses', label: 'Statuses' },
    { id: 'categories', label: 'Categories' },
    { id: 'milestones', label: 'Versions / Milestones' },
    { id: 'templates', label: 'Issue Templates' },
    { id: 'recurring', label: 'Recurring Issues' },
    { id: 'custom', label: 'Custom Fields' },
    { id: 'integrations', label: 'Integrations / Webhooks' },
    { id: 'share', label: 'Share Links' },
    { id: 'migration', label: 'Import / Export' },
  ];

  async function load() {
    const [meta, allUsersRes, teamsRes, whRes] = await Promise.all([
      readProject(projectKey, projectId),
      tab === 'members' ? api('/api/users') : Promise.resolve({ users: [] }),
      tab === 'members' ? api('/api/teams') : Promise.resolve({ teams: [] }),
      tab === 'integrations' ? api(`/api/projects/${encodeURIComponent(projectKey)}/webhooks`) : Promise.resolve({ webhooks: [] }),
    ]);
    // The read waits for the saves before it. When the page was left meanwhile, the project in view is another's to set.
    if (!container.isConnected) return;
    state.projectMeta = meta;
    const allUsers = allUsersRes.users || [];
    const teams: ApiData[] = teamsRes.teams || [];
    const p = meta.project;

    let bodyHtml = '';
    if (tab === 'general') {
      bodyHtml = `
        <div class="flex justify-between items-start mb-3" style="flex-wrap:wrap;gap:10px;">
          <div>
            <h2 style="margin:0 0 4px;font-size:17px;">General Settings</h2>
            <a href="/projects/${esc(projectKey)}" data-nav="/projects/${esc(projectKey)}" class="text-xs" style="display:inline-flex;align-items:center;gap:4px;">${ICONS.undo} Back to Project Home</a>
          </div>
          <a href="/api/projects/${encodeURIComponent(projectKey)}/export/json" class="btn" title="Includes issues, comments, Wiki, issue types, statuses, categories, milestones, custom fields, related issues, and members. Excludes files, documents, templates, webhooks, and Git integrations.">Export Project as JSON</a>
        </div>

        <form id="proj-general-form" style="max-width:640px;">
          <div class="form-group">
            <label class="form-label">Project Name <span style="color:#d9383a;">*</span></label>
            <input class="form-control" name="name" value="${esc(p.name)}" required />
          </div>
          <div class="form-group">
            <label class="form-label">Project Key <span style="color:#d9383a;">*</span></label>
            <input class="form-control" disabled value="${esc(p.project_key)}" style="background:#f5f5f5;" />
            <div class="text-xs text-muted mt-2">The project key is used in issue keys (e.g., ${esc(p.project_key)}-1) and URLs.</div>
          </div>
          <div class="form-group">
            <label class="form-label">Project Description</label>
            <textarea class="form-control" name="description" style="min-height:80px;">${esc(p.description || '')}</textarea>
          </div>
          <div class="form-group">
            <label class="form-label">Icon Color</label>
            <input type="color" name="icon_color" value="${esc(p.icon_color || '#4655C4')}" style="width:54px;height:34px;border:1px solid #ccc;border-radius:4px;" />
          </div>

          <hr style="border:none;border-top:1px solid #e5e5e5;margin:20px 0;" />

          ${PROJECT_FEATURES.map(
            ([name, label]) => `<div class="form-group">
            <label class="flex items-center gap-2" style="cursor:pointer;font-weight:600;">
              <input type="checkbox" name="${name}" ${p[name] !== 0 ? 'checked' : ''} /> ${label}
            </label>
          </div>`
          ).join('')}

          <div class="flex justify-between items-center mt-3" style="padding-top:16px;border-top:1px solid #e5e5e5;">
            <button type="button" class="btn btn-danger btn-sm" id="del-project-btn">Delete Project</button>
            <button type="submit" class="btn btn-primary" style="min-width:110px;">Save</button>
          </div>
        </form>
      `;
    } else if (tab === 'members') {
      const memberIds = new Set(meta.members.map((m: ApiData) => m.id));
      const candidates = allUsers.filter((u: ApiData) => !memberIds.has(u.id));
      bodyHtml = `
        <h2 style="margin:0 0 14px;font-size:17px;">Members (${meta.members.length})</h2>
        ${
          candidates.length
            ? `<form id="add-member-form" class="flex gap-2 mb-3" style="max-width:600px;">
                <select class="form-control" name="user_id" style="flex:1;">
                  ${candidates.map((u: ApiData) => `<option value="${u.id}">${esc(u.name)} (${esc(u.email)})</option>`).join('')}
                </select>
                <select class="form-control" name="role" style="width:150px;">
                  <option value="member">Member</option>
                  <option value="admin">Project Admin</option>
                </select>
                <button type="submit" class="btn btn-primary">Add</button>
              </form>`
            : '<p class="text-xs text-muted mb-3">All users in the space are already members. Add new users under Space Settings -> Users.</p>'
        }
        ${
          teams.length
            ? `<form id="add-team-form" class="flex gap-2 mb-3" style="max-width:600px;">
                <select class="form-control" name="team_id" style="flex:1;" aria-label="Team">
                  ${teams.map((t) => `<option value="${t.id}">${esc(t.name)} (${t.members.length})</option>`).join('')}
                </select>
                <button type="submit" class="btn">Add Team Members</button>
              </form>
              <p class="text-xs text-muted mb-3">Adds current members of the selected team with the Member role. Users who join the team later are not added automatically.</p>`
            : ''
        }
        <table class="data-table" style="border:1px solid #e5e5e5;">
          <thead><tr><th>User</th><th>Email</th><th>Role</th><th style="width:86px;">Actions</th></tr></thead>
          <tbody>
            ${meta.members
              .map(
                (m: ApiData) => `
              <tr>
                <td><div class="flex items-center gap-2">${avatarHtml(m.name, m.avatar_color, 'avatar-sm')} <strong>${esc(m.name)}</strong></div></td>
                <td class="text-muted">${esc(m.email)}</td>
                <td>${m.role === 'admin' ? 'Admin' : m.role === 'guest' ? 'Guest' : 'Member'}</td>
                <td><button type="button" class="btn btn-xs" data-rm-mem="${m.id}">Remove</button></td>
              </tr>
            `
              )
              .join('')}
          </tbody>
        </table>
      `;
    } else if (tab === 'theme') {
      const currentTheme = p.theme || 'indigo';
      bodyHtml = `
        <h2 style="margin:0 0 6px;font-size:17px;">Theme</h2>
        <p class="text-sm text-muted mb-3">Choose an accent color for this project (applied immediately on click).</p>
        <div class="theme-swatch-grid">
          ${state.themes
            .map(
              (t) => `
            <button type="button" class="theme-swatch-card ${currentTheme === t.id ? 'active' : ''}" data-pick-theme="${t.id}">
              <div class="theme-swatch-preview">
                <div style="width:36%;background:#fff;border-right:1px solid #dee2e6;padding:4px 4px 0;"><div style="width:8px;height:8px;border-radius:2px;background:${t.sidebar};margin-bottom:6px;"></div><div style="height:8px;border-radius:2px;background:color-mix(in srgb, ${t.sidebar} 30%, #fff);"></div></div>
                <div style="flex:1;background:#f1f3f5;display:flex;flex-direction:column;">
                  <div style="height:12px;background:#fff;border-bottom:1px solid #dee2e6;"></div>
                  <div style="flex:1;padding:6px;"><div style="height:8px;width:65%;background:#fff;border:1px solid #dcdcdc;border-radius:2px;"></div></div>
                </div>
              </div>
              <div style="font-weight:700;font-size:12px;color:#222;">${esc(t.name)}</div>
              <div class="text-xs text-muted" style="display:inline-flex;align-items:center;gap:3px;">${currentTheme === t.id ? `${ICONS.check} Active` : t.id}</div>
            </button>
          `
            )
            .join('')}
        </div>
      `;
    } else if (tab === 'types') {
      bodyHtml = `
        <h2 style="margin:0 0 14px;font-size:17px;">Issue Types</h2>
        <form id="add-type-form" class="flex gap-2 mb-3" style="max-width:440px;">
          <input class="form-control" name="name" required placeholder="New issue type (e.g., Improvement)" />
          <input type="color" name="color" value="#1C7ED6" style="width:46px;height:34px;border:1px solid #ccc;border-radius:4px;" />
          <button type="submit" class="btn btn-primary">Add</button>
        </form>
        <table class="data-table" style="max-width:560px;border:1px solid #e5e5e5;">
          <thead><tr><th>Issue Type</th><th>Color</th><th style="width:86px;">Actions</th></tr></thead>
          <tbody>
            ${meta.issueTypes.map((t: ApiData) => `<tr><td><span class="pill pill-type" style="--pill:${safeColor(t.color, '#1C7ED6')}">${esc(t.name)}</span></td><td class="text-xs text-muted"><code>${esc(t.color)}</code></td><td><button type="button" class="btn btn-xs" data-del-type="${t.id}">Delete</button></td></tr>`).join('')}
          </tbody>
        </table>
      `;
    } else if (tab === 'statuses') {
      bodyHtml = `
        <h2 style="margin:0 0 14px;font-size:17px;">Statuses</h2>
        <form id="add-status-form" class="flex gap-2 mb-3 items-center" style="flex-wrap:wrap;max-width:740px;">
          <input class="form-control" name="name" required placeholder="New status (e.g., ICEBOX / In Review)" style="flex:1;min-width:200px;" />
          <input type="color" name="color" value="#687076" style="width:46px;height:34px;border:1px solid #ccc;border-radius:4px;" />
          <label class="text-xs flex items-center gap-1" style="cursor:pointer;"><input type="checkbox" name="is_closed" /> Closed</label>
          <label class="text-xs flex items-center gap-1" style="cursor:pointer;"><input type="checkbox" name="hidden_on_board" /> Hide on Board</label>
          <button type="submit" class="btn btn-primary">Add</button>
        </form>
        ${statusTableHtml(meta.statuses)}
      `;
    } else if (tab === 'categories') {
      bodyHtml = `
        <h2 style="margin:0 0 14px;font-size:17px;">Categories</h2>
        ${categorySettingsHtml(meta.categories)}
      `;
    } else if (tab === 'milestones') {
      bodyHtml = `
        <h2 style="margin:0 0 14px;font-size:17px;">Versions / Milestones</h2>
        <form id="add-ms-form" class="flex gap-2 mb-3" style="flex-wrap:wrap;max-width:680px;">
          <input class="form-control" name="name" required placeholder="Milestone name (e.g., v1.2 Release)" style="flex:1;min-width:180px;" />
          <input class="form-control" type="date" name="start_date" style="width:148px;" title="Start Date" />
          <input class="form-control" type="date" name="release_due_date" style="width:148px;" title="Release Due Date" />
          <button type="submit" class="btn btn-primary">Add</button>
        </form>
        <table class="data-table" style="max-width:680px;border:1px solid #e5e5e5;">
          <thead><tr><th>Name</th><th>Start Date</th><th>Release Due Date</th><th style="width:86px;">Actions</th></tr></thead>
          <tbody>
            ${meta.milestones.map((m: ApiData) => `<tr><td><strong>${esc(m.name)}</strong></td><td>${esc(m.start_date || '-')}</td><td>${esc(m.release_due_date || '-')}</td><td><button type="button" class="btn btn-xs" data-del-ms="${m.id}">Delete</button></td></tr>`).join('') || '<tr><td colspan="4" class="text-muted">None registered</td></tr>'}
          </tbody>
        </table>
      `;
    } else if (tab === 'templates') {
      const tpls = meta.templates || [];
      bodyHtml = `
        <h2 style="margin:0 0 8px;font-size:17px;">Issue Templates (${tpls.length})</h2>
        <p class="text-sm text-muted mb-3">Manage templates to fill in summary, description, priority, and assignee with one click when creating an issue.</p>
        <form id="add-template-form" class="card card-body mb-3" style="max-width:680px;">
          <div class="flex gap-2 mb-2" style="flex-wrap:wrap;">
            <input class="form-control" name="name" required placeholder="Template name (e.g., Bug Report / Release Checklist)" style="flex:1;min-width:200px;" />
            <select class="form-control" name="issue_type_id" style="width:150px;">
              <option value="">Issue Type (none)</option>
              ${optionsHtml(meta.issueTypes)}
            </select>
            <select class="form-control" name="default_priority_id" style="width:110px;">
              ${state.priorities.map((pr) => `<option value="${pr.id}" ${pr.id === 3 ? 'selected' : ''}>Priority: ${esc(pr.name)}</option>`).join('')}
            </select>
            <select class="form-control" name="default_assignee_id" style="width:170px;">
              <option value="">Assignee (none)</option>
              ${meta.members.map((m: ApiData) => `<option value="${m.id}">Assignee: ${esc(m.name)}</option>`).join('')}
            </select>
          </div>
          <div class="form-group mb-2">
            <input class="form-control" name="summary_template" placeholder="Summary template (e.g., [Bug] Error on ... screen)" />
          </div>
          <div class="form-group mb-2">
            <textarea class="form-control" name="description_template" style="min-height:110px;" placeholder="Description template (Markdown supported)"></textarea>
          </div>
          <button type="submit" class="btn btn-primary btn-sm">Add Template</button>
        </form>
        <table class="data-table" style="max-width:740px;border:1px solid #e5e5e5;">
          <thead><tr><th>Template Name</th><th>Summary Template</th><th>Assignee</th><th style="width:86px;">Actions</th></tr></thead>
          <tbody>
            ${
              tpls.length
                ? tpls
                    .map(
                      (t: ApiData) => `<tr>
                    <td><strong>${esc(t.name)}</strong></td>
                    <td class="text-xs text-muted">${esc(t.summary_template || '-')}</td>
                    <td class="text-xs">${esc(meta.members.find((m: ApiData) => m.id === t.default_assignee_id)?.name || '')}</td>
                    <td><button type="button" class="btn btn-xs" data-del-tpl="${t.id}">Delete</button></td>
                  </tr>`
                    )
                    .join('')
                : '<tr><td colspan="4" class="text-muted">No templates registered yet.</td></tr>'
            }
          </tbody>
        </table>
      `;
    } else if (tab === 'custom') {
      bodyHtml = `
        <h2 style="margin:0 0 14px;font-size:17px;">Custom Fields</h2>
        <p class="text-sm text-muted" style="margin:0 0 10px;">Added fields appear in issue creation and edit forms as well as on the issue detail page.</p>
        <form id="add-cf-form" class="mb-3" style="max-width:600px;">
          <div class="flex gap-2" style="flex-wrap:wrap;">
            <input class="form-control" name="name" required placeholder="Field name (e.g., Environment / Customer)" style="flex:1;" />
            <select class="form-control" name="field_type" id="cf-type-sel" style="width:140px;">
              ${Object.entries(CUSTOM_FIELD_TYPE_LABELS)
                .map(([value, label]) => `<option value="${value}">${label}</option>`)
                .join('')}
            </select>
            <label class="flex items-center gap-1 text-sm"><input type="checkbox" name="required" /> Required</label>
            <button type="submit" class="btn btn-primary">Add</button>
          </div>
          <textarea class="form-control mt-2" name="options" id="cf-options-in" style="display:none;min-height:80px;" placeholder="Enter one option per line"></textarea>
        </form>
        <table class="data-table" style="max-width:600px;border:1px solid #e5e5e5;">
          <thead><tr><th>Field Name</th><th>Type</th><th>Required</th><th style="width:86px;">Actions</th></tr></thead>
          <tbody>
            ${
              (meta.customFields || [])
                .map(
                  (cf: ApiData) =>
                    `<tr><td><strong>${esc(cf.name)}</strong></td><td>${esc(CUSTOM_FIELD_TYPE_LABELS[cf.field_type] || cf.field_type)}${cf.field_type === 'select' ? `<div class="text-xs text-muted">${esc((cf.options || []).join(' / '))}</div>` : ''}</td><td>${cf.required ? 'Required' : ''}</td><td><button type="button" class="btn btn-xs" data-del-cf="${cf.id}">Delete</button></td></tr>`
                )
                .join('') || '<tr><td colspan="4" class="text-muted">No custom fields registered.</td></tr>'
            }
          </tbody>
        </table>
      `;
    } else if (tab === 'integrations') {
      const webhooks = whRes.webhooks || [];
      const eventOptions = [
        ['issue.created', 'Issue created'],
        ['issue.updated', 'Issue updated'],
        ['issue.commented', 'Issue commented'],
        ['issue.deleted', 'Issue deleted'],
        ['wiki.created', 'Wiki created'],
        ['wiki.updated', 'Wiki updated'],
        ['file.uploaded', 'File uploaded'],
      ];
      bodyHtml = `
        <h2 style="margin:0 0 12px;font-size:17px;">Integrations &amp; Outbound Webhooks</h2>

        <!-- Outbound Webhooks (Slack / Discord / Generic JSON) -->
        <div class="card mb-3" style="max-width:820px;">
          <div class="card-header">
            <span style="display:inline-flex;align-items:center;gap:6px;">${ICONS.webhook} Outbound Webhooks (Slack / Discord / Generic JSON)</span>
            <span class="text-xs text-muted">${webhooks.length} registered</span>
          </div>
          <div class="card-body">
            <p class="text-xs text-muted" style="margin-top:0;">Automatically POST notifications to Slack, Discord, or any HTTPS endpoint on issue, comment, Wiki, or file events (HMAC-SHA256 signing supported).</p>
            <form id="add-webhook-form" style="padding:12px;background:#fafafa;border:1px solid #e5e5e5;border-radius:4px;margin-bottom:14px;">
              <div class="flex gap-2 mb-2" style="flex-wrap:wrap;">
                <input class="form-control" name="name" required placeholder="Webhook name (e.g., Slack #dev)" style="flex:1;min-width:180px;" />
                <select class="form-control" name="payload_format" style="width:170px;">
                  <option value="slack">Slack Incoming Webhook</option>
                  <option value="discord">Discord Webhook</option>
                  <option value="json">Generic JSON</option>
                </select>
              </div>
              <div class="flex gap-2 mb-2" style="flex-wrap:wrap;">
                <input class="form-control" name="url" type="url" required placeholder="https://hooks.slack.com/services/... or https://..." style="flex:2;min-width:240px;" />
                <input class="form-control" name="secret" placeholder="Signing secret (optional)" style="flex:1;min-width:150px;" />
              </div>
              <div class="flex gap-3 mb-2" style="flex-wrap:wrap;">
                ${eventOptions
                  .map(
                    ([ev, lbl]) =>
                      `<label class="text-xs flex items-center gap-1" style="cursor:pointer;"><input type="checkbox" name="events" value="${ev}" checked /> ${esc(lbl)}</label>`
                  )
                  .join('')}
              </div>
              <button type="submit" class="btn btn-primary btn-sm">${ICONS.plus} Add Webhook</button>
            </form>

            ${
              webhooks.length
                ? `<table class="data-table" style="border:1px solid #e5e5e5;">
                    <thead><tr><th>Name / URL</th><th style="width:82px;">Format</th><th style="width:110px;">Last Delivery</th><th style="width:200px;">Actions</th></tr></thead>
                    <tbody>
                      ${webhooks
                        .map(
                          (w: ApiData) => `
                        <tr>
                          <td>
                            <div style="font-weight:700;">${esc(w.name)} ${w.active ? '' : '<span class="text-xs text-muted">(Paused)</span>'}</div>
                            <div class="text-xs text-muted" style="word-break:break-all;">${esc(w.url)}</div>
                          </td>
                          <td><code>${esc(w.payload_format)}</code></td>
                          <td class="text-xs">
                            ${
                              w.last_status
                                ? `<span style="color:${w.last_status >= 200 && w.last_status < 300 ? '#00836b' : '#d9383a'};font-weight:700;">HTTP ${w.last_status}</span>`
                                : w.last_error
                                  ? `<span style="color:#d9383a;" title="${esc(w.last_error)}">Unknown</span>`
                                  : '<span class="text-muted">Never sent</span>'
                            }
                          </td>
                          <td>
                            <div class="flex gap-1" style="flex-wrap:wrap;">
                              <button type="button" class="btn btn-xs" data-test-wh="${w.id}">${ICONS.send} Test</button>
                              <button type="button" class="btn btn-xs" data-log-wh="${w.id}">History</button>
                              <button type="button" class="btn btn-xs" data-toggle-wh="${w.id}" data-wh-active="${w.active ? '1' : '0'}">${w.active ? 'Pause' : 'Resume'}</button>
                              <button type="button" class="btn btn-xs" data-del-wh="${w.id}" style="color:#d9383a;">Delete</button>
                            </div>
                          </td>
                        </tr>
                      `
                        )
                        .join('')}
                    </tbody>
                  </table>`
                : '<div class="text-xs text-muted">No outbound webhooks registered yet.</div>'
            }
          </div>
        </div>

        <!-- GitHub Integration -->
        <div class="card card-body mb-3" style="max-width:820px;">
          <div class="flex justify-between items-center mb-2">
            <strong>Connected GitHub Repositories (${(meta.githubRepos || []).length})</strong>
            <a href="/projects/${esc(projectKey)}/git" data-nav="/projects/${esc(projectKey)}/git" class="btn btn-primary btn-sm">Manage Repositories in Git</a>
          </div>
          ${
            (meta.githubRepos || []).length
              ? meta.githubRepos
                  .map(
                    (r: ApiData) =>
                      `<div style="padding:7px 0;border-top:1px solid #ececec;"><strong>${esc(r.owner)}/${esc(r.repo)}</strong> <span class="text-xs text-muted">(branch: ${esc(r.default_branch)})</span></div>`
                  )
                  .join('')
              : '<div class="text-xs text-muted">No repositories connected yet.</div>'
          }
          <div class="auth-hint mt-2">
            <strong>GitHub Incoming Webhook URL:</strong> <code>${esc(location.origin)}/api/webhooks/github</code>
          </div>
        </div>

        <!-- Inbound Email-to-Issue -->
        <div class="card card-body" style="max-width:820px;">
          <div style="font-weight:700;margin-bottom:6px;display:flex;align-items:center;gap:6px;">${ICONS.mail} Email-to-Issue</div>
          <p class="text-xs text-muted" style="margin:0;">Emails sent to <code>issues+${esc(projectKey.toLowerCase())}@&lt;mail-domain&gt;</code> create issues in this project. The mail domain comes from <code>email.from</code> in <code>void.config.ts</code> and is configured on <code>void deploy</code>. If the domain is the zone apex, <code>${esc(projectKey.toLowerCase())}@&lt;domain&gt;</code> is also accepted. Including an issue key like <code>[${esc(projectKey)}-12]</code> in the subject appends the email as a comment on that issue.</p>
        </div>
      `;
    } else if (tab === 'migration') {
      bodyHtml = `
        <h2 style="margin:0 0 14px;font-size:17px;">Import / Export Data</h2>
        <div class="flex" style="flex-direction:column;gap:16px;max-width:780px;">
          <div class="card">
            <div class="card-header"><span>1. Project JSON Export &amp; Import</span></div>
            <div class="card-body">
              <p class="text-sm text-muted" style="margin-top:0;">Export this project as <code>tasklog-export-v1</code> JSON. Import supports both single-project (<code>tasklog-export-v1</code>) and multi-project (<code>tasklog-space-export-v1</code>) formats.</p>
              <div class="flex gap-2 items-center" style="flex-wrap:wrap;">
                <a class="btn btn-sm" href="/api/projects/${encodeURIComponent(projectKey)}/export/json">${ICONS.upload} Export Project as JSON</a>
                <label class="btn btn-primary btn-sm" style="cursor:pointer;">
                  ${ICONS.download} Import from JSON (Single / Multi-Project)
                  <input type="file" id="mig-json-file" accept=".json" style="display:none;" />
                </label>
                <a href="/space-settings?tab=api" data-nav="/space-settings?tab=api" class="btn btn-sm">${ICONS.key} Manage API Keys</a>
              </div>
              <p class="text-xs text-muted" style="margin:10px 0 0;">JSON includes issues, comments (including change history), Wiki, issue types, statuses, categories, milestones, custom fields, related issues, and members. Excludes files, documents, templates, webhooks, and Git integrations.</p>
            </div>
          </div>

          <div class="card">
            <div class="card-header"><span>2. Issue CSV Import (UTF-8 / Shift_JIS)</span></div>
            <div class="card-body flex gap-3 items-center" style="flex-wrap:wrap;">
              <label class="btn btn-sm" style="cursor:pointer;">
                ${ICONS.file} Import Issue CSV (append to this project)
                <input type="file" id="mig-csv-file" accept=".csv" style="display:none;" />
              </label>
              <p class="text-xs text-muted" style="margin:0;flex-basis:100%;">The <code>Summary</code> (or <code>件名</code>) column is required. Description, issue type, status, priority, resolution, assignee, category, milestone, start date, due date, estimated hours, actual hours, parent issue, and custom field columns are mapped automatically.</p>
            </div>
          </div>

          <div class="card">
            <div class="card-header"><span>3. Migrate from Backlog (CSV / Local CLI)</span></div>
            <div class="card-body">
              <p class="text-sm text-muted" style="margin-top:0;">To migrate issues only, export CSV (Shift_JIS / UTF-8) from the Backlog issue list and upload it using "Import Issue CSV" above.</p>
              <p class="text-sm text-muted">To migrate comments, change history, Wiki, subtasks, custom fields, and members, run the <code>tasklog</code> CLI locally to export portable JSON from the Backlog API v2 (read-only) or import directly into Tasklog. Your Backlog API key is sent only from your local machine and never passed to the Tasklog server (attachment bodies, shared file bodies, and related issue links are excluded).</p>
              <div class="text-xs text-muted" style="margin:8px 0 4px;">To export JSON locally and import via "Import from JSON" above:</div>
              <pre style="margin:0 0 10px;padding:10px;background:#f7f7f7;border:1px solid #e5e5e5;border-radius:4px;font-size:12px;overflow:auto;"><code>BACKLOG_API_KEY=... tasklog import backlog --domain example.backlog.com -p PROJ -o proj-export.json</code></pre>
              <div class="text-xs text-muted" style="margin:0 0 4px;">To import directly after running <code>tasklog auth login</code>:</div>
              <pre style="margin:0 0 10px;padding:10px;background:#f7f7f7;border:1px solid #e5e5e5;border-radius:4px;font-size:12px;overflow:auto;"><code>BACKLOG_API_KEY=... tasklog import backlog --domain example.backlog.com -p PROJ</code></pre>
              <p class="text-xs text-muted" style="margin:0;">Backlog is a registered trademark of Nulab Inc. Tasklog is not affiliated with or endorsed by Nulab Inc.</p>
            </div>
          </div>

          <div class="card">
            <div class="card-header"><span>4. Migrate from Jooto (Local CLI)</span></div>
            <div class="card-body">
              <p class="text-sm text-muted" style="margin-top:0;">Create a new project from Jooto CSV files or the public API. Lists become statuses and tasks become issues, including checklists and comments. CSV exports do not include attachment file bodies.</p>
              <p class="text-sm text-muted">For the legacy format, pass a single CSV. For the new format with comments, pass the tasks CSV followed by the comments CSV.</p>
              <div class="text-xs text-muted" style="margin:8px 0 4px;">Preview counts and warnings first, then save JSON to import via "Import from JSON" above:</div>
              <pre style="margin:0 0 10px;padding:10px;background:#f7f7f7;border:1px solid #e5e5e5;border-radius:4px;font-size:12px;overflow:auto;"><code>tasklog import jooto tasks.csv --dry-run
tasklog import jooto tasks.csv -o site.json</code></pre>
              <div class="text-xs text-muted" style="margin:0 0 4px;">To import directly after running <code>tasklog auth login</code> (new format example):</div>
              <pre style="margin:0;padding:10px;background:#f7f7f7;border:1px solid #e5e5e5;border-radius:4px;font-size:12px;overflow:auto;"><code>tasklog import jooto tasks.csv comments.csv --target-key SITE</code></pre>
              <p class="text-sm text-muted" style="margin-bottom:0;">For the public API, set <code>JOOTO_API_KEY</code> and list projects with <code>tasklog import jooto --api --list-projects</code>. SQLite/ZIP organization exports are experimentally supported. Run <code>tasklog import jooto --help</code> for details.</p>
            </div>
          </div>
        </div>
      `;
    }

    container.innerHTML = `
      <div class="settings-2pane">
        <aside class="settings-nav-pane">
          <div class="settings-nav-group-title">${ICONS.settings} Project Settings</div>
          ${navItems
            .map(
              (n) =>
                `<button type="button" class="settings-nav-item ${tab === n.id ? 'active' : ''}" data-stab="${n.id}">${esc(n.label)}</button>`
            )
            .join('')}
        </aside>
        <div class="settings-content-pane">${bodyHtml}</div>
      </div>
    `;

    container.querySelectorAll<HTMLElement>('[data-stab]').forEach((b) => {
      b.onclick = () => {
        tab = b.dataset.stab!;
        void load();
      };
    });

    if (tab === 'recurring' || tab === 'share') {
      const pane = container.querySelector<HTMLElement>('.settings-content-pane')!;
      if (tab === 'recurring') await renderRecurringIssuesPanel(pane, projectKey, meta);
      else await renderProjectSharesPanel(pane, projectKey);
      return;
    }

    const reloadWithMeta = async () => {
      if (reloadMeta) await reloadMeta();
      await load();
    };

    // General form
    const genForm = container.querySelector<HTMLFormElement>('#proj-general-form');
    if (genForm) {
      genForm.onsubmit = async (e: SubmitEvent) => {
        e.preventDefault();
        const fd = new FormData(genForm);
        const body: Record<string, unknown> = Object.fromEntries(fd.entries());
        for (const [name] of PROJECT_FEATURES) {
          body[name] = !!(genForm.elements.namedItem(name) as HTMLInputElement).checked;
        }
        await api(`/api/projects/${encodeURIComponent(projectKey)}`, { method: 'PATCH', body });
        toast('Project settings saved');
        await refreshView(reloadWithMeta);
      };
      container.querySelector<HTMLElement>('#del-project-btn')!.onclick = async () => {
        if (!confirm(`Permanently delete project ${projectKey} and all its data?`)) return;
        await api(`/api/projects/${encodeURIComponent(projectKey)}`, { method: 'DELETE' });
        toast('Project deleted');
        navigate('/');
      };
    }

    // Theme picker (instant save + live CSS update!)
    container.querySelectorAll<HTMLElement>('[data-pick-theme]').forEach((btn) => {
      btn.onclick = async () => {
        const theme = btn.dataset.pickTheme!;
        await api(`/api/projects/${encodeURIComponent(projectKey)}`, { method: 'PATCH', body: { theme } });
        const shell = document.querySelector('.app-shell');
        if (shell) shell.setAttribute('data-project-theme', theme);
        toast(`Theme changed to "${state.themes.find((t) => t.id === theme)?.name || theme}"`);
        await refreshView(reloadWithMeta);
      };
    });

    const bindPost = (sel: string, path: string) => {
      const f = container.querySelector<HTMLFormElement>(sel);
      if (!f) return;
      f.onsubmit = async (e: SubmitEvent) => {
        e.preventDefault();
        const body: Record<string, unknown> = Object.fromEntries(new FormData(f).entries());
        try {
          await api(path, { method: 'POST', body });
        } catch (err) {
          toast((err as Error).message, 'error');
          return;
        }
        toast('Added');
        f.reset();
        await refreshView(reloadWithMeta);
      };
    };

    bindPost('#add-member-form', `/api/projects/${encodeURIComponent(projectKey)}/members`);
    const addTeamForm = container.querySelector<HTMLFormElement>('#add-team-form');
    if (addTeamForm) {
      addTeamForm.onsubmit = async (e: SubmitEvent) => {
        e.preventDefault();
        let res: ApiData;
        try {
          res = await api(`/api/projects/${encodeURIComponent(projectKey)}/members`, {
            method: 'POST',
            body: { team_id: Number(addTeamForm.team_id.value) },
          });
        } catch (err) {
          toast((err as Error).message, 'error');
          return;
        }
        toast(res.added ? `Added ${res.added} member(s) from ${res.team}` : `All members of ${res.team} are already in this project`);
        await refreshView(reloadWithMeta);
      };
    }
    bindPost('#add-type-form', `/api/projects/${encodeURIComponent(projectKey)}/issue-types`);
    bindPost('#add-ms-form', `/api/projects/${encodeURIComponent(projectKey)}/milestones`);
    bindPost('#add-cf-form', `/api/projects/${encodeURIComponent(projectKey)}/custom-fields`);
    const cfTypeSel = container.querySelector<HTMLSelectElement>('#cf-type-sel');
    const cfOptionsIn = container.querySelector<HTMLTextAreaElement>('#cf-options-in');
    if (cfTypeSel && cfOptionsIn) {
      const showOptions = () => {
        const isSelect = cfTypeSel.value === 'select';
        cfOptionsIn.style.display = isSelect ? '' : 'none';
        cfOptionsIn.required = isSelect;
      };
      cfTypeSel.onchange = showOptions;
      // A reset changes the type without a change event, and only after its own event.
      cfTypeSel.form?.addEventListener('reset', () => setTimeout(showOptions));
    }
    bindPost('#add-template-form', `/api/projects/${encodeURIComponent(projectKey)}/templates`);

    // Outbound Webhook bindings
    const whForm = container.querySelector<HTMLFormElement>('#add-webhook-form');
    if (whForm) {
      whForm.onsubmit = async (e: SubmitEvent) => {
        e.preventDefault();
        const fd = new FormData(whForm);
        const events = fd.getAll('events');
        const body: Record<string, unknown> = Object.fromEntries(fd.entries());
        body.events = events;
        try {
          await api(`/api/projects/${encodeURIComponent(projectKey)}/webhooks`, { method: 'POST', body });
        } catch (err) {
          toast((err as Error).message, 'error');
          return;
        }
        toast('Webhook added');
        whForm.reset();
        await refreshView(load);
      };
    }
    container.querySelectorAll<HTMLElement>('[data-test-wh]').forEach((b) => {
      b.onclick = async () => {
        toast('Sending test webhook...');
        let res: ApiData;
        try {
          res = await api(`/api/projects/${encodeURIComponent(projectKey)}/webhooks/${b.dataset.testWh}/test`, { method: 'POST' });
        } catch (err) {
          toast((err as Error).message, 'error');
          return;
        }
        const d = res.delivery;
        toast(
          d.ok ? `Delivery succeeded: HTTP ${d.status_code} (${d.duration_ms}ms)` : `Delivery failed: HTTP ${d.status_code} ${d.response_excerpt || ''}`,
          d.ok ? 'success' : 'error'
        );
        await refreshView(load);
      };
    });
    container.querySelectorAll<HTMLElement>('[data-toggle-wh]').forEach((b) => {
      b.onclick = async () => {
        const nextActive = b.dataset.whActive !== '1';
        await api(`/api/projects/${encodeURIComponent(projectKey)}/webhooks/${b.dataset.toggleWh}`, {
          method: 'PATCH',
          body: { active: nextActive },
        });
        toast(nextActive ? 'Webhook enabled' : 'Webhook paused');
        await refreshView(load);
      };
    });
    container.querySelectorAll<HTMLElement>('[data-log-wh]').forEach((b) => {
      b.onclick = async () => {
        const res = await api(`/api/projects/${encodeURIComponent(projectKey)}/webhooks/${b.dataset.logWh}/deliveries`);
        const list = res.deliveries || [];
        openModal(
          'Webhook Delivery History (last 20)',
          list.length
            ? `<table class="data-table"><thead><tr><th>Date/Time</th><th>Event</th><th>Result</th><th>Duration</th></tr></thead><tbody>${list
                .map(
                  (d: ApiData) =>
                    `<tr><td class="text-xs">${esc(formatDateTime(d.created_at))}</td><td><code>${esc(d.event)}</code></td><td style="color:${d.ok ? '#00836b' : '#d9383a'};font-weight:700;">${d.status_code ? `HTTP ${d.status_code}` : esc(d.response_excerpt || 'Unknown')}${!d.status_code && d.delivery_id ? `<br><code>${esc(d.delivery_id)}</code>` : ''}</td><td class="text-xs">${d.duration_ms}ms</td></tr>`
                )
                .join('')}</tbody></table>`
            : '<div class="empty-state">No delivery history yet.</div>'
        );
      };
    });

    const bindDel = (attr: string, pathPrefix: string) => {
      container.querySelectorAll<HTMLElement>(`[data-${attr}]`).forEach((btn) => {
        btn.onclick = async () => {
          if (!confirm('Delete this item?')) return;
          await api(`${pathPrefix}/${btn.getAttribute(`data-${attr}`)}`, { method: 'DELETE' });
          toast('Deleted');
          await refreshView(reloadWithMeta);
        };
      });
    };
    bindDel('rm-mem', `/api/projects/${encodeURIComponent(projectKey)}/members`);
    bindDel('del-type', `/api/projects/${encodeURIComponent(projectKey)}/issue-types`);
    bindSettingsLists(container, projectKey, projectId);
    bindDel('del-ms', `/api/projects/${encodeURIComponent(projectKey)}/milestones`);
    bindDel('del-cf', `/api/projects/${encodeURIComponent(projectKey)}/custom-fields`);
    bindDel('del-tpl', `/api/projects/${encodeURIComponent(projectKey)}/templates`);
    bindDel('del-wh', `/api/projects/${encodeURIComponent(projectKey)}/webhooks`);

    // Migration handlers
    const jsonInput = container.querySelector<HTMLInputElement>('#mig-json-file');
    if (jsonInput) {
      jsonInput.onchange = async (e: Event) => {
        const input = e.target as HTMLInputElement;
        const file = input.files?.[0];
        if (!file) return;
        // Picking the same file again, after an import that was refused, has to fire this handler again.
        input.value = '';
        try {
          const parsed = JSON.parse(await file.text());
          const exported = exportedUsersOf(parsed);
          const picked =
            exported.length > 0 ? await chooseUserLinks(exported) : { userLinks: {}, expectedUserLinks: {}, overrideUserLinks: [] };
          if (!picked) return;
          const res = await api('/api/migration/json/import', { method: 'POST', body: importRequestBody(parsed, picked) });
          if (res.multiProject) {
            const invited = res.users?.invited ? ` (${res.users.invited} invited)` : '';
            toast(`Imported ${res.projects.length} project(s).${invited}`);
            navigate('/');
          } else {
            toast(
              `Import complete: ${res.project.project_key} (${res.counts.issues} issues / ${res.counts.comments} comments${invitedNote(res)})`
            );
            navigate(`/projects/${res.project.project_key}`);
          }
        } catch (err) {
          toast((err as Error).message, 'error');
        }
      };
    }

    const csvInput = container.querySelector<HTMLInputElement>('#mig-csv-file');
    if (csvInput) {
      csvInput.onchange = async (e: Event) => {
        const file = (e.target as HTMLInputElement).files?.[0];
        if (!file) return;
        try {
          const csv = decodeCsvBytes(await file.arrayBuffer());
          const res = await api(`/api/projects/${encodeURIComponent(projectKey)}/import/csv`, { method: 'POST', body: { csv } });
          toast(`Imported ${res.imported} issue(s) from CSV${res.skipped ? ` (${res.skipped} skipped)` : ''}`);
          navigate(`/projects/${projectKey}/issues`);
          const notes: string[] = res.warnings;
          if (notes.length > 0 || res.ignoredColumns.length > 0) {
            openModal(
              'CSV Import Result',
              `${notes.length > 0 ? `<ul class="text-sm" style="margin:0 0 12px;padding-left:20px;">${notes.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}${
                res.ignoredColumns.length > 0
                  ? `<p class="text-xs text-muted" style="margin:0;">Ignored columns: ${esc(res.ignoredColumns.join(', '))}</p>`
                  : ''
              }`
            );
          }
        } catch (err) {
          toast((err as Error).message, 'error');
        }
      };
    }
  }

  await load();
}

function showProjectShareUrl(url: string, withPassword: boolean): void {
  // Keep every one-time URL in its own top-layer dialog so a slow response never replaces another URL or open modal.
  let dlg = document.querySelector<HTMLDialogElement>('#pshare-result-dialog[open]');
  if (!dlg) {
    dlg = document.createElement('dialog');
    dlg.id = 'pshare-result-dialog';
    dlg.className = 'tasklog-dialog';
    dlg.setAttribute('closedby', 'any');
    dlg.innerHTML = `
      <div class="modal-header">
        <h1>Share Link Created</h1>
        <button type="button" class="icon-btn" id="pshare-result-close" aria-label="Close">${ICONS.close}</button>
      </div>
      <div class="modal-body"><div class="share-modal-body" id="pshare-result-list"></div></div>
    `;
    dlg.addEventListener('close', () => dlg!.remove());
    dlg.querySelector<HTMLElement>('#pshare-result-close')!.onclick = () => dlg!.close();
    document.body.appendChild(dlg);
    dlg.showModal();
  }
  const box = document.createElement('div');
  box.className = 'share-url-box';
  box.innerHTML = `
    <strong style="font-size:12px;color:#334155;">Share URL</strong>
    <div class="share-url-row">
      <input class="form-control" readonly value="${esc(url)}" aria-label="Share URL" />
      <button type="button" class="btn btn-sm">${ICONS.copy} Copy</button>
    </div>
    <div class="text-xs text-muted">This URL is shown only once and cannot be viewed again after closing.${withPassword ? ' Share the password separately.' : ''}</div>
  `;
  box.querySelector<HTMLElement>('button')!.onclick = () => void copyText(url, 'Share URL copied');
  dlg.querySelector<HTMLElement>('#pshare-result-list')!.appendChild(box);
}

async function renderProjectSharesPanel(pane: HTMLElement, projectKey: string): Promise<void> {
  const sharesPath = `/api/projects/${encodeURIComponent(projectKey)}/shares`;
  const { links }: { links: ApiData[] } = await api(sharesPath);
  const rows = links
    .map(
      (l) => `<tr>
        <td class="text-xs text-muted">#${l.id}</td>
        <td class="text-sm">${l.has_password ? `${ICONS.lock} Password` : 'Anyone with the link'}</td>
        <td class="text-xs text-muted">${esc(l.created_by_name || '')}<br>${esc(formatDateTime(l.created_at).slice(0, 16))}</td>
        <td><button type="button" class="btn btn-xs share-btn-danger" data-unshare="${l.id}">${ICONS.trash} Delete</button></td>
      </tr>`
    )
    .join('');
  pane.innerHTML = `
    <h2 style="margin:0 0 12px;font-size:17px;">Share Links</h2>
    <p class="text-xs text-muted" style="margin-top:0;">Create a URL that lets people view this project without signing in. The URL is displayed only immediately after creation.</p>
    <form id="add-share-form" class="card card-body mb-3 share-toggle-list" style="max-width:820px;">
      <div class="form-label">Who can open</div>
      <label class="share-toggle-item"><input type="radio" name="access" value="open" checked /><span>Anyone with the link</span></label>
      <label class="share-toggle-item"><input type="radio" name="access" value="password" /><span>People with the password</span></label>
      <input class="form-control" type="password" name="password" placeholder="Password (8-128 characters)" maxlength="128" autocomplete="new-password" style="max-width:320px;" hidden />
      <div><button type="submit" class="btn btn-primary btn-sm">${ICONS.link} Create Share Link</button></div>
    </form>
    ${
      links.length
        ? `<table class="data-table" style="max-width:820px;border:1px solid #e5e5e5;">
            <thead><tr><th style="width:60px;">ID</th><th>Access</th><th>Created By / Date</th><th style="width:90px;"></th></tr></thead>
            <tbody>${rows}</tbody>
          </table>`
        : '<div class="text-xs text-muted">No share links yet.</div>'
    }
  `;
  const form = pane.querySelector<HTMLFormElement>('#add-share-form')!;
  const locked = () => (form.elements.namedItem('access') as RadioNodeList).value === 'password';
  form.onchange = () => {
    form.password.hidden = !locked();
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const withPassword = locked();
    const button = form.querySelector('button')!;
    const userId = state.user?.id;
    button.disabled = true;
    try {
      const created = await api(sharesPath, { method: 'POST', body: withPassword ? { password: form.password.value } : {} });
      if (state.user?.id !== userId) return;
      showProjectShareUrl(`${location.origin}/${created.share_path}`, withPassword);
      await renderProjectSharesPanel(pane, projectKey);
    } catch (err) {
      button.disabled = false;
      toast((err as Error).message, 'error');
    }
  };
  pane.querySelectorAll<HTMLElement>('[data-unshare]').forEach((btn) => {
    btn.onclick = async () => {
      if (!confirm('Delete this Share Link? People with the URL will no longer be able to open it.')) return;
      try {
        await api(`${sharesPath}/${btn.dataset.unshare}`, { method: 'DELETE' });
        toast('Share Link deleted');
        await renderProjectSharesPanel(pane, projectKey);
      } catch (err) {
        toast((err as Error).message, 'error');
      }
    };
  });
}

/** A person an export file names, as the user-linking dialog lists them. */
interface ExportedUser {
  ref: string;
  name: string;
  email: string;
}

export function exportedUsersOf(parsed: ApiData): ExportedUser[] {
  const bundles: ApiData[] = Array.isArray(parsed?.projects) ? parsed.projects : [parsed];
  const byRef = new Map<string, ExportedUser>();
  for (const bundle of bundles) {
    for (const list of [bundle?.users, bundle?.space_admins, bundle?.authors]) {
      if (!Array.isArray(list)) continue;
      for (const u of list) {
        const ref = String(u?.ref ?? '').trim();
        if (!ref || byRef.has(ref)) continue;
        byRef.set(ref, {
          ref,
          name: String(u.name || ref),
          email: String(u.email || '')
            .trim()
            .toLowerCase(),
        });
      }
    }
  }
  return [...byRef.values()];
}

export interface ChosenUserLinks {
  userLinks: Record<string, number | null>;
  expectedUserLinks: Record<string, number>;
  overrideUserLinks: string[];
}

export function importRequestBody(parsed: ApiData, picked: ChosenUserLinks): ApiData {
  return {
    ...parsed,
    user_links: picked.userLinks,
    expected_user_links: picked.expectedUserLinks,
    override_user_links: picked.overrideUserLinks,
  };
}

// The server invites only an address of this shape (`validEmail` in server/users.ts).
const INVITABLE_EMAIL = /^[^\s@]+@[^\s@]+$/;

/**
 * Asks which Tasklog user each exported user stands for, preselecting the user with the same email address.
 * Returns explicit `userLinks` overrides, `overrideUserLinks` refs switched to another account in the dialog,
 * and `expectedUserLinks` for untouched email matches shown in the dialog (unmatched refs are linked by email
 * server-side or invited when missing), or null when cancelled.
 */
export async function chooseUserLinks(exported: ExportedUser[]): Promise<ChosenUserLinks | null> {
  const admin = isSpaceAdmin();
  const [active, invited] = await Promise.all([
    api('/api/users'),
    admin ? api('/api/users?status=invited') : Promise.resolve({ users: [] }),
  ]);
  const candidates: { id: number; name: string; email: string; invited: boolean }[] = [
    ...active.users.map((u: ApiData) => ({ id: u.id, name: u.name, email: u.email, invited: false })),
    ...invited.users.map((u: ApiData) => ({ id: u.id, name: u.name, email: u.email, invited: true })),
  ];
  const rows = exported
    .map((u) => {
      const normalizedEmail = (u.email || '').trim().toLowerCase();
      const match = candidates.find((cand) => normalizedEmail && cand.email.trim().toLowerCase() === normalizedEmail);
      const canInvite = admin && INVITABLE_EMAIL.test(normalizedEmail) && !match;
      const options = [
        canInvite ? '<option value="invite" selected>Add as invited user</option>' : '',
        `<option value="none" ${!match && !canInvite ? 'selected' : ''}>Unassigned</option>`,
        ...candidates.map(
          (cand) =>
            `<option value="${cand.id}" ${cand === match ? 'selected' : ''}>${esc(cand.name)}${cand.invited ? ' (Invited)' : ''} (${esc(cand.email)})</option>`
        ),
      ].join('');
      return `<tr>
          <td><div>${esc(u.name)}</div><div class="text-xs text-muted">${esc(normalizedEmail)}</div></td>
          <td><select class="form-control" data-user-ref="${esc(u.ref)}" data-default-id="${match ? match.id : ''}">${options}</select></td>
        </tr>`;
    })
    .join('');

  return new Promise((resolve) => {
    let submitted = false;
    openModal(
      'Map Users',
      `<p class="text-sm text-muted" style="margin-top:0;">Users with matching email addresses are preselected.${admin ? ' Mapping applies to assignees, creators, and comment authors.' : ' Mapping applies to assignees.'}</p>
       ${admin ? '' : '<p class="text-sm">Because you are not a space admin, new users cannot be created. Unmatched users will be left unassigned. Assignees follow your mapping, while issue creators and comment authors will be set to you. To preserve original creators and authors, have a space admin run the import.</p>'}
       <div style="max-height:55vh;overflow:auto;">
         <table class="data-table">
           <thead><tr><th>Source User</th><th style="width:55%;">Tasklog User</th></tr></thead>
           <tbody>${rows}</tbody>
         </table>
       </div>
       <div class="flex gap-2" style="justify-content:flex-end;margin-top:14px;">
         <button type="button" class="btn" id="user-links-cancel">Cancel</button>
         <button type="button" class="btn btn-primary" id="user-links-submit">Start Import</button>
       </div>`,
      (dlg, close) => {
        dlg.addEventListener('close', () => {
          if (!submitted) resolve(null);
        });
        dlg.querySelector<HTMLElement>('#user-links-cancel')!.onclick = close;
        dlg.querySelector<HTMLElement>('#user-links-submit')!.onclick = () => {
          const userLinks: Record<string, number | null> = Object.create(null);
          const expectedUserLinks: Record<string, number> = Object.create(null);
          const overrideUserLinks: string[] = [];
          dlg.querySelectorAll<HTMLSelectElement>('[data-user-ref]').forEach((sel) => {
            const ref = sel.dataset.userRef!;
            if (sel.value === 'invite') return;
            if (sel.dataset.defaultId && sel.value === sel.dataset.defaultId) {
              expectedUserLinks[ref] = Number(sel.value);
              return;
            }
            const targetId = sel.value === 'none' ? null : Number(sel.value);
            userLinks[ref] = targetId;
            if (targetId !== null) overrideUserLinks.push(ref);
          });
          submitted = true;
          close();
          resolve({ userLinks, expectedUserLinks, overrideUserLinks });
        };
      }
    );
  });
}

/** The import toast's note on the accounts the import added. */
function invitedNote(res: ApiData): string {
  const n = res.users?.invited || 0;
  return n > 0 ? ` / ${n} invited` : '';
}

const ADMIN_SPACE_TABS = new Set(['space', 'usage']);
const ROLE_LABELS: Record<string, string> = { admin: 'Admin', member: 'Member', guest: 'Guest' };
const ACCOUNT_SECURITY_TABS = new Set(['password', 'mfa', 'login-history']);

const SPACE_TABS = ['space', 'usage', 'users', 'teams', 'password', 'mfa', 'login-history', 'api', 'projects'];

export async function renderSpaceSettings(container: HTMLElement, initialTab = 'space') {
  let tab = SPACE_TABS.find((t) => t === initialTab) ?? 'space';

  async function load() {
    if (!isSpaceAdmin() && ADMIN_SPACE_TABS.has(tab)) tab = 'api';
    const [me, usersRes, teamsRes, projsRes, usage, spaceRes, apiKeysRes] = await Promise.all([
      api('/api/bootstrap'),
      tab === 'users' || tab === 'teams' ? api('/api/users') : Promise.resolve({ users: [] }),
      tab === 'teams' ? api('/api/teams').catch(() => ({ teams: [] })) : Promise.resolve({ teams: [] }),
      tab === 'projects' ? api('/api/projects') : Promise.resolve({ projects: [] }),
      tab === 'usage' ? api('/api/space/usage').catch(() => null) : Promise.resolve(null),
      tab === 'space' ? api('/api/space').catch(() => null) : Promise.resolve(null),
      tab === 'api' ? api('/api/users/me/api-keys') : Promise.resolve(null),
    ]);
    state.space = me.space;
    state.user = me.user;
    const isAdmin = isSpaceAdmin();
    if (!isAdmin && ADMIN_SPACE_TABS.has(tab)) tab = 'api';
    const space = spaceRes?.space || null;
    const users = usersRes.users || [];
    const teams = teamsRes.teams || [];
    const projects = projsRes.projects || [];
    const resolvedApiKeys = tab === 'api' ? (apiKeysRes ?? (await api('/api/users/me/api-keys'))).api_keys : [];
    // The key itself stays out of the command, so that copying it does not put a secret into the shell history.
    const mcpCommand = `claude mcp add --transport http tasklog ${location.origin}/api/mcp --header "Authorization: Bearer $TASKLOG_API_KEY"`;

    let bodyHtml = '';
    if (tab === 'space') {
      bodyHtml = `
        <h2 style="margin:0 0 12px;font-size:17px;">Edit Space</h2>
        <div class="mb-3">
          <a href="/org" data-nav="/org" class="btn btn-sm" style="color:var(--link);">Organization Management</a>
        </div>
        <form id="space-form" style="max-width:520px;">
          <div class="form-group">
            <label class="form-label">Space Name (shown in header and Dashboard)</label>
            <input class="form-control" name="space_name" value="${esc(space.space_name)}" maxlength="100" required />
          </div>
          <div class="form-group">
            <label class="form-label">Default Theme (outside projects)</label>
            <select class="form-control" name="theme">
              ${optionsHtml(state.themes, space.theme)}
            </select>
          </div>
          <div class="form-group">
            <label class="form-label">Space GitHub Personal Access Token (${space.has_github_token ? 'Configured' : 'Not set'})</label>
            <input class="form-control" type="password" name="github_default_token" placeholder="${space.has_github_token ? 'Enter only to change' : 'ghp_...'}" />
            <div class="text-xs text-muted mt-2">Used for GitHub API calls on repositories connected by space admins that do not have their own token configured.</div>
            ${
              space.has_github_token
                ? `<label class="flex items-center gap-2 mt-2" style="cursor:pointer;"><input type="checkbox" name="clear_github_default_token" /> Delete saved token</label>`
                : ''
            }
          </div>
          <div class="form-group">
            <label class="flex items-center gap-2" style="cursor:pointer;">
              <input type="checkbox" name="allow_signup" ${space.allow_signup ? 'checked' : ''} /> Allow self-service user signup (requires admin approval)
            </label>
          </div>
          <button type="submit" class="btn btn-primary" style="min-width:110px;">Save</button>
        </form>
      `;
    } else if (tab === 'usage') {
      const mb = (usage.storageBytes / (1024 * 1024)).toFixed(2);
      const pct = Math.min(100, (usage.storageBytes / usage.storageQuotaBytes) * 100).toFixed(2);
      bodyHtml = `
        <h2 style="margin:0 0 14px;font-size:17px;">Storage Usage (Cloudflare D1 & R2)</h2>
        <div style="max-width:680px;">
          <div class="card card-body mb-3">
            <div class="flex justify-between mb-2">
              <strong>Cloudflare R2 File Storage</strong>
              <span><strong>${mb} MB</strong> / 10 GB (free tier)</span>
            </div>
            <div style="height:10px;background:#e5e5e5;border-radius:5px;overflow:hidden;">
              <div style="height:100%;width:${Math.max(1, Number(pct))}%;background:var(--brand-primary);"></div>
            </div>
          </div>
          <div style="display:grid;grid-template-columns:repeat(3, 1fr);gap:12px;">
            ${[
              ['Projects', usage.projects],
              ['Total Issues', usage.issues],
              ['Comments', usage.comments],
              ['Wiki / Documents', `${usage.wikis} / ${usage.documents}`],
              ['Users', usage.users],
              ['Attachments & Shared Files', usage.files],
            ]
              .map(
                ([lbl, val]) =>
                  `<div class="card card-body" style="text-align:center;"><div class="text-xs text-muted">${lbl}</div><div style="font-size:24px;font-weight:700;color:var(--link);">${val}</div></div>`
              )
              .join('')}
          </div>
          <div class="auth-hint mt-3">
            <strong>Estimated Operating Cost:</strong> Cloudflare Workers Paid plan ($5/month) includes 10M requests/month, 25B D1 rows read/month, and 10 GB R2 storage ($0 egress), supporting unlimited users and projects.
          </div>
        </div>
      `;
    } else if (ACCOUNT_SECURITY_TABS.has(tab)) {
      bodyHtml = '<div id="account-security-pane"></div>';
    } else if (tab === 'users') {
      bodyHtml = `
        <h2 style="margin:0 0 14px;font-size:17px;">User Management (${users.length})</h2>
        ${
          state.user?.role === 'admin'
            ? `<form id="create-user-form" class="card card-body mb-3" style="max-width:740px;">
                <div style="font-weight:700;font-size:13px;margin-bottom:10px;">Add New User</div>
                <div class="flex gap-2" style="flex-wrap:wrap;">
                  <input class="form-control" name="name" required placeholder="Name" style="width:150px;" />
                  <input class="form-control" name="email" type="email" required placeholder="Email address" style="width:200px;" />
                  <input class="form-control" name="password" type="password" required minlength="${me.passwordMinLength || 8}" placeholder="Initial password (${me.passwordMinLength || 8}+ chars)" style="width:165px;" />
                  <select class="form-control" name="role" style="width:110px;">
                    <option value="member">Member</option>
                    <option value="admin">Admin</option>
                    <option value="guest">Guest</option>
                  </select>
                  <button type="submit" class="btn btn-primary">Add</button>
                </div>
              </form>`
            : ''
        }
        <table class="data-table" style="max-width:740px;border:1px solid #e5e5e5;">
          <thead><tr><th>Name</th><th>User ID</th><th>Email</th><th>Role</th></tr></thead>
          <tbody>
            ${users.map((u: ApiData) => `<tr><td><div class="flex items-center gap-2">${avatarHtml(u.name, u.avatar_color, 'avatar-sm')} <strong>${esc(u.name)}</strong></div></td><td><code>@${esc(u.user_id)}</code></td><td class="text-muted">${esc(u.email)}</td><td>${esc(ROLE_LABELS[u.role] || u.role)}</td></tr>`).join('')}
          </tbody>
        </table>
      `;
    } else if (tab === 'teams') {
      bodyHtml = `
        <h2 style="margin:0 0 6px;font-size:17px;">Team Management (${teams.length})</h2>
        <p class="text-xs text-muted" style="margin:0 0 14px;">Teams let you bulk-add members under Project Settings -> Members.</p>
        ${
          isAdmin
            ? `<form id="create-team-form" class="flex gap-2 mb-3" style="max-width:520px;">
                <input class="form-control" name="name" required placeholder="New team name (e.g., Frontend Team)" />
                <button type="submit" class="btn btn-primary">Add</button>
              </form>`
            : ''
        }
        <div style="max-width:640px;display:flex;flex-direction:column;gap:10px;">
          ${
            teams.length
              ? teams
                  .map((t: ApiData) => {
                    const members: ApiData[] = t.members || [];
                    const memberIds = new Set(members.map((m) => m.id));
                    return `
                  <div class="card card-body">
                    <div class="flex justify-between items-center">
                      <strong>${esc(t.name)}</strong>
                      ${isAdmin ? `<button type="button" class="btn btn-xs" data-del-team="${t.id}">Delete</button>` : ''}
                    </div>
                    <div class="flex gap-2 mt-2" style="flex-wrap:wrap;">
                      ${
                        members.length
                          ? members
                              .map(
                                (m) =>
                                  `<span class="team-member-chip">${esc(m.name)}${isAdmin ? `<button type="button" data-remove-member="${t.id}" data-member-id="${m.id}" title="Remove from team" aria-label="Remove ${esc(m.name)} from team">x</button>` : ''}</span>`
                              )
                              .join('')
                          : '<span class="text-xs text-muted">No members yet</span>'
                      }
                    </div>
                    ${
                      isAdmin
                        ? `<select class="form-control mt-2" data-add-member="${t.id}" style="max-width:260px;">
                            <option value="">+ Add Member</option>
                            ${users
                              .filter((u: ApiData) => !memberIds.has(u.id))
                              .map((u: ApiData) => `<option value="${u.id}">${esc(u.name)} (@${esc(u.user_id)})</option>`)
                              .join('')}
                          </select>`
                        : ''
                    }
                  </div>
                `;
                  })
                  .join('')
              : '<div class="text-sm text-muted">No teams created yet.</div>'
          }
        </div>
      `;
    } else if (tab === 'api') {
      const apiKeys: ApiData[] = resolvedApiKeys;
      const mcpCommand = `claude mcp add --transport http tasklog ${location.origin}/api/mcp --header "Authorization: Bearer $TASKLOG_API_KEY"`;
      const keyRows = apiKeys
        .map(
          (k) => `
            <tr>
              <td class="apikeys-key">${esc(k.api_key)}</td>
              <td><button type="button" class="btn btn-xs" data-copy-api-key="${esc(k.api_key)}" title="Copy" aria-label="Copy API key">${ICONS.copy}</button></td>
              <td class="apikeys-memo-cell">${esc(k.memo)}</td>
              <td>${esc(formatDateTime(k.created_at).slice(0, 10))}</td>
              <td>${k.expires_at ? esc(formatDateTime(k.expires_at).slice(0, 16)) : 'Never'}${k.expired ? '<span class="apikeys-expired">Expired</span>' : ''}</td>
              <td>${k.last_used_at ? esc(formatDateTime(k.last_used_at).slice(0, 16)) : '-'}</td>
              <td><button type="button" class="btn btn-xs" data-del-api-key="${k.id}" data-memo="${esc(k.memo)}">Delete</button></td>
            </tr>`
        )
        .join('');
      bodyHtml = `
        <h2 style="margin:0 0 10px;font-size:17px;">API Settings</h2>
        <div class="card card-body mb-3" style="max-width:620px;">
          <div style="font-weight:700;margin-bottom:8px;display:flex;align-items:center;gap:6px;">${ICONS.mail} Email Notification Settings</div>
          <label class="flex items-center gap-2" style="cursor:pointer;">
            <input type="checkbox" id="my-email-notif-chk" ${state.user?.email_notifications !== 0 ? 'checked' : ''} />
            <span>Receive email notifications for assignments, @mentions, and comments</span>
          </label>
        </div>
        <p class="text-sm text-muted mb-3">Use an API key to access Tasklog from the REST API, <code>tasklog</code> CLI, or AI agents (MCP). Send it via the <code>X-API-Key</code> header or as a Bearer token. Endpoint URL: <code>${esc(location.origin)}</code></p>
        <section class="apikeys-section">
          <h3 class="apikeys-heading">Issue New API Key</h3>
          <form id="api-key-form" class="apikeys-form">
            <div class="form-group">
              <label class="form-label" for="api-key-memo">Memo</label>
              <input class="form-control apikeys-memo" id="api-key-memo" name="memo" maxlength="100" />
            </div>
            <div class="form-group">
              <label class="form-label" for="api-key-expiry">Expiration</label>
              <select class="form-control" id="api-key-expiry" name="expiry">
                <option value="">Never</option>
                <option value="30">30 days</option>
                <option value="90">90 days</option>
                <option value="180">180 days</option>
                <option value="year">1 year</option>
                <option value="date">Specific date</option>
              </select>
            </div>
            <div class="form-group" id="api-key-date-group" hidden>
              <label class="form-label" for="api-key-date">Expiration Date</label>
              <input class="form-control" type="date" id="api-key-date" name="expiry_date" />
            </div>
            <button type="submit" class="btn btn-primary">Create</button>
          </form>
        </section>
        <section class="apikeys-section">
          <h3 class="apikeys-heading">Registered API Keys</h3>
          <table class="data-table apikeys-table">
            <thead><tr><th>API Key</th><th>Copy</th><th>Memo</th><th>Created</th><th>Expires</th><th>Last Used</th><th>Delete</th></tr></thead>
            <tbody>${keyRows || '<tr><td colspan="7" class="text-muted">No API keys registered yet.</td></tr>'}</tbody>
          </table>
        </section>
        <div class="card card-body mt-3" style="max-width:620px;">
          <div style="font-weight:700;margin-bottom:8px;">API, CLI, and AI Agent Integration</div>
          <ul class="text-sm" style="margin:0 0 10px;padding-left:18px;line-height:1.9;">
            <li><a href="/api/docs" target="_blank" rel="noopener">API Reference</a> (<a href="/api/openapi.json" target="_blank" rel="noopener">OpenAPI 3.1</a>)</li>
            <li>CLI: Set <code>TASKLOG_URL</code> and <code>TASKLOG_API_KEY</code>, or run <code>tasklog auth login</code></li>
            <li>MCP Server: <code>${esc(location.origin)}/api/mcp</code> (Streamable HTTP, send API key as Bearer token)</li>
          </ul>
          <label class="form-label">Command to register as an MCP server in Claude Code</label>
          <div class="flex gap-2">
            <input class="form-control" id="mcp-command-in" readonly value="${esc(mcpCommand)}" data-select-on-click style="font-family:ui-monospace,Menlo,monospace;font-size:12px;" />
            <button type="button" class="btn" id="copy-mcp-command">Copy</button>
          </div>
          <div class="text-xs text-muted mt-2">Set the <code>TASKLOG_API_KEY</code> environment variable to an API key above before running this command.</div>
        </div>
      `;
    } else if (tab === 'projects') {
      bodyHtml = `
        <h2 style="margin:0 0 14px;font-size:17px;">Projects (${projects.length})</h2>
        <table class="data-table" style="max-width:740px;border:1px solid #e5e5e5;">
          <thead><tr><th>Project</th><th>Key</th><th>Theme</th><th>Actions</th></tr></thead>
          <tbody>
            ${projects
              .map(
                (p: ApiData) => `
              <tr>
                <td><a href="/projects/${esc(p.project_key)}" data-nav="/projects/${esc(p.project_key)}" style="font-weight:700;">${esc(p.name)}</a></td>
                <td><code>${esc(p.project_key)}</code></td>
                <td class="text-xs text-muted">${esc(state.themes.find((t) => t.id === p.theme)?.name || p.theme || '')}</td>
                <td>${canManageProject(p) ? `<a href="/projects/${esc(p.project_key)}/settings" data-nav="/projects/${esc(p.project_key)}/settings" class="btn btn-xs">Settings</a>` : ''}</td>
              </tr>
            `
              )
              .join('')}
          </tbody>
        </table>
      `;
    }

    container.innerHTML = `
      <div class="settings-2pane">
        <aside class="settings-nav-pane">
          ${
            isAdmin
              ? `<div class="settings-nav-group-title">${ICONS.settings} Space Settings</div>
          <button type="button" class="settings-nav-item ${tab === 'space' ? 'active' : ''}" data-sp-tab="space">Space</button>
          <button type="button" class="settings-nav-item ${tab === 'usage' ? 'active' : ''}" data-sp-tab="usage">Storage Usage</button>`
              : ''
          }

          <div class="settings-nav-group-title">${ICONS.me} User Settings</div>
          <button type="button" class="settings-nav-item ${tab === 'users' ? 'active' : ''}" data-sp-tab="users">Users</button>
          <button type="button" class="settings-nav-item ${tab === 'teams' ? 'active' : ''}" data-sp-tab="teams">Teams</button>

          <div class="settings-nav-group-title">${ICONS.key} Account Settings</div>
          <button type="button" class="settings-nav-item ${tab === 'password' ? 'active' : ''}" data-sp-tab="password">Password</button>
          <button type="button" class="settings-nav-item ${tab === 'mfa' ? 'active' : ''}" data-sp-tab="mfa">Two-Factor Auth</button>
          <button type="button" class="settings-nav-item ${tab === 'login-history' ? 'active' : ''}" data-sp-tab="login-history">Login History</button>
          <button type="button" class="settings-nav-item ${tab === 'api' ? 'active' : ''}" data-sp-tab="api">API Settings</button>

          <div class="settings-nav-group-title">${ICONS.files} Project Settings</div>
          <button type="button" class="settings-nav-item ${tab === 'projects' ? 'active' : ''}" data-sp-tab="projects">Projects</button>
        </aside>
        <div class="settings-content-pane">${bodyHtml}</div>
      </div>
    `;

    container.querySelectorAll<HTMLElement>('[data-sp-tab]').forEach((b) => {
      b.onclick = () => {
        tab = b.dataset.spTab!;
        void load();
      };
    });

    const securityPane = container.querySelector<HTMLElement>('#account-security-pane');
    if (securityPane) {
      const sec = await import('./account-security.ts');
      if (tab === 'password') sec.renderPasswordTab(securityPane, me.passwordMinLength || 8);
      else if (tab === 'mfa') await sec.renderMfaTab(securityPane);
      else await sec.renderLoginHistoryTab(securityPane);
    }

    const spaceForm = container.querySelector<HTMLFormElement>('#space-form');
    if (spaceForm) {
      spaceForm.onsubmit = async (e: SubmitEvent) => {
        e.preventDefault();
        const body: Record<string, unknown> = Object.fromEntries(new FormData(spaceForm).entries());
        body.allow_signup = spaceForm.allow_signup.checked;
        body.clear_github_default_token = !!spaceForm.querySelector<HTMLInputElement>('[name="clear_github_default_token"]')?.checked;
        if (!body.github_default_token) delete body.github_default_token;
        let res: ApiData;
        try {
          res = await api('/api/space', { method: 'PATCH', body });
        } catch (err) {
          toast((err as Error).message, 'error');
          return;
        }
        state.space = { ...state.space, ...res.space };
        document.querySelector('.app-shell')?.setAttribute('data-project-theme', res.space.theme);
        toast('Space settings saved');
        await refreshView(load);
      };
    }

    const userForm = container.querySelector<HTMLFormElement>('#create-user-form');
    if (userForm) {
      userForm.onsubmit = async (e: SubmitEvent) => {
        e.preventDefault();
        const body: Record<string, unknown> = Object.fromEntries(new FormData(userForm).entries());
        try {
          await api('/api/users', { method: 'POST', body });
        } catch (err) {
          toast((err as Error).message, 'error');
          return;
        }
        toast('User added');
        userForm.reset();
        await refreshView(load);
      };
    }

    const teamForm = container.querySelector<HTMLFormElement>('#create-team-form');
    if (teamForm) {
      teamForm.onsubmit = async (e: SubmitEvent) => {
        e.preventDefault();
        const body: Record<string, unknown> = Object.fromEntries(new FormData(teamForm).entries());
        try {
          await api('/api/teams', { method: 'POST', body });
        } catch (err) {
          toast((err as Error).message, 'error');
          return;
        }
        toast('Team created');
        teamForm.reset();
        await refreshView(load);
      };
    }
    container.querySelectorAll<HTMLSelectElement>('[data-add-member]').forEach((sel) => {
      sel.onchange = async () => {
        if (!sel.value) return;
        try {
          await api(`/api/teams/${sel.dataset.addMember}/members`, { method: 'POST', body: { user_id: Number(sel.value) } });
          toast('Member added');
        } catch (err) {
          toast((err as Error).message, 'error');
        }
        await refreshView(load);
      };
    });
    container.querySelectorAll<HTMLElement>('[data-remove-member]').forEach((b) => {
      b.onclick = async () => {
        await api(`/api/teams/${b.dataset.removeMember}/members/${b.dataset.memberId}`, { method: 'DELETE' });
        toast('Removed from team');
        await refreshView(load);
      };
    });
    container.querySelectorAll<HTMLElement>('[data-del-team]').forEach((b) => {
      b.onclick = async () => {
        if (!confirm('Delete this team?')) return;
        await api(`/api/teams/${b.dataset.delTeam}`, { method: 'DELETE' });
        toast('Deleted');
        await refreshView(load);
      };
    });

    bindSelectOnClick(container);
    const copyMcp = container.querySelector<HTMLElement>('#copy-mcp-command');
    if (copyMcp) {
      copyMcp.onclick = () => {
        if (!window.isSecureContext) {
          toast('Clipboard is unavailable over this connection. Please select and copy the command manually.', 'error');
          return;
        }
        void copyText(mcpCommand, 'Command copied');
      };
    }
    container.querySelectorAll<HTMLElement>('[data-copy-api-key]').forEach((b) => {
      b.onclick = () => {
        if (!window.isSecureContext) {
          toast('Clipboard is unavailable over this connection. Please select and copy the API key manually.', 'error');
          return;
        }
        void copyText(b.dataset.copyApiKey!, 'API key copied');
      };
    });
    container.querySelectorAll<HTMLElement>('[data-del-api-key]').forEach((b) => {
      b.onclick = async () => {
        const label = b.dataset.memo ? ` "${b.dataset.memo}"` : '';
        if (!confirm(`Delete API key${label}? Clients and scripts using this key will stop working.`)) return;
        try {
          await api(`/api/users/me/api-keys/${b.dataset.delApiKey}`, { method: 'DELETE' });
        } catch (err) {
          toast((err as Error).message, 'error');
          return;
        }
        toast('API key deleted');
        await refreshView(load);
      };
    });
    const apiKeyForm = container.querySelector<HTMLFormElement>('#api-key-form');
    if (apiKeyForm) {
      const expirySelect = apiKeyForm.querySelector<HTMLSelectElement>('#api-key-expiry')!;
      const dateGroup = apiKeyForm.querySelector<HTMLElement>('#api-key-date-group')!;
      const dateInput = apiKeyForm.querySelector<HTMLInputElement>('#api-key-date')!;
      expirySelect.onchange = () => {
        dateGroup.hidden = expirySelect.value !== 'date';
        const today = new Date();
        dateInput.min = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
      };
      apiKeyForm.onsubmit = async (e: SubmitEvent) => {
        e.preventDefault();
        let expiresAt: Date | null = null;
        if (expirySelect.value === 'date') {
          if (!dateInput.value) {
            toast('Please select an expiration date', 'error');
            return;
          }
          expiresAt = new Date(`${dateInput.value}T23:59:59`);
          if (Number.isNaN(expiresAt.getTime())) {
            toast('Invalid expiration date', 'error');
            return;
          }
        } else if (expirySelect.value === 'year') {
          expiresAt = new Date();
          expiresAt.setFullYear(expiresAt.getFullYear() + 1);
        } else if (expirySelect.value) {
          expiresAt = new Date(Date.now() + Number(expirySelect.value) * 24 * 60 * 60 * 1000);
        }
        try {
          await api('/api/users/me/api-keys', {
            method: 'POST',
            body: { memo: apiKeyForm.memo.value, expires_at: expiresAt ? expiresAt.toISOString() : null },
          });
        } catch (err) {
          toast((err as Error).message, 'error');
          return;
        }
        toast('API key created');
        apiKeyForm.reset();
        dateGroup.hidden = true;
        await refreshView(load);
      };
    }
    const emailNotifChk = container.querySelector<HTMLInputElement>('#my-email-notif-chk');
    if (emailNotifChk) {
      emailNotifChk.onchange = async () => {
        const res = await api('/api/users/me', {
          method: 'PATCH',
          body: { email_notifications: emailNotifChk.checked },
        });
        state.user = res.user;
        toast(emailNotifChk.checked ? 'Email notifications enabled' : 'Email notifications disabled');
      };
    }
  }

  await load();
}
