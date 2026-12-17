import type { Box } from '../doc/model';

/** A run of text with inline formatting. */
export interface Run {
  text: string;
  bold?: boolean;
  italic?: boolean;
  sub?: boolean;
  sup?: boolean;
  /** A footnote reference mark; the id points into FlowDoc.footnotes. `text` is empty. */
  noteId?: number;
}

export interface FlowImage {
  png: Uint8Array;
  widthPx: number;
  heightPx: number;
  /** Size on the page in points (for layout in the output). */
  widthPt: number;
  heightPt: number;
  /** File name used in the media folder, e.g. "figure-1.png". */
  name: string;
}

export type FlowBlock =
  | { kind: 'heading'; level: number; runs: Run[]; page: number }
  | { kind: 'paragraph'; runs: Run[]; page: number }
  | { kind: 'quote'; runs: Run[]; page: number }
  | { kind: 'caption'; label: 'Figure' | 'Table'; runs: Run[]; page: number }
  | { kind: 'table'; rows: string[][]; page: number }
  /** A picture. `box` (page points) is where it sits; `image` is filled in by the cropper. */
  | { kind: 'image'; alt: string; page: number; box: Box; image?: FlowImage }
  /** A display equation. `runs` holds Unicode text when readable; otherwise `image` holds the crop. `number` is the placeholder number. */
  | { kind: 'equation'; number: number; page: number; box: Box; runs?: Run[]; latex?: string; image?: FlowImage;
      /** Born-digital equation that needs a picture (stacked parts): its text in reading order, kept beside the picture so symbols stay searchable. */
      fallbackText?: Run[] };

export interface Footnote { id: number; runs: Run[] }

export interface FlowDoc {
  title?: string;
  blocks: FlowBlock[];
  footnotes: Footnote[];
}

export function runsText(runs: readonly Run[]): string {
  return runs.map(r => r.text).join('');
}
