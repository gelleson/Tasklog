import { api, asText, esc, navigate, openModal, state, toast, type ApiData } from '../api.ts';
import { releasePath } from './burndown.ts';

function planPicker(release?: ApiData) {
  const plans: ApiData[] = state.projectMeta?.milestones ?? [];
  const selected = release ? (release.milestone_id ?? 0) : 'auto';
  return `<div class="form-group">
    <label for="release-plan" class="form-label">Milestone</label>
    <select id="release-plan" name="milestone_id" class="form-control">
      ${release ? '' : '<option value="auto">Auto-select from tag</option>'}
      <option value="0" ${selected === 0 ? 'selected' : ''}>No milestone</option>
      ${plans.map((m) => `<option value="${m.id}" ${selected === m.id ? 'selected' : ''}>${esc(m.name)}${m.archived ? ' (archived)' : ''}</option>`).join('')}
    </select>
    <small>${release ? 'Changing this recalculates the published snapshot from history. Issue schedules and statuses are not changed.' : 'For v3.3.1, it looks for "3.3.1" and then "3.3". If nothing matches, you can choose one later.'}</small>
  </div>`;
}

function newReleaseFields(projectKey: string) {
  const repos: ApiData[] = state.currentProject?.git_enabled ? (state.projectMeta?.githubRepos ?? []) : [];
  return `${
    repos.length
      ? `<div class="form-group">
    <label for="release-source" class="form-label">Source</label>
    <select name="repo_id" id="release-source" class="form-control">
      <option value="">Register manually</option>
      ${repos.map((repo) => `<option value="${repo.id}">Import from GitHub · ${esc(repo.owner)}/${esc(repo.repo)}</option>`).join('')}
    </select>
  </div>`
      : ''
  }
  <div class="form-group">
    <label for="release-tag" class="form-label">Tag Name (required)</label>
    <input id="release-tag" class="form-control" name="tag" placeholder="v3.3.1" maxlength="128" required />
  </div>
  ${planPicker()}
  <p data-github hidden>Imports publish date, changelog, and linked issues from a published GitHub release.</p>
  <fieldset data-manual>
    <div class="form-group">
      <label for="release-at" class="form-label">Published At</label>
      <input class="form-control" id="release-at" type="datetime-local" step="1" name="published_at"/>
      <small>Uses your device's local time. Leave blank to use the current time.</small>
    </div>
    <div class="form-group">
      <label for="release-keys" class="form-label">Included Issue Keys</label>
      <input class="form-control" id="release-keys" name="issue_keys" maxlength="8000" placeholder="${esc(projectKey)}-12, ${esc(projectKey)}-15"/>
      <small>Separate multiple keys with commas or spaces.</small>
    </div>
    <div class="form-group">
      <label for="release-notes" class="form-label">Release Notes</label>
      <textarea class="form-control" name="notes" id="release-notes" rows="3" maxlength="8000" placeholder="Key changes in this release"></textarea>
    </div>
  </fieldset>`;
}

function requestBody(data: FormData, editing: boolean) {
  const milestone = data.get('milestone_id');
  const body: Record<string, unknown> = milestone === 'auto' ? {} : { milestone_id: Number(milestone) };
  if (editing) return body;
  body.tag = asText(data.get('tag')).trim();
  if (data.get('repo_id')) body.repo_id = Number(data.get('repo_id'));
  else {
    if (data.get('published_at')) body.published_at = new Date(asText(data.get('published_at'))).toISOString();
    body.issue_keys = data.get('issue_keys');
    body.notes = data.get('notes');
  }
  return body;
}

export function openReleaseForm(projectKey: string, release?: ApiData) {
  const base = '/projects/' + encodeURIComponent(projectKey) + '/releases';
  const path = '/api' + base + (release ? '/' + encodeURIComponent(release.id) : '');
  openModal(
    release ? `${release.tag} Settings` : 'Register Release',
    `<form class="release-form">
      ${release ? planPicker(release) : newReleaseFields(projectKey)}
      <div role="alert" class="release-error"></div>
      <div class="release-actions">
        ${release ? '<button type="button" data-delete class="btn">Delete Record</button>' : ''}
        <button type="button" data-cancel class="btn">Cancel</button>
        <button type="submit" class="btn btn-primary">${release ? 'Save' : 'Register'}</button>
      </div>
    </form>`,
    (dialog, close) => {
      const form = dialog.querySelector('form')!;
      const source = form.querySelector<HTMLSelectElement>('#release-source');
      const submit = form.querySelector<HTMLButtonElement>('[type=submit]')!;
      const failure = form.querySelector<HTMLElement>('[role=alert]')!;
      const remove = form.querySelector<HTMLButtonElement>('[data-delete]');
      if (source)
        source.onchange = () => {
          const manual = form.querySelector('fieldset')!;
          manual.hidden = manual.disabled = Boolean(source.value);
          form.querySelector<HTMLElement>('[data-github]')!.hidden = !source.value;
          submit.textContent = source.value ? 'Import' : 'Register';
        };
      form.querySelector<HTMLButtonElement>('[data-cancel]')!.onclick = close;
      const save = async (deleting: boolean) => {
        if (submit.disabled) return;
        failure.textContent = '';
        const text = submit.textContent;
        submit.textContent = deleting ? 'Deleting...' : 'Saving...';
        submit.disabled = true;
        if (remove) remove.disabled = true;
        try {
          const res = await api(
            path,
            deleting
              ? { method: 'DELETE' }
              : { method: release ? 'PATCH' : 'POST', body: requestBody(new FormData(form), Boolean(release)) }
          );
          if (!dialog.open) return;
          close();
          toast(deleting ? 'Release record deleted' : 'Release saved');
          navigate(deleting ? base : releasePath(projectKey, res.release.id));
        } catch (err) {
          failure.textContent = (err as Error).message;
          submit.disabled = false;
          submit.textContent = text;
          if (remove) remove.disabled = false;
        }
      };
      if (remove)
        remove.onclick = () => {
          if (confirm(`Delete the record and published snapshot for ${release.tag}? Issues and the GitHub release will not be deleted.`)) void save(true);
        };
      form.onsubmit = (e) => {
        e.preventDefault();
        void save(false);
      };
    }
  );
}
