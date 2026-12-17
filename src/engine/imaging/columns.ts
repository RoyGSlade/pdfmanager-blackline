/**
 * Column finder: recursive XY-cut on the white space of the page.
 *
 * `ColumnSplitter` is the seam: WP2's layout analysis can replace
 * `xyCutSplitter` with its own splitter that returns the same thing (pixel
 * rectangles of text blocks in reading order) without touching the OCR code.
 */
import type { GrayImage, Rect } from './gray';
import { otsuThreshold } from './gray';
import { eraseRules } from './ops';

export interface ColumnSplitter {
  /** Returns blocks in reading order, in pixels of `page` (full resolution). */
  split(page: GrayImage): Rect[];
}

export interface XyCutOptions {
  /** Narrowest gutter that separates columns, inches. Default 0.075. */
  minGutterIn?: number;
  /** Shortest blank band that separates stacked blocks, inches. Default 0.11. */
  minRowGapIn?: number;
  /** Ink pixel share at or below which a row/column counts as blank. Default 0.004. */
  blankShare?: number;
  /** Smallest block worth reading, square inches of ink bounding box. Default 0.02. */
  minAreaSqIn?: number;
}

/** Ink mask at roughly 100 dpi: a cell is ink if it holds enough dark pixels (min-pool), after rules were erased. */
function inkMask(page: GrayImage): { mask: Uint8Array; w: number; h: number; f: number } {
  const f = Math.max(1, Math.round(page.dpi / 100));
  const thr = Math.min(185, otsuThreshold(page) + 10);
  const bin = new Uint8Array(page.data.length);
  for (let i = 0; i < bin.length; i++) bin[i] = page.data[i] <= thr ? 0 : 255;
  // Rules (column lines, borders) are not text; erase any run longer than 1.2 inch before pooling.
  eraseRules({ ...page, data: bin }, Math.round(page.dpi * 1.2), 128);
  const w = Math.ceil(page.width / f);
  const h = Math.ceil(page.height / f);
  const mask = new Uint8Array(w * h);
  const need = Math.max(1, Math.round(f * f * 0.12));
  for (let cy = 0; cy < h; cy++) {
    for (let cx = 0; cx < w; cx++) {
      let n = 0;
      const y1 = Math.min(page.height, (cy + 1) * f);
      const x1 = Math.min(page.width, (cx + 1) * f);
      for (let y = cy * f; y < y1; y++) for (let x = cx * f; x < x1; x++) if (bin[y * page.width + x] === 0) n++;
      if (n >= need) mask[cy * w + cx] = 1;
    }
  }
  return { mask, w, h, f };
}

/** Runs of indices where `blank[i]` is true, as [start, endExclusive], at least `minLen` long. */
function blankRuns(blank: boolean[], minLen: number): Array<[number, number]> {
  const runs: Array<[number, number]> = [];
  let s = -1;
  for (let i = 0; i <= blank.length; i++) {
    if (i < blank.length && blank[i]) { if (s < 0) s = i; } else if (s >= 0) { if (i - s >= minLen) runs.push([s, i]); s = -1; }
  }
  return runs;
}

export function xyCutSplitter(options: XyCutOptions = {}): ColumnSplitter {
  const minGutterIn = options.minGutterIn ?? 0.075;
  const minRowGapIn = options.minRowGapIn ?? 0.11;
  const blankShare = options.blankShare ?? 0.004;
  const minAreaSqIn = options.minAreaSqIn ?? 0.02;
  return {
    split(page) {
      const { mask, w, h, f } = inkMask(page);
      const cellIn = f / page.dpi;
      const minGutter = Math.max(2, Math.round(minGutterIn / cellIn));
      const minRow = Math.max(2, Math.round(minRowGapIn / cellIn));
      const leaves: Array<[number, number, number, number]> = [];

      const cut = (x0: number, y0: number, x1: number, y1: number, depth: number, lastAxis: 'x' | 'y' | null) => {
        // Trim blank margins.
        const rows = (ya: number, yb: number, xa: number, xb: number) => {
          const out: number[] = [];
          for (let y = ya; y < yb; y++) { let n = 0; for (let x = xa; x < xb; x++) n += mask[y * w + x]; out.push(n); }
          return out;
        };
        const cols = (ya: number, yb: number, xa: number, xb: number) => {
          const out = new Array<number>(xb - xa).fill(0);
          for (let y = ya; y < yb; y++) for (let x = xa; x < xb; x++) out[x - xa] += mask[y * w + x];
          return out;
        };
        let r = rows(y0, y1, x0, x1);
        while (y0 < y1 && r[0] === 0) { r.shift(); y0++; }
        while (y1 > y0 && r[r.length - 1] === 0) { r.pop(); y1--; }
        let c = cols(y0, y1, x0, x1);
        while (x0 < x1 && c[0] === 0) { c.shift(); x0++; }
        while (x1 > x0 && c[c.length - 1] === 0) { c.pop(); x1--; }
        if (x1 <= x0 || y1 <= y0) return;
        if (depth > 12) { leaves.push([x0, y0, x1, y1]); return; }
        r = rows(y0, y1, x0, x1);
        c = cols(y0, y1, x0, x1);
        const width = x1 - x0;
        const height = y1 - y0;
        const tryAxis = (axis: 'x' | 'y'): boolean => {
          const blank = axis === 'y'
            ? r.map(n => n <= blankShare * width)
            : c.map(n => n <= blankShare * height);
          const runs = blankRuns(blank, axis === 'y' ? minRow : minGutter);
          if (runs.length === 0) return false;
          let from = 0;
          const parts: Array<[number, number]> = [];
          for (const [s, e] of runs) { parts.push([from, s]); from = e; }
          parts.push([from, blank.length]);
          for (const [a, b] of parts) {
            if (b <= a) continue;
            if (axis === 'y') cut(x0, y0 + a, x1, y0 + b, depth + 1, 'y');
            else cut(x0 + a, y0, x0 + b, y1, depth + 1, 'x');
          }
          return true;
        };
        // Prefer the axis we did not just cut on; fall back to the other.
        const order: Array<'x' | 'y'> = lastAxis === 'y' ? ['x', 'y'] : ['y', 'x'];
        for (const axis of order) if (tryAxis(axis)) return;
        leaves.push([x0, y0, x1, y1]);
      };
      cut(0, 0, w, h, 0, null);

      const pad = Math.round(page.dpi * 0.03);
      const rects: Rect[] = [];
      for (const [a, b, c2, d] of leaves) {
        const rect = { x: a * f - pad, y: b * f - pad, w: (c2 - a) * f + pad * 2, h: (d - b) * f + pad * 2 };
        const area = ((c2 - a) * cellIn) * ((d - b) * cellIn);
        if (area < minAreaSqIn) continue;
        const x = Math.max(0, rect.x);
        const y = Math.max(0, rect.y);
        rects.push({ x, y, w: Math.min(page.width, rect.x + rect.w) - x, h: Math.min(page.height, rect.y + rect.h) - y });
      }
      return rects;
    },
  };
}
