import type { Revision } from './revisions.ts';
import { blobUrl, readManifest } from './storage.ts';

/** A pending room revision may refer to one previous ready preview of the same authorized diagram. */
export async function previousRoomPreview(db: D1Database, storage: R2Bucket, current: Revision) {
  if (!current.preview_pending || current.rev <= 1) return;
  let previous: Revision | null;
  try {
    previous = await db
      .prepare(`SELECT * FROM diagram_revisions WHERE diagram_id=? AND rev<? AND preview_pending=0 ORDER BY rev DESC LIMIT 1`)
      .bind(current.diagram_id, current.rev)
      .first<Revision>();
  } catch (err) {
    console.error('Failed to search previous diagram preview', err instanceof Error ? err.name : 'Error');
    return;
  }
  if (!previous) return;
  try {
    const manifest = await readManifest(storage, previous);
    return {
      rev: previous.rev,
      pages: new Map(manifest.pages.map((page) => [page.pageId, page])),
      urls: new Map(
        manifest.pages.flatMap((page) =>
          page.previewId ? ([[page.pageId, blobUrl(current.diagram_id, previous.rev, page.previewId)]] as const) : []
        )
      ),
    };
  } catch (err) {
    // An unavailable old image must not hide the available current source.
    console.error('Failed to load previous diagram preview', err instanceof Error ? err.name : 'Error');
  }
}
