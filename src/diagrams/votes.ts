import { api, toast } from '../api.ts';
import { diagramsPath, type DiagramInfo } from './client.ts';

type VoteTarget = { id: string; rev: number; anchor: string; canEdit: boolean };

/** Load only when the signed-in user opens the vote panel on a saved team/project diagram. */
export function mountDiagramVotes(host: HTMLElement, { id, rev, anchor, canEdit }: VoteTarget) {
  const path = `/api/diagrams/${encodeURIComponent(id)}/revisions/${rev}/votes/${encodeURIComponent(anchor)}`;
  const panel = document.createElement('div');
  const status = document.createElement('output');
  const buttons: HTMLButtonElement[] = [];
  let disposed = false;
  async function submit(voted?: boolean) {
    for (const b of buttons) b.disabled = true;
    status.textContent = 'Checking...';
    try {
      const options = voted === undefined ? {} : { method: 'PUT', headers: { 'Idempotency-Key': crypto.randomUUID() }, body: { voted } };
      const result: { count: number } = await api(path, options);
      if (!disposed) status.textContent = `Rev ${rev}: ${result.count} votes`;
    } catch (err) {
      if (!disposed) status.textContent = err instanceof Error ? err.message : 'Could not check votes';
    } finally {
      if (!disposed) for (const b of buttons) b.disabled = false;
    }
  }
  function action(label: string, voted?: boolean) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn-sm';
    button.textContent = label;
    button.onclick = () => void submit(voted);
    buttons.push(button);
  }
  if (canEdit) {
    action('Vote for this revision', true);
    action('Remove my vote', false);
  }
  action('Refresh votes');
  panel.append(status, ...buttons);
  host.replaceChildren(panel);
  void submit();
  return () => {
    disposed = true;
    panel.remove();
  };
}

export function mountVotingSettings(
  panel: HTMLElement,
  diagram: DiagramInfo,
  settings: HTMLButtonElement,
  votes: HTMLButtonElement | null,
  signal: AbortSignal
) {
  panel.classList.add('diagram-voting-settings');
  panel.innerHTML = `<label><strong>Enable voting on this diagram</strong>
    <input type="checkbox" role="switch" aria-describedby="vote-description" ${diagram.voting_enabled ? 'checked' : ''}></label>
    <p id="vote-description">Use this to compare multiple options. Editors get one vote per revision, and viewers can see the vote count.</p>
    <output aria-live="polite"></output>`;
  const toggle = panel.querySelector('input')!;
  const status = panel.querySelector('output')!;
  const state = () => (diagram.voting_enabled ? 'on' : 'off');
  status.textContent = 'Currently ' + state() + '. Changes are saved automatically.';
  toggle.onchange = async () => {
    settings.disabled = toggle.disabled = true;
    status.textContent = 'Saving...';
    try {
      const result: { diagram: DiagramInfo } = await api(diagramsPath(diagram.id), {
        method: 'PATCH',
        headers: { 'Idempotency-Key': crypto.randomUUID() },
        body: { voting_enabled: toggle.checked, expected_updated_at: diagram.updated_at, base_rev: diagram.head, epoch: diagram.epoch },
      });
      if (signal.aborted) return;
      diagram.voting_enabled = result.diagram.voting_enabled;
      diagram.updated_at = result.diagram.updated_at;
      if (votes) votes.hidden = !diagram.voting_enabled;
      status.textContent = 'Saved voting setting as ' + state() + '.';
    } catch (err) {
      if (signal.aborted) return;
      const message =
        err instanceof Error && 'status' in err && err.status === 409
          ? 'The diagram was updated. Reload before changing settings.'
          : err instanceof Error
            ? err.message
            : 'Could not save voting settings.';
      status.textContent = message;
      if (!panel.isConnected) toast(message, 'error');
    } finally {
      toggle.checked = diagram.voting_enabled;
      settings.disabled = toggle.disabled = false;
    }
  };
}
