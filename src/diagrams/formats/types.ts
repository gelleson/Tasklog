import { MAX_SCENE_BYTES, type Scene } from '../../../spec/diagrams/scene.ts';

export type DiagramFormat = 'drawio' | 'mermaid' | 'scene';
export type ImportWarning = { pageId: string; cellId: string; reason: string };
export type ImportedAsset = { id: string; mime: string; bytes: Uint8Array<ArrayBuffer> };
export type ImportedPage = {
  sourcePageId: string;
  pageId: string;
  name: string;
  cells: { cellId: string; elementId: string }[];
};

/** Supplemental metadata alongside the rendered preview manifest. IDs are scoped to the original page. */
export type ImportManifest = {
  schema: 1;
  format: DiagramFormat;
  sha256: string;
  pages: ImportedPage[];
  counts: { pages: number; elements: number; connectors: number; assets: number; warnings: number };
  warnings: ImportWarning[];
};

export type DiagramImport = {
  format: DiagramFormat;
  source: Uint8Array<ArrayBuffer>;
  sha256: string;
  /** A separate editable conversion. Mermaid uses its source and a whole-diagram preview instead. */
  scene: Scene;
  manifest: ImportManifest;
  warnings: ImportWarning[];
  assets: ImportedAsset[];
};

export type ImportResponse = { result: DiagramImport } | { error: string };
export const DRAWIO_LIMIT = 10 * 1024 * 1024;
export const MERMAID_LIMIT = 200_000;

export function formatOf(name: string): DiagramFormat {
  if (/\.(?:drawio|xml)$/i.test(name)) return 'drawio';
  if (/\.(?:mmd|mermaid)$/i.test(name)) return 'mermaid';
  if (/\.json$/i.test(name)) return 'scene';
  throw new Error('Supported formats are .drawio, .xml, .mmd, .mermaid, and .json');
}

export function checkSize(format: DiagramFormat, size: number) {
  if (!size) throw new Error('File is empty');
  if (format === 'drawio' && size > DRAWIO_LIMIT) throw new Error('draw.io files must be 10 MiB or smaller');
  if (format === 'mermaid' && size > MERMAID_LIMIT) throw new Error('Mermaid file is too large');
  if (size > MAX_SCENE_BYTES) throw new Error('Standard diagram files must be 16 MiB or smaller');
}
