import { loadOriginal, readDiagram, type DiagramInfo } from '../client.ts';
import { drawioPreview, drawioVersion, priorDrawioMapping } from './drawio-version.ts';
import { editorDrafts, type DrawioDraft } from './editor-drafts.ts';
import { createEditorProtocol, editorUrl } from './editor-protocol.ts';
import { importDiagram } from './index.ts';

function downloadXml(xml: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([xml], { type: 'application/xml' }));
  a.download = 'Tasklog-recovery.drawio';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function mount() {
  const main = document.querySelector('main')!;
  const id = main.dataset.id!;
  const actor = Number(main.dataset.actor);
  const life = new AbortController();
  const { signal } = life;
  const status = document.querySelector<HTMLElement>('#status')!;
  const name = document.querySelector<HTMLElement>('#name')!;
  const back = document.querySelector<HTMLAnchorElement>('#back')!;
  const start = document.querySelector<HTMLButtonElement>('#start')!;
  const download = document.querySelector<HTMLButtonElement>('#download')!;
  const consent = document.querySelector<HTMLElement>('#consent')!;
  const recovery = document.querySelector<HTMLElement>('#recovery')!;
  const drafts = editorDrafts(actor, id);
  const inform = (message: string) => {
    status.textContent = message;
  };
  function failed(error: unknown) {
    if (signal.aborted) return;
    const reason = error instanceof Error ? error.message : 'Unable to continue editing.';
    inform(reason + (download.hidden ? ' Return to the diagram to download the original file.' : ' Download the XML, then return to the diagram to save from file.'));
  }
  async function authorized(base?: DiagramInfo) {
    const { diagram, revision, capabilities, drawio_editor } = await readDiagram(id);
    signal.throwIfAborted();
    if (
      !Number.isSafeInteger(actor) ||
      drawio_editor?.actor_id !== actor ||
      !capabilities.can_edit ||
      !capabilities.can_read_source ||
      diagram.id !== id ||
      diagram.format !== 'drawio' ||
      diagram.archived_at ||
      diagram.write_mode !== 'single' ||
      !revision?.source_blob ||
      !revision.sha256 ||
      revision.rev !== diagram.head
    )
      throw new Error('The external editor is not currently available for this diagram.');
    if (base && (base.head !== diagram.head || base.epoch !== diagram.epoch))
      throw new Error('Another revision was saved first. The latest revision will not be overwritten automatically.');
    return { diagram, revision };
  }
  const { diagram } = await authorized();
  name.textContent = diagram.title;
  const version = () => 'Revision ' + diagram.head;
  inform(version() + ' - Will not connect to the external editor until you consent.');
  let opening = false;
  async function launch(draft?: DrawioDraft) {
    if (opening) return;
    opening = true;
    start.disabled = true;
    try {
      inform('Checking original file and edit permissions...');
      const { revision } = await authorized(diagram);
      const file = draft ? new Blob([draft.xml]) : await (await loadOriginal(id, revision, signal)).blob();
      const parsed = await importDiagram(new File([file], 'original.drawio'), signal);
      if (!draft && revision.sha256 !== parsed.sha256) throw new Error('The original file content does not match the saved version.');
      const xml = new TextDecoder('utf-8', { fatal: true }).decode(parsed.source);
      let previous = await priorDrawioMapping(id, revision, signal);
      await authorized(diagram);
      const access = { enabledByAdmin: true, consented: true };
      const url = editorUrl(access);
      if (!url) throw new Error('External editing is not allowed.');
      const frame = document.createElement('iframe');
      frame.title = 'draw.io external editor';
      frame.referrerPolicy = 'no-referrer';
      frame.sandbox.add('allow-scripts', 'allow-same-origin');
      frame.src = url;
      consent.hidden = true;
      main.append(frame);
      inform('Opening draw.io...');
      const key = drafts.createKey();
      let restored = draft;
      let store = Promise.resolve();
      let waiting: DrawioDraft | null | undefined;
      function persist(value?: string) {
        // Coalesce rapid edits without letting a delayed write land after a successful save or discard.
        waiting = value === undefined ? null : { key, base: diagram.head, epoch: diagram.epoch, changed: Date.now(), xml: value };
        store = store
          .then(async () => {
            const row = waiting;
            waiting = undefined;
            if (row === undefined) return;
            if (row) await drafts.write(row);
            else await drafts.remove(key);
          })
          .catch(() => inform('Could not update local backup data. Download the XML before closing.'));
      }
      let loaded = false;
      const attempt = new AbortController();
      function resetLaunch() {
        clearTimeout(timeout);
        attempt.abort();
        frame.remove();
        back.onclick = download.onclick = null;
        download.hidden = true;
        opening = start.disabled = consent.hidden = false;
      }
      const timeout = window.setTimeout(() => {
        if (loaded || signal.aborted) return;
        protocol?.dispose();
        resetLaunch();
        failed(new Error('Could not connect to the external editor.'));
      }, 30_000);
      const protocol = createEditorProtocol(
        access,
        frame.contentWindow,
        xml,
        {
          async authorize() {
            // Re-read the server gate after init. A slow or reloaded frame never inherits stale permissions.
            await authorized(diagram);
            if (!frame.isConnected || signal.aborted) return false;
            loaded = true;
            clearTimeout(timeout);
            inform(version() + (draft ? ' - Restored from local device. Save to create a new revision.' : ' - Editing externally'));
            return true;
          },
          busy(value) {
            // Export loads a snapshot into the frame, so prevent edits until all pages have returned.
            frame.inert = value;
            if (value) frame.blur();
          },
          async prepare(value) {
            inform('Validating XML...');
            const imported = await importDiagram(new File([value], 'editor.drawio'), signal);
            await authorized(diagram);
            const update = drawioVersion(diagram, imported, 'manual', signal, previous);
            const pageIds = update.manifest.pages.map((p) => p.sourcePageId);
            let submitted = false;
            return {
              pageIds,
              async preview(index, bytes) {
                inform('Saving preview... ' + (index + 1) + '/' + pageIds.length);
                await update.addPreview(index, await drawioPreview(new Blob([bytes], { type: 'image/png' })));
              },
              async commit(attemptSignal) {
                // A replay can legitimately observe the head advanced by its own earlier POST.
                await authorized(submitted ? undefined : diagram);
                attemptSignal.throwIfAborted();
                submitted = true;
                const rev = await update.commit(attemptSignal);
                attemptSignal.throwIfAborted();
                diagram.head = rev;
                previous = update.manifest;
              },
            };
          },
          backupLocally(value) {
            persist(value);
            inform('You have unsaved changes. Use Save in draw.io to create a new revision.');
          },
          saved(latest) {
            persist(latest);
            const original = restored;
            restored = undefined;
            if (original)
              store = store
                .then(async () => {
                  await drafts.removeRestored(original);
                })
                .catch(() => inform('Could not clean up backup data from before recovery.'));
            inform('Saved ' + version() + '.' + (latest ? ' Subsequent changes are unsaved.' : ''));
          },
          confirmDiscard: () => window.confirm('Discard unsaved changes and return to the diagram?'),
          close() {
            persist();
            life.abort();
            void store.then(() => location.replace(back.href));
          },
          failed(error) {
            if (!loaded) resetLaunch();
            failed(error);
          },
        },
        !!draft
      );
      if (!protocol) {
        resetLaunch();
        throw new Error('Could not open external editor.');
      }
      download.hidden = false;
      download.onclick = () => downloadXml(protocol.xml());
      back.onclick = (event) => {
        event.preventDefault();
        protocol.exit();
      };
      window.addEventListener(
        'message',
        (event) => {
          void protocol.receive(event).catch(failed);
        },
        { signal: attempt.signal }
      );
      window.addEventListener(
        'offline',
        () => {
          protocol.disconnect();
          inform('Connection lost. Save after reconnecting, or download the XML.');
        },
        { signal: attempt.signal }
      );
      window.addEventListener(
        'beforeunload',
        (event) => {
          if (!protocol.dirty()) return;
          event.preventDefault();
          event.returnValue = true;
        },
        { signal: attempt.signal }
      );
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timeout);
          protocol.disconnect();
          protocol.dispose();
          attempt.abort();
          frame.remove();
        },
        { once: true, signal: attempt.signal }
      );
    } catch (error) {
      opening = false;
      start.disabled = false;
      consent.hidden = false;
      failed(error);
    }
  }

  window.addEventListener('pagehide', () => life.abort(), { once: true });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) location.reload();
  });
  start.onclick = () => {
    void launch();
  };
  start.disabled = false;
  try {
    for (const draft of await drafts.list()) {
      const row = document.createElement('div');
      const caption = document.createElement('p');
      caption.textContent = 'Local backup XML (edited from revision ' + draft.base + ', ' + new Date(draft.changed).toLocaleString('en-US') + ')';
      row.append(caption);
      const button = (text: string, action: () => void) => {
        const control = document.createElement('button');
        control.type = 'button';
        control.textContent = text;
        control.onclick = action;
        row.append(control);
      };
      if (draft.epoch === diagram.epoch && draft.base === diagram.head)
        button('Consent and restore this XML', () => {
          void launch(draft);
        });
      else caption.append(' It differs from the latest revision, so download the XML and save it as a separate diagram.');
      button('Download XML', () => downloadXml(draft.xml));
      button('Delete backup', () => {
        if (window.confirm('Delete the XML backed up on this device?'))
          void drafts
            .removeRestored(draft)
            .then((removed) => {
              if (removed) row.remove();
              else inform('The backup was modified in another tab. Reopen this page to check.');
            })
            .catch(failed);
      });
      recovery.append(row);
    }
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    inform('Could not open local backup data. Download the XML before closing if you edit.');
  }
}

void mount().catch((error: unknown) => {
  document.querySelector<HTMLElement>('#status')!.textContent = error instanceof Error ? error.message : 'Unable to verify edit permissions.';
});
