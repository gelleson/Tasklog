import type { DiagramImport, ImportWarning } from './types.ts';

const decorations: Record<string, string> = {
  rounded: 'rounded corners',
  arcSize: 'corner radius',
  shadow: 'shadow',
  dashed: 'dashed line',
  gradientColor: 'gradient',
  fontStyle: 'text style',
  fontColor: 'text color',
  fontFamily: 'font',
  opacity: 'opacity',
  startArrow: 'start arrow',
  endArrow: 'end arrow',
  sketch: 'sketch style',
};

// Keep the original per-cell values intact in the import manifest.
function descriptions(reason: string) {
  const [message, keys] = reason.split(': ');
  if (message === 'Unsupported decoration' && keys) return keys.split(', ').map((key) => 'Omitted ' + (decorations[key] ?? 'decoration'));
  if (message === 'Unsupported color') return [keys === 'fillColor' ? 'Changed fill color' : 'Changed stroke color'];
  if (message === 'Size out of range') return [keys === 'fontSize' ? 'Changed font size' : 'Changed stroke width'];
  if (message === 'Replaced unsupported shape with rectangle') return ['Changed shape to rectangle'];
  return [message];
}

export function conversionNotes(imported: DiagramImport) {
  const groups = new Map<string, ImportWarning[]>();
  for (const item of imported.warnings) {
    for (const description of descriptions(item.reason)) {
      const items = groups.get(description) ?? [];
      items.push(item);
      groups.set(description, items);
    }
  }
  const details = document.createElement('details');
  details.className = 'drawio-notes';
  const summary = document.createElement('summary');
  const sorted = [...groups].sort((a, b) => b[1].length - a[1].length);
  const labels = sorted.map(([reason, items]) => reason + ' (' + items.length + ')');
  summary.innerHTML = '<strong>Conversion changes</strong> <span></span>';
  summary.querySelector('span')!.textContent =
    labels.slice(0, 3).join(', ') + (labels.length > 3 ? ', and ' + (labels.length - 3) + ' more' : '');
  details.append(summary);
  details.ontoggle = () => {
    if (!details.open || details.childElementCount > 1) return;
    const names = new Map(imported.manifest.pages.map((page) => [page.sourcePageId || page.pageId, page.name]));
    const list = document.createElement('dl');
    for (const [reason, items] of sorted) {
      const title = document.createElement('dt');
      title.textContent = reason + ' (' + items.length + ')';
      list.append(title);
      const byPage = new Map<string, string[]>();
      for (const { pageId, cellId } of items) {
        const cells = byPage.get(pageId) ?? [];
        if (cellId) cells.push(cellId);
        byPage.set(pageId, cells);
      }
      for (const [id, cells] of byPage) {
        const row = document.createElement('dd');
        row.textContent = (names.get(id) ?? 'Page') + ' (page ID ' + id + ')' + (cells.length ? '  cell IDs: ' + cells.join(', ') : '');
        list.append(row);
      }
    }
    details.append(list);
  };
  return details;
}
