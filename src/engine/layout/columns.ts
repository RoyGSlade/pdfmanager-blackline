/**
 * Column splitter: page words (or a page image) in, column boxes out.
 * WP1 (column-aware OCR) calls `splitColumnsFromImage` before any words exist
 * and `splitColumns` on a first-pass read.
 */
import type { Box, PageImage, Word } from '../doc/model';
import { bottom, right, xOverlap } from './geometry';
import { buildBlocks, buildSegments, findRivers, lineGapOf, measure, usableWords } from './segment';

export interface ColumnOptions {
  /** Fewest text lines a block needs to count as column text. Default 4. */
  minLines?: number;
}

/**
 * Column boxes of a page from word boxes, left to right (top to bottom when
 * stacked). Page furniture (a full-width title, a lone header) is not a column.
 * Boxes are in page points, origin top-left.
 */
export function splitColumns(words: readonly Word[], pageWidth: number, pageHeight: number, options: ColumnOptions = {}): Box[] {
  const usable = usableWords(words);
  if (usable.length === 0) return [];
  const stats = measure(usable);
  const rivers = findRivers(usable, pageWidth, pageHeight, stats);
  const segments = buildSegments(usable, stats, rivers);
  stats.lineGap = lineGapOf(segments);
  const blocks = buildBlocks(segments, { lineGap: stats.lineGap });
  const minLines = options.minLines ?? 4;
  const textual = blocks.filter(b => b.segments.length >= minLines && b.box.w < pageWidth * 0.97);
  const columns: Box[] = [];
  for (const b of textual.sort((p, q) => p.box.x - q.box.x)) {
    const hit = columns.find(c => xOverlap(c, b.box) >= 0.6 * Math.min(c.w, b.box.w));
    if (hit) {
      const x0 = Math.min(hit.x, b.box.x);
      const y0 = Math.min(hit.y, b.box.y);
      const x1 = Math.max(right(hit), right(b.box));
      const y1 = Math.max(bottom(hit), bottom(b.box));
      hit.x = x0; hit.y = y0; hit.w = x1 - x0; hit.h = y1 - y0;
    } else columns.push({ ...b.box });
  }
  return columns.sort((a, b) => a.x - b.x || a.y - b.y).map(c => ({ x: round(c.x), y: round(c.y), w: round(c.w), h: round(c.h) }));
}

const round = (n: number) => Math.round(n * 100) / 100;

/**
 * Column boxes from the page bitmap alone (before OCR): whitespace gutters
 * found in the vertical ink profile, ignoring thin vertical rules that sit in
 * the gutters. Boxes are in page points; each spans the text area's height.
 */
export function splitColumnsFromImage(image: PageImage, options: { minGutterPt?: number; threshold?: number } = {}): Box[] {
  const { width: W, height: H, dpi } = image;
  const k = 72 / dpi;
  const data = image.getData();
  const thr = options.threshold ?? 150;
  const dark = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) {
    const o = i * 4;
    dark[i] = ((data[o] * 77 + data[o + 1] * 150 + data[o + 2] * 29) >> 8) < thr ? 1 : 0;
  }
  // erase long vertical strokes (column rules) so gutters look empty
  const minStroke = Math.round(H * 0.12);
  for (let x = 0; x < W; x++) {
    let y = 0;
    while (y < H) {
      if (!dark[y * W + x]) { y++; continue; }
      const s = y;
      while (y < H && dark[y * W + x]) y++;
      if (y - s >= minStroke) for (let yy = s; yy < y; yy++) dark[yy * W + x] = 0;
    }
  }
  // erase long horizontal strokes too (they would bridge columns)
  const minH = Math.round(W * 0.05);
  for (let y = 0; y < H; y++) {
    let x = 0;
    while (x < W) {
      if (!dark[y * W + x]) { x++; continue; }
      const s = x;
      while (x < W && dark[y * W + x]) x++;
      if (x - s >= minH) {
        // only thin strokes are rules; a thick bar is a heading or a picture and stays
        const mid = (s + x) >> 1;
        let thick = 1;
        for (let yy = y - 1; yy >= 0 && dark[yy * W + mid]; yy--) thick++;
        for (let yy = y + 1; yy < H && dark[yy * W + mid]; yy++) thick++;
        if (thick <= Math.max(3, Math.round(dpi / 25))) for (let xx = s; xx < x; xx++) dark[y * W + xx] = 0;
      }
    }
  }
  const col = new Int32Array(W);
  const rowInk = new Int32Array(H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (dark[y * W + x]) { col[x]++; rowInk[y]++; }
  // text area rows
  let y0 = 0; while (y0 < H && rowInk[y0] === 0) y0++;
  let y1 = H - 1; while (y1 > y0 && rowInk[y1] === 0) y1--;
  if (y1 <= y0) return [];
  const area = y1 - y0 + 1;
  const limit = Math.max(1, Math.round(area * 0.004));
  const minGutter = Math.max(2, Math.round((options.minGutterPt ?? 4) / k));
  const gutters: [number, number][] = [];
  let x = 0;
  while (x < W) {
    if (col[x] > limit) { x++; continue; }
    const s = x;
    while (x < W && col[x] <= limit) x++;
    gutters.push([s, x - 1]);
  }
  const cols: Box[] = [];
  let prev = 0;
  for (const [g0, g1] of gutters) {
    if (g1 - g0 + 1 < minGutter && g0 !== 0) continue;
    if (g0 > prev + minGutter * 3) cols.push({ x: prev * k, y: y0 * k, w: (g0 - prev) * k, h: area * k });
    prev = g1 + 1;
  }
  if (W - prev > minGutter * 3) cols.push({ x: prev * k, y: y0 * k, w: (W - prev) * k, h: area * k });
  return cols.map(c => ({ x: round(c.x), y: round(c.y), w: round(c.w), h: round(c.h) }));
}
