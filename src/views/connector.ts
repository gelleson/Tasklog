import { api, copyText, esc, safeColor, ICONS, state } from '../api.ts';
import '../css/connector.css';

const endpoint = '/api/connector/grants';
interface Project {
  id: number;
  name: string;
  project_key: string;
  icon_color: string;
}
interface Grant {
  id: number;
  client_name: string;
  projects: Project[];
  scope: string;
  watches: { project_id: number; name: string }[];
  expires_at: number;
}
interface Account {
  userId: number;
  account: string;
  projects: Project[];
}
interface Consent extends Account {
  client: string;
  scope: string[];
}
interface Settings extends Account {
  enabled: boolean;
  endpoint: string;
  grants: Grant[];
}

const message = (err: unknown) => (err instanceof Error ? err.message : 'Operation failed.');

const eventLabels = new Map([
  ['issue.created', 'Issue Created'],
  ['issue.updated', 'Updated'],
  ['issue.commented', 'Public Comment'],
]);

function grantCard(grant: Grant) {
  const canWatch = grant.scope.includes('events:subscribe');
  const edits = grant.scope.includes('items:delete') ? ', Edit, Delete' : ', Edit';
  const permissions = ['View Issues' + (grant.scope.includes('tasks:write') ? edits : '')];
  if (grant.scope.includes('diagrams:read')) permissions.push(grant.scope.includes('diagrams:write') ? 'View, Create, and Edit Diagrams' : 'View Diagrams');
  if (grant.scope.includes('content:read')) permissions.push('View Content' + (grant.scope.includes('content:write') ? edits : ''));
  const projects = grant.projects
    .map((project) => {
      const events = grant.watches.filter((s) => s.project_id === project.id).map((s) => eventLabels.get(s.name) ?? s.name);
      const key = esc(project.project_key);
      const target = /^\d+$/.test(key) ? `Project ID ${project.id}` : key;
      return `<div class="flex items-start gap-2 mt-3"><span class="connector-mark" style="background:${safeColor(project.icon_color)}"></span>
        <div>${esc(project.name)} (${key})
        ${events.length ? `<small class="connector-watch">${ICONS.bell} Subscribed to ${esc([...new Set(events)].join(', '))}</small>` : ''}
        ${canWatch && grant.client_name === 'ChatGPT' ? `<button type="button" class="auth-link-button" data-copy="${target}">${ICONS.copy} Copy prompt for Dots</button>` : ''}
        </div></div>`;
    })
    .join('');
  return `<article class="connector-grant">
    <strong>${esc(grant.client_name)}</strong>
    <small>${permissions.join(' / ')} - until ${new Date(grant.expires_at).toLocaleDateString('en-US')}</small>
    ${projects || '<p>No shared projects.</p>'}
    ${canWatch ? (grant.watches.length ? '' : '<p class="auth-notice mt-3">Subscriptions are allowed. To start receiving notifications, tell the connected app once what to watch and when to notify you.</p>') : '<p>Notification subscriptions are not allowed.</p>'}
    <div class="connector-actions flex justify-end gap-2 mt-3"><button class="btn" data-edit="${grant.id}">Change Projects</button>
    <button class="btn" data-revoke="${grant.id}">Disconnect</button></div></article>`;
}

export async function renderConnector(root: HTMLElement, current: () => boolean) {
  root.innerHTML = `<main class="auth-page connector"><section class="auth-card auth-card-wide">
    <div class="auth-brand"><div class="auth-brand-icon">T</div><strong>Tasklog</strong>
    <a href="/" data-nav="/">Back to Tasklog</a></div>
    <div class="connector-body" aria-live="polite">Loading...</div>
    <p class="connector-error" role="alert"></p>
    </section></main>`;
  const panel = root.querySelector<HTMLElement>('.connector-body')!;
  const notice = root.querySelector<HTMLElement>('.connector-error')!;
  const query = new URLSearchParams(location.search).toString();
  const consentUrl = `${endpoint}?${query}`;
  const showError = (err: unknown) => {
    notice.textContent = message(err);
  };

  function choose(data: Account, client: string, scope: string[], grant?: Grant) {
    notice.textContent = '';
    const selected = new Set(grant?.projects.map((p) => p.id));
    const option = (id: string, title: string, detail: string) =>
      `<label class="flex items-start gap-2 mb-2"><input type="checkbox" name="${id}"><span><strong>${title}</strong><small>${detail}</small></span></label>`;
    panel.innerHTML = `<h1>${grant ? `Shared Scope for ${esc(client)}` : `Connect to ${esc(client)}`}</h1>
      <p>Sharing as ${esc(data.account)}. Internal Notes and internal-only Wikis are excluded.</p>
      <form>
        <div class="flex items-center justify-between gap-2"><h2>Projects to Share</h2><span class="text-sm mt-3" id="chosen" role="status"></span></div>
        <input type="search" class="form-control" placeholder="Search by project name or key" aria-label="Search projects">
        <div class="connector-list">${data.projects
          .map(
            (p) => `<label class="connector-project flex items-center gap-2">
          <input type="checkbox" name="project" value="${p.id}" ${selected.has(p.id) ? 'checked' : ''}>
          <span class="connector-mark" style="background:${safeColor(p.icon_color)}"></span>
          <strong>${esc(p.name)}</strong><small>${esc(p.project_key)}</small></label>`
          )
          .join('')}
          <p class="connector-none" hidden>No matching projects.</p></div>
        ${
          grant
            ? '<p>Event subscriptions for unchecked projects will stop.</p>'
            : `<h2>Allowed Actions</h2>
        <p class="flex items-center gap-2">${ICONS.check} View Issues, public comments, and assignee candidates</p>
        ${scope.includes('tasks:write') ? option('write', 'Edit Issues and public comments', 'Create issues, change assignees and reviewers, pass the ball, and post comments.') : ''}
        ${scope.includes('content:read') ? option('content', 'View content', 'Read Wikis, Documents, and shared Files.') : ''}
        ${scope.includes('content:read') && scope.includes('content:write') ? option('contentWrite', 'Edit content', 'Create and update Wikis and Documents, and add or move Files.') : ''}
        ${scope.includes('diagrams:read') ? option('diagrams', 'View Diagrams and templates', 'Check Diagrams and history in selected projects. For Diagrams you can edit, shapes and text can also be read.') : ''}
        ${scope.includes('diagrams:read') && scope.includes('diagrams:write') ? option('diagramsWrite', 'Create and edit Diagrams', 'Create from templates, rename or edit text in single-editor Diagrams, and add pages.') : ''}
        ${scope.includes('items:delete') && (scope.includes('tasks:write') || scope.includes('content:write')) ? option('delete', 'Allow deletion', 'Delete editable items one at a time. Deleting an Issue or Wiki also removes its comments and attachments.') : ''}
        ${scope.includes('events:subscribe') ? option('events', 'Allow notification subscriptions', 'After connecting, tell Dots or another app the target and conditions once, and updates will arrive automatically.') : ''}`
        }
        <div class="connector-actions flex justify-end gap-2 mt-3"><button class="btn" type="button" id="deny">${grant ? 'Cancel' : 'Deny'}</button>
        <button class="btn btn-primary" type="submit" disabled>${grant ? 'Save Changes' : 'Allow Selected Projects'}</button></div>
      </form>`;
    const form = panel.querySelector('form')!;
    const projects = [...form.querySelectorAll<HTMLInputElement>('input[name=project]')];
    const search = form.querySelector<HTMLInputElement>('input[type=search]')!;
    const submit = form.querySelector<HTMLButtonElement>('button[type=submit]')!;
    const deny = form.querySelector<HTMLButtonElement>('#deny')!;
    let busy = false;
    function refresh() {
      const checked = (name: string) => !!form.querySelector<HTMLInputElement>('input[name="' + name + '"]:checked');
      const enable = (name: string, allowed: boolean) => {
        const box = form.querySelector<HTMLInputElement>('input[name="' + name + '"]');
        if (!box) return;
        box.disabled = !allowed;
        if (!allowed) box.checked = false;
      };
      enable('contentWrite', checked('content'));
      enable('diagramsWrite', checked('diagrams'));
      enable('delete', checked('write') || checked('contentWrite'));
      const count = projects.filter((p) => p.checked).length;
      panel.querySelector('#chosen')!.textContent = count + ' selected';
      submit.disabled = busy || !count;
      deny.disabled = busy;
      const filter = search.value.trim().toLowerCase();
      for (const input of projects) {
        const label = input.closest('label')!;
        label.hidden = !label.textContent.toLowerCase().includes(filter);
      }
      panel.querySelector<HTMLElement>('.connector-none')!.hidden = projects.some((p) => !p.closest('label')!.hidden);
    }
    form.onchange = refresh;
    search.oninput = refresh;
    refresh();
    async function decide(allow: boolean) {
      if (busy) return;
      if (!allow && grant) {
        await load();
        return;
      }
      const selection = new FormData(form);
      const body = { userId: data.userId, projects: selection.getAll('project').map(Number) };
      busy = true;
      refresh();
      try {
        if (grant) {
          await api(endpoint + '/' + grant.id, { method: 'PATCH', body });
          if (current()) await load();
        } else {
          const result = await api(consentUrl, {
            method: 'POST',
            body: {
              ...body,
              action: allow ? 'allow' : 'deny',
              write: selection.has('write'),
              content: selection.has('content'),
              contentWrite: selection.has('contentWrite'),
              diagrams: selection.has('diagrams'),
              diagramsWrite: selection.has('diagramsWrite'),
              delete: selection.has('delete'),
              events: selection.has('events'),
            },
          });
          if (current()) location.replace(result.redirect);
        }
      } catch (err) {
        showError(err);
        busy = false;
        refresh();
      }
    }
    form.onsubmit = (e) => {
      e.preventDefault();
      void decide(true);
    };
    deny.onclick = () => void decide(false);
  }

  function manage(data: Settings) {
    const connected = data.grants.length > 0;
    const setup = `<h2>MCP Endpoint URL</h2>
      <div class="flex items-center justify-between gap-2">
        <input class="form-control" readonly aria-label="Endpoint URL" value="${esc(data.endpoint)}">
        <button type="button" class="btn btn-primary" id="copy">${ICONS.copy} Copy</button>
      </div>
      ${location.protocol === 'https:' ? '' : '<p class="auth-notice">This is a local URL. For external apps, use your published HTTPS URL.</p>'}
      <p>In the web version of <a href="https://chatgpt.com/plugins" target="_blank" rel="noopener noreferrer">ChatGPT Plugins ${ICONS.externalLink}</a>, open "+ -> Add custom MCP server". Name it Tasklog, paste the URL, and choose OAuth Dynamic Client Registration (DCR).</p>
      <p>After adding it, sign in to Tasklog and select the projects to share and allowed actions. You can use the same URL for Claude custom connectors.</p>`;
    panel.innerHTML = `<h1>AI Integrations</h1>
      ${
        state.diagramsEnabled && state.user?.role !== 'guest' && !state.user?.link
          ? `<section class="connector-create-diagram">
        <h2>Create Diagrams in Tasklog</h2>
        <p>${document.body.dataset.ai === 'on' ? 'Describe the diagram you want in plain text to generate an editable draft.' : 'Separate steps with arrows or line breaks to build an editable diagram.'} No external app connection is required.</p>
        <a class="btn btn-primary" href="/diagrams?ai=1" data-nav="/diagrams?ai=1">${document.body.dataset.ai === 'on' ? ICONS.sparkle + ' Draw with AI' : ICONS.diagram + ' Draw from Text'}${ICONS.arrowRight}</a>
      </section>`
          : ''
      }
      <h2>Connect External AI (MCP)</h2>
      <p>Hand off tasks and check content from ChatGPT or Dots.</p>
      ${data.enabled ? (connected ? '' : setup) : '<p class="auth-notice">AI Integrations are not configured. Set MCP_CONNECTOR_SECRET as the space operator to enable connections.</p>'}
      ${
        connected
          ? `<div class="flex items-center justify-between"><h2>Connected Apps</h2><button type="button" class="auth-link-button" id="reload">Refresh Subscriptions</button></div>
        ${data.grants.map(grantCard).join('')}`
          : ''
      }
      ${data.enabled && connected ? `<details class="mt-3"><summary>Connect another app</summary>${setup}</details>` : ''}
      ${
        data.enabled && state.diagramsEnabled
          ? `<details class="mt-3"><summary>How to create Diagrams from external AI</summary>
        <p>When connecting, pick a destination project and allow "View Diagrams and templates" and "Create and edit Diagrams". Reconnect to add permissions to an existing connection.</p>
        <p>Example prompt: Create a Diagram titled "Next Quarter Goals" from the OKR Planning template with the objective "Simplify onboarding", and share the edit link.</p>
        <p>For collaboratively edited Diagrams, the committed version can be read. Personal Diagrams are not shared.</p></details>`
          : ''
      }
      <details class="mt-3"><summary>How to ask Dots from your phone</summary>
        <p>After connecting on the web, open Dots on your phone and confirm Tasklog is available.</p>
        <p>"Show my tasks due this week"<br>"Create a task to send the quote by Friday"<br>"Show issues where I hold the ball"<br>"Summarize the latest meeting notes in the Wiki"</p>
      </details>`;
    const reload = panel.querySelector<HTMLButtonElement>('#reload');
    if (reload) reload.onclick = () => void load();
    const copy = panel.querySelector<HTMLButtonElement>('#copy');
    if (copy) copy.onclick = () => void copyText(data.endpoint, 'Endpoint URL copied');
    for (const button of panel.querySelectorAll<HTMLButtonElement>('[data-copy]')) {
      button.onclick = () =>
        void copyText(
          `Subscribe to issue creation, updates, and public comments for ${button.dataset.copy} in Tasklog. When something changes, post a summary and issue link to this chat. Do not modify issues.`,
          'Prompt copied. Paste and send it in Dots.'
        );
    }
    for (const grant of data.grants) {
      panel.querySelector<HTMLButtonElement>(`[data-edit="${grant.id}"]`)!.onclick = () =>
        choose(data, grant.client_name, grant.scope.split(' '), grant);
      const revoke = panel.querySelector<HTMLButtonElement>(`[data-revoke="${grant.id}"]`)!;
      revoke.onclick = async () => {
        if (!confirm('Disconnect ' + grant.client_name + '? Event subscriptions for this connection will also stop.')) return;
        revoke.disabled = true;
        try {
          await api(endpoint + '/' + grant.id, { method: 'DELETE' });
          if (current()) await load();
        } catch (err) {
          revoke.disabled = false;
          showError(err);
        }
      };
    }
  }

  async function load() {
    notice.textContent = '';
    try {
      if (query) {
        const data: Consent = await api(consentUrl);
        if (current()) choose(data, data.client, data.scope);
      } else {
        const data: Settings = await api(endpoint);
        if (current()) manage(data);
      }
    } catch (err) {
      panel.textContent = '';
      showError(err);
    }
  }
  await load();
}
