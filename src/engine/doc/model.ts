/**
 * Shared document model for every PDFManager work package.
 *
 * COORDINATE CONVENTION (the one rule): all geometry is in PDF points
 * (1 pt = 1/72 inch), origin at the TOP-LEFT of the page as displayed (after
 * the page's /Rotate is applied), x grows right, y grows DOWN. Pixel boxes are
 * derived with `toPixelBox` / `fromPixelBox` and a dpi; nothing stores pixels
 * except `PageImage`. PDF-native coordinates (origin bottom-left, y up) never
 * appear in this model.
 *
 * WP0 owns this file; other packages propose changes through WP0.
 * Pure TypeScript, no DOM access.
 */

/** Axis-aligned rectangle in page points, origin top-left, y down. */
export interface Box {
  /** Left edge, points from the left of the page. */
  x: number;
  /** Top edge, points from the top of the page. */
  y: number;
  /** Width in points (>= 0). */
  w: number;
  /** Height in points (>= 0). */
  h: number;
}

/** Axis-aligned rectangle in pixels of a specific rendered `PageImage`, origin top-left. */
export interface PixelBox {
  /** Left edge in pixels. */
  x: number;
  /** Top edge in pixels. */
  y: number;
  /** Width in pixels. */
  w: number;
  /** Height in pixels. */
  h: number;
}

/** A rendered page bitmap. Pixels are RGBA, 8 bits per channel, row-major, top row first. */
export interface PageImage {
  /** Width in pixels. */
  width: number;
  /** Height in pixels. */
  height: number;
  /** Render resolution in pixels per inch; pixel = point * dpi / 72. */
  dpi: number;
  /** Returns the RGBA bytes (length width*height*4). May be lazy; callers must not mutate the result. */
  getData(): Uint8ClampedArray;
}

/** Where a word came from. */
export type WordSource = 'textLayer' | 'ocr';

/** One word with geometry. */
export interface Word {
  /** The word's text, trimmed, never empty. */
  text: string;
  /** Bounding box in page points, origin top-left. */
  box: Box;
  /** Recognition confidence 0 to 100. Text-layer words are 100. */
  confidence: number;
  /** Baseline y in page points (same origin as `box`), measured under the word's centre; follows line slope. */
  baseline: number;
  /** 'textLayer' if read from the PDF's own text, 'ocr' if recognised from pixels. */
  source: WordSource;
  /** Set only for symbol fonts (ZapfDingbats, Wingdings, Symbol), whose characters are pictures: the font's name. */
  symbolFont?: string;
  /** Where each character boundary falls inside the word (0 to 1, length = characters + 1), from the font's own widths when known. */
  charFrac?: number[];
}

/** A visual line of words, left to right. */
export interface Line {
  /** Words in reading order within the line. */
  words: Word[];
  /** Bounding box of the line in page points. */
  box: Box;
  /** Line text, words joined by single spaces. */
  text: string;
  /** Baseline y in points at the line's horizontal centre. */
  baseline: number;
}

/** What a block is. Set by layout analysis (WP2); OCR alone leaves it 'body'. */
export type RegionType =
  | 'masthead'
  | 'headline'
  | 'body'
  | 'ad'
  | 'table'
  | 'figure'
  | 'caption'
  | 'footnote'
  | 'header'
  | 'footer'
  | 'pageNumber'
  | 'classified'
  | 'callout';

/** A region of the page: a column of body text, a headline, an ad, a figure... */
export interface Block {
  /** What the region is. */
  type: RegionType;
  /** Bounding box in page points. */
  box: Box;
  /** Lines inside the block, top to bottom. Empty for figures and unread ads. */
  lines: Line[];
  /** Position of this block in the page's reading order, 0-based, unique per page. */
  readingIndex: number;
}

/** Everything known about one page. */
export interface PageAnalysis {
  /** 1-based page number in the source document. */
  pageNumber: number;
  /** Page width in points after rotation. */
  width: number;
  /** Page height in points after rotation. */
  height: number;
  /** The page's /Rotate in degrees (0, 90, 180 or 270). */
  rotation: number;
  /** True when the PDF's own text layer holds at least one word. */
  hasTextLayer: boolean;
  /** Words from the text layer and/or OCR. Each word carries its own `source`. */
  words: Word[];
  /** Layout blocks. Empty until a layout step fills them. */
  blocks: Block[];
  /** Resolution used for OCR, if OCR ran. */
  ocrDpi?: number;
  /** Tesseract page-segmentation mode used, if OCR ran. */
  ocrPsm?: number;
  /** Mean word confidence 0-100 of the OCR words, if OCR ran and found words. */
  ocrMeanConfidence?: number;
}

/** Whole-document result. */
export interface DocumentAnalysis {
  /** Number of pages in the source document (not only those analysed). */
  pageCount: number;
  /** Analysed pages, ascending by pageNumber. */
  pages: PageAnalysis[];
  /** Geometry convention marker so consumers can assert it. */
  units: 'pt-top-left';
}

export const DOC_UNITS = 'pt-top-left' as const;

/** Converts a point box to a pixel box at `dpi` (rounded outward to whole pixels). */
export function toPixelBox(box: Box, dpi: number): PixelBox {
  const k = dpi / 72;
  const EPS = 1e-6; // absorb float noise so exact values do not round outward by a pixel
  const x = Math.floor(box.x * k + EPS);
  const y = Math.floor(box.y * k + EPS);
  return { x, y, w: Math.ceil((box.x + box.w) * k - EPS) - x, h: Math.ceil((box.y + box.h) * k - EPS) - y };
}

/** Converts a pixel box rendered at `dpi` to a point box. */
export function fromPixelBox(box: PixelBox, dpi: number): Box {
  const k = 72 / dpi;
  return { x: box.x * k, y: box.y * k, w: box.w * k, h: box.h * k };
}

/** Pixel box of a word at `dpi`. */
export function wordPixelBox(word: Word, dpi: number): PixelBox {
  return toPixelBox(word.box, dpi);
}

/** Smallest box containing all boxes; a zero box for an empty list. */
export function unionBox(boxes: readonly Box[]): Box {
  if (boxes.length === 0) return { x: 0, y: 0, w: 0, h: 0 };
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const b of boxes) {
    x0 = Math.min(x0, b.x);
    y0 = Math.min(y0, b.y);
    x1 = Math.max(x1, b.x + b.w);
    y1 = Math.max(y1, b.y + b.h);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Area of intersection of two boxes, 0 if disjoint. */
export function intersectionArea(a: Box, b: Box): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

/** Intersection over union of two boxes (0..1). */
export function iou(a: Box, b: Box): number {
  const inter = intersectionArea(a, b);
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

/** True when the point (px, py) lies inside the box (edges inclusive). */
export function boxContains(box: Box, px: number, py: number): boolean {
  return px >= box.x && px <= box.x + box.w && py >= box.y && py <= box.y + box.h;
}

/**
 * Groups words into lines: words whose vertical centres fall within half the
 * smaller height of the line's current centre join it. Output is sorted top to
 * bottom, words left to right; deterministic.
 */
export function groupWordsIntoLines(words: readonly Word[]): Line[] {
  const sorted = [...words].sort((a, b) => a.box.y + a.box.h / 2 - (b.box.y + b.box.h / 2) || a.box.x - b.box.x);
  const groups: Word[][] = [];
  for (const word of sorted) {
    const cy = word.box.y + word.box.h / 2;
    const group = groups.find(g => {
      const gy = g.reduce((s, w) => s + w.box.y + w.box.h / 2, 0) / g.length;
      const gh = Math.min(...g.map(w => w.box.h), word.box.h);
      return Math.abs(gy - cy) <= gh * 0.5;
    });
    if (group) group.push(word); else groups.push([word]);
  }
  return groups
    .map(g => {
      const ws = [...g].sort((a, b) => a.box.x - b.box.x);
      const box = unionBox(ws.map(w => w.box));
      const mid = box.x + box.w / 2;
      return { words: ws, box, text: ws.map(w => w.text).join(' '), baseline: baselineNear(ws, mid) };
    })
    .sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
}

function baselineNear(words: Word[], x: number): number {
  let best = words[0];
  let d = Infinity;
  for (const w of words) {
    const dist = Math.abs(w.box.x + w.box.w / 2 - x);
    if (dist < d) { d = dist; best = w; }
  }
  return best.baseline;
}

/** Page text from words: lines top to bottom, joined with newlines. */
export function wordsToText(words: readonly Word[]): string {
  return groupWordsIntoLines(words).map(l => l.text).join('\n');
}

/** Mean confidence of words (0 for none). */
export function meanConfidence(words: readonly Word[]): number {
  return words.length ? words.reduce((s, w) => s + w.confidence, 0) / words.length : 0;
}
