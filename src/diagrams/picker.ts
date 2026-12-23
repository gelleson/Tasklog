import { api, esc, ICONS, openModal, toast } from '../api.ts';
import { listDiagrams, readDiagram, reserveDiagram, type DiagramInfo } from './client.ts';

export { selectedTopLevelMermaid } from '../../spec/diagrams/mermaid-fence.ts';

interface MermaidSelection {
  source: string;
  apply(markdown: string, replace: boolean): boolean;
}

export function openDiagramPicker(
  projectKey: string,
  fixed: boolean,
  insert: (markdown: string) => void,
  mermaid?: MermaidSelection
): void {
  openModal(
    'Insert diagram',
    `<form class="diagram-picker-search"><label>Select from Diagrams<input class="form-control" name="q" type="search" maxlength="120" placeholder="Search by diagram name" autofocus></label><button class="btn">${ICONS.search}Search</button></form>
    <div class="diagram-form" data-results aria-live="polite"></div>${
      projectKey && mermaid
        ? `<form class="diagram-form" data-save-mermaid><h2>Save selected Mermaid as a shared diagram</h2>
      <label>Diagram name <input class="form-control" name="title" placeholder="e.g. Release workflow" required maxlength="200"></label>
      <label>Mermaid source <textarea class="form-control" name="source" rows="6" required maxlength="200000"></textarea></label>
      <label><input type="checkbox" name="replace"> Replace the original code block with the embedded diagram</label>
      <button class="btn btn-primary">Save to project</button><p data-mermaid-status role="status"></p><div data-mermaid-image></div></form>`
        : ''
    }`,
    (dialog, close) => {
      const root = dialog.querySelector<HTMLElement>('[data-results]')!;
      const form = dialog.querySelector<HTMLFormElement>('form')!;
      let seq = 0;
      if (projectKey && mermaid) enableMermaidSave(dialog, projectKey, fixed, mermaid, close);
      async function select(item: DiagramInfo): Promise<void> {
        const cursor = ++seq;
        try {
          const detail = await readDiagram(item.id);
          if (cursor !== seq || !dialog.isConnected) return;
          const pages = detail.pages;
          root.innerHTML = `<h2>${esc(item.title)}</h2><p>Inserting adds a preview. The diagram is only visible to users with view access.</p>
          <label>Scope to insert<select class="form-control" name="page"><option value="">Whole diagram</option>${
            detail.capabilities.can_edit
              ? pages.map((page) => `<option value="${esc(page.page_id)}">${esc(page.name)}</option>`).join('')
              : ''
          }</select></label>
          <label><input type="checkbox" name="fixed" ${fixed ? 'checked' : ''}> Pin to revision ${detail.revision?.rev ?? item.head} (do not reflect updates)</label>
          <button type="button" class="btn btn-primary" data-insert>Insert this diagram</button>`;
          const button = root.querySelector<HTMLButtonElement>('[data-insert]')!;
          button.onclick = () => {
            button.disabled = true;
            const selectedSeq = seq;
            const fixedSelection = root.querySelector<HTMLInputElement>('input[name=fixed]')?.checked === true;
            const rev = detail.revision?.rev ?? item.head;
            void (async () => {
              const q = new URLSearchParams({ view: 'embed' });
              const page = root.querySelector<HTMLSelectElement>('select[name=page]')!.value;
              if (page) {
                const reply: { anchor_id: string } = await api('/api/diagrams/' + encodeURIComponent(item.id) + '/anchors', {
                  method: 'POST',
                  headers: { 'Idempotency-Key': crypto.randomUUID() },
                  body: { rev, target: { kind: 'page', pageId: page } },
                });
                q.set('anchor', reply.anchor_id);
              }
              if (fixedSelection && rev) q.set('rev', String(rev));
              if (!dialog.isConnected || selectedSeq !== seq) return;
              const title = item.title.replace(/[\\[\]\\\n\r]/g, ' ');
              insert(`\n\n[${title}](/diagrams/${encodeURIComponent(item.id)}?${q})\n\n`);
              close();
            })().catch((e: unknown) => {
              if (dialog.isConnected) toast(e instanceof Error ? e.message : 'Failed to insert', 'error');
              button.disabled = false;
            });
          };
        } catch (e) {
          if (dialog.isConnected) root.textContent = e instanceof Error ? e.message : 'Could not open diagram';
        }
      }

      async function search(): Promise<void> {
        const cursor = ++seq;
        root.textContent = 'Loading...';
        try {
          const value = new FormData(form).get('q');
          const q = typeof value === 'string' ? value.trim() : '';
          const query = new URLSearchParams({ q, limit: '30' });
          const path = q || !projectKey ? '/api/diagrams' : '/api/projects/' + encodeURIComponent(projectKey) + '/diagrams';
          const data = await listDiagrams(path, query);
          if (!dialog.isConnected || cursor !== seq) return;
          root.textContent = '';
          for (const item of data.items.filter((row) => row.head > 0)) {
            const button = document.createElement('button');
            button.className = 'btn diagram-picker-result';
            button.type = 'button';
            button.innerHTML = `${ICONS.diagram}<span>${esc(item.title)}</span>${ICONS.chevronRight}`;
            button.onclick = () => {
              void select(item);
            };
            root.append(button);
          }
          if (!root.childElementCount) {
            const href = projectKey ? '/projects/' + encodeURIComponent(projectKey) + '/diagrams' : '/diagrams';
            root.innerHTML = `<p>${q ? 'No matching diagrams found.' : 'No diagrams available to insert yet.'}</p>
              <a href="${esc(href)}" target="_blank" rel="noopener">Open Diagrams in a new tab ${ICONS.externalLink}</a>`;
          }
        } catch (e) {
          if (dialog.isConnected) root.textContent = e instanceof Error ? e.message : 'Could not search diagrams';
        }
      }
      form.onsubmit = (e) => {
        e.preventDefault();
        void search();
      };
      void search();
    }
  );
}

function enableMermaidSave(
  dialog: HTMLDialogElement,
  projectKey: string,
  fixed: boolean,
  selection: MermaidSelection,
  close: () => void
): void {
  const form = dialog.querySelector<HTMLFormElement>('[data-save-mermaid]')!;
  const source = form.querySelector<HTMLTextAreaElement>('textarea[name=source]')!;
  const status = form.querySelector<HTMLElement>('[data-mermaid-status]')!;
  const result = form.querySelector<HTMLElement>('[data-mermaid-image]')!;
  const button = form.querySelector<HTMLButtonElement>('button')!;
  source.value = selection.source;
  const isOpen = () => dialog.isConnected && dialog.open;
  let pending:
    | {
        source: string;
        title: string;
        reserveKey: string;
        saveKey: string;
        diagram?: DiagramInfo;
        snapshot?: import('./mermaid-share.ts').MermaidSnapshot;
      }
    | undefined;
  form.onsubmit = (event) => {
    event.preventDefault();
    const fields = new FormData(form);
    const titleValue = fields.get('title');
    const title = typeof titleValue === 'string' ? titleValue.trim() : '';
    const text = source.value;
    if (!title || !text.trim() || button.disabled) return;
    button.disabled = true;
    status.textContent = 'Validating diagram...';
    if (pending?.source !== text || pending.title !== title) {
      pending = { source: text, title, reserveKey: crypto.randomUUID(), saveKey: crypto.randomUUID() };
    }
    const attempt = pending;
    void (async () => {
      const [{ importDiagram }, { prepareMermaidSnapshot, publishMermaidSnapshot }] = await Promise.all([
        import('./formats/index.ts'),
        import('./mermaid-share.ts'),
      ]);
      attempt.snapshot ??= await prepareMermaidSnapshot(await importDiagram(new File([text], 'diagram.mmd')), result);
      if (!isOpen()) return;
      if (!attempt.diagram) {
        const { project }: { project: { id: number; project_key: string } } = await api('/api/projects/' + encodeURIComponent(projectKey));
        if (!Number.isSafeInteger(project.id) || project.project_key !== projectKey)
          throw new Error('Could not verify the destination project.');
        if (!isOpen()) return;
        attempt.diagram = await reserveDiagram(title, 'mermaid', project.id, false, attempt.reserveKey);
      }
      const { id, epoch } = attempt.diagram;
      const rev = await publishMermaidSnapshot(id, 0, epoch, title, attempt.saveKey, attempt.snapshot);
      if (!isOpen()) return;
      const query = new URLSearchParams({ view: 'embed' });
      if (fixed) query.set('rev', String(rev));
      const markdown = `[${title.replace(/[\\[\]\n\r]/g, ' ')}](/diagrams/${encodeURIComponent(id)}?${query})`;
      if (selection.apply(markdown, fields.get('replace') === 'on')) close();
      else {
        status.textContent = 'The diagram is saved, but was not inserted because the text being edited changed.';
        const copy = document.createElement('input');
        copy.readOnly = true;
        copy.value = markdown;
        copy.setAttribute('aria-label', 'Markdown link to saved diagram');
        result.append(copy);
        copy.select();
        source.readOnly = true;
      }
    })()
      .catch((err: unknown) => {
        if (dialog.isConnected) status.textContent = err instanceof Error ? err.message.split('\n')[0] : 'Could not save Mermaid diagram.';
      })
      .finally(() => {
        button.disabled = source.readOnly;
      });
  };
}
