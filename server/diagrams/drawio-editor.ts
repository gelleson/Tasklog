import { requireSession } from '../auth.ts';
import { DRAWIO_DOCUMENT_POLICY } from '../security.ts';
import { diagramsEnabled, type DiagramAccess } from './access.ts';
import { visibleDiagram, type DiagramContext } from './api.ts';
import { unavailable } from './errors.ts';
import { requireRevision } from './revisions.ts';

/** Use the same policy for discovery and direct navigation. A project guest, link or API key cannot launch the editor. */
export function canOpenDrawioEditor(ctx: DiagramContext, d: DiagramAccess): boolean {
  const setting = ctx.env.DIAGRAMS_DRAWIO_EMBED;
  return (
    (setting === '1' || setting === 'true') &&
    diagramsEnabled(ctx.env) &&
    d.format === 'drawio' &&
    d.head > 0 &&
    !d.archived_at &&
    d.write_mode === 'single' &&
    d.canEdit &&
    d.canReadSource &&
    !ctx.user.link &&
    ctx.user.role !== 'guest' &&
    !requireSession(ctx.user, ctx.request).denied
  );
}

/** A full document, not the SPA. The initial HTML contains neither diagram data nor an iframe. */
export async function drawioEditor(ctx: DiagramContext) {
  const { id, env, url } = ctx;
  if (!/^d_[A-Za-z0-9_-]{1,126}$/.test(id) || url.pathname !== '/api/diagrams/' + id + '/drawio-editor' || url.search) return unavailable();
  const d = await visibleDiagram(ctx);
  if (!canOpenDrawioEditor(ctx, d)) return unavailable();
  await requireRevision(env.DB, id, d.head);
  const src = import.meta.env.DEV ? '/src/diagrams/formats/editor-page.ts' : '/drawio-editor.js';
  const page = `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="referrer" content="same-origin">
  <title>Edit in draw.io | Tasklog</title>
  <link rel="stylesheet" href="/drawio-editor.css">
</head>
<body>
  <header>
    <a id="back" href="/diagrams/${id}">Back to diagram</a>
    <strong id="name">Tasklog</strong>
    <button type="button" id="download" hidden>Download draft XML</button>
  </header>
  <p id="status" role="status">Checking edit permissions...</p>
  <main data-id="${id}" data-actor="${ctx.user.id}">
    <section id="consent">
      <h1>Use the external draw.io editor?</h1>
      <p>If you agree, the XML for all pages of this diagram will be sent to <strong>https://embed.diagrams.net</strong>, including hidden content, embedded images, and metadata. It may also make requests to referenced external resources such as images.</p>
      <p>Tasklog issues, comments, and credentials are not sent. If the diagram contains confidential information, click "Back to diagram" to download the source file, edit it locally, and re-upload it.</p>
      <p>Unsaved XML changes are backed up on this device. Clicking "Save" in draw.io stores the XML and page PNG previews as a new revision in Tasklog.</p>
      <button type="button" id="start" disabled>Agree and open latest revision</button>
      <div id="recovery"></div>
    </section>
    <noscript>JavaScript is required to edit. Return to the diagram to download the source file.</noscript>
  </main>
  <script type="module" src="${src}"></script>
</body>
</html>`;
  return new Response(page, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': DRAWIO_DOCUMENT_POLICY,
      'Cache-Control': 'private, no-store',
      'X-Robots-Tag': 'noindex, nofollow',
      'Referrer-Policy': 'same-origin',
    },
  });
}
