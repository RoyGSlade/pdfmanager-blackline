/**
 * Column finder: recursive XY-cut on the white space of the page.
 *
 * `ColumnSplitter` is the seam: WP2's layout analysis can replace
 * `xyCutSplitter` with its own splitter that returns the same thing (pixel
 * rectangles of text blocks in reading order) without touching the OCR code.
 */
import type { GrayImage, Rect } from './gray';
import { otsuThreshold } from './gray';
import { connectedComponents, eraseRules, type Component } from './ops';

export interface ColumnSplitter {
  /** Returns blocks in reading order, in pixels of `page` (full resolution). */
  split(page: GrayImage): Rect[];
}

export interface XyCutOptions {
  /** Narrowest gutter that separates columns, inches. Default 0.05. */
  minGutterIn?: number;
  /** Shortest blank band that separates stacked blocks, inches. Default 0.11. */
  minRowGapIn?: number;
  /** Ink pixel share at or below which a row/column counts as blank. Default 0.07: tolerates a headline crossing a gutter. */
  blankShare?: number;
  /** Smallest block worth reading, square inches of ink bounding box. Default 0.02. */
  minAreaSqIn?: number;
  /** Read display type (headlines, mastheads) as blocks of their own so they do not merge columns. Default false (experimental: fragments on mid-size headlines). */
  separateHeadlines?: boolean;
  /** Bands shorter than this (inches) are never split into columns, so headlines stay whole. Default 1.2. */
  minColumnHeightIn?: number;
  /** A column-wide dip counts as a gutter when its ink is at most this share of the median text density of the region. Default 0.6. */
  valleyRatio?: number;
  /** A strip narrower than this (inches) is never cut out as a column of its own. Default 0.8. */
  minColumnWidthIn?: number;
  /** Valley gutters are used only when at least this many are found in a region (so 4+ columns). Default 3. */
  minValleyGutters?: number;
}

/** Bilevel copy of the page (0 ink, 255 paper) with column rules and borders erased. */
function binarizeWithoutRules(page: GrayImage): GrayImage {
  const thr = Math.min(185, otsuThreshold(page) + 10);
  const bin = new Uint8Array(page.data.length);
  for (let i = 0; i < bin.length; i++) bin[i] = page.data[i] <= thr ? 0 : 255;
  const out = { ...page, data: bin };
  // Rules (column lines, borders) are not text; erase any run longer than 1.2 inch.
  eraseRules(out, Math.round(page.dpi * 1.2), 128, { gap: Math.max(2, Math.round(page.dpi / 60)), wobble: 1 });
  return out;
}

/**
 * Boxes of display type: clusters of components much taller than the body
 * glyphs (headlines, titles, mastheads). Pixel rectangles of `bin`.
 */
export function findLargeTextBoxes(bin: GrayImage, comps: Component[] = connectedComponents(bin, 128)): Rect[] {
  const maxH = bin.height / 6;
  const hs: number[] = [];
  for (const c of comps) if (c.h >= 5 && c.h <= maxH && c.w <= maxH * 2 && c.area >= 8) hs.push(c.h);
  if (hs.length < 30) return [];
  hs.sort((a, b) => a - b);
  const body = hs[Math.floor(hs.length / 2)];
  const big = comps.filter(c => c.h >= body * 2.1 && c.h <= body * 14 && c.w <= c.h * 8 && c.w >= c.h * 0.06 && c.area >= body * body * 0.4);
  if (big.length === 0) return [];
  // Merge into lines: same row, horizontal gap within 1.4 of the taller height.
  big.sort((a, b) => a.x - b.x);
  const lines: Rect[] = [];
  const used = new Array(big.length).fill(false);
  for (let i = 0; i < big.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    let box = { x: big[i].x, y: big[i].y, w: big[i].w, h: big[i].h };
    let grew = true;
    while (grew) {
      grew = false;
      for (let j = 0; j < big.length; j++) {
        if (used[j]) continue;
        const c = big[j];
        const gap = Math.max(c.x - (box.x + box.w), box.x - (c.x + c.w));
        const overlap = Math.min(c.y + c.h, box.y + box.h) - Math.max(c.y, box.y);
        if (gap <= Math.max(c.h, box.h) * 1.4 && overlap >= Math.min(c.h, box.h) * 0.4) {
          const x0 = Math.min(box.x, c.x), y0 = Math.min(box.y, c.y);
          box = { x: x0, y: y0, w: Math.max(box.x + box.w, c.x + c.w) - x0, h: Math.max(box.y + box.h, c.y + c.h) - y0 };
          used[j] = true;
          grew = true;
        }
      }
    }
    // A single large glyph is more likely a photo speck or drop cap than a headline; keep it only if wide enough.
    if (box.w >= box.h * 1.6) lines.push(box);
  }
  // Merge stacked lines of one headline.
  lines.sort((a, b) => a.y - b.y);
  const merged: Rect[] = [];
  for (const l of lines) {
    const prev = merged.find(m => {
      const ox = Math.min(m.x + m.w, l.x + l.w) - Math.max(m.x, l.x);
      const gap = l.y - (m.y + m.h);
      const hr = Math.max(m.h, l.h) / Math.min(m.h, l.h);
      return ox >= Math.min(m.w, l.w) * 0.35 && gap >= -l.h * 0.2 && gap <= Math.max(m.h, l.h) * 0.9 && hr < 3;
    });
    if (prev) {
      const x0 = Math.min(prev.x, l.x), y0 = Math.min(prev.y, l.y);
      const x1 = Math.max(prev.x + prev.w, l.x + l.w), y1 = Math.max(prev.y + prev.h, l.y + l.h);
      prev.x = x0; prev.y = y0; prev.w = x1 - x0; prev.h = y1 - y0;
    } else merged.push({ ...l });
  }
  return merged;
}

/** Ink mask at roughly 100 dpi: a cell is ink if it holds enough dark pixels (min-pool). */
function inkMask(bin: GrayImage): { mask: Uint8Array; w: number; h: number; f: number } {
  const page = bin;
  const f = Math.max(1, Math.round(page.dpi / 100));
  const w = Math.ceil(page.width / f);
  const h = Math.ceil(page.height / f);
  const mask = new Uint8Array(w * h);
  const need = Math.max(1, Math.round(f * f * 0.12));
  for (let cy = 0; cy < h; cy++) {
    for (let cx = 0; cx < w; cx++) {
      let n = 0;
      const y1 = Math.min(page.height, (cy + 1) * f);
      const x1 = Math.min(page.width, (cx + 1) * f);
      for (let y = cy * f; y < y1; y++) for (let x = cx * f; x < x1; x++) if (page.data[y * page.width + x] === 0) n++;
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
  const minGutterIn = options.minGutterIn ?? 0.05;
  const minRowGapIn = options.minRowGapIn ?? 0.11;
  const blankShare = options.blankShare ?? 0.07;
  const minColumnHeightIn = options.minColumnHeightIn ?? 1.2;
  const minAreaSqIn = options.minAreaSqIn ?? 0.02;
  const valleyRatio = options.valleyRatio ?? 0.6;
  const minValleyGutters = options.minValleyGutters ?? 3;
  const minColumnWidthIn = options.minColumnWidthIn ?? 0.8;
  return {
    split(page) {
      const bin = binarizeWithoutRules(page);
      const headlines = options.separateHeadlines !== true ? [] : findLargeTextBoxes(bin);
      const extra = Math.round(page.dpi * 0.02);
      for (const r of headlines) {
        const x0 = Math.max(0, r.x - extra), y0 = Math.max(0, r.y - extra);
        const x1 = Math.min(bin.width, r.x + r.w + extra), y1 = Math.min(bin.height, r.y + r.h + extra);
        for (let y = y0; y < y1; y++) bin.data.fill(255, y * bin.width + x0, y * bin.width + x1);
      }
      const { mask, w, h, f } = inkMask(bin);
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
        // Column gutters of a scanned page are rarely empty: rules, specks and headlines that
        // cross them leave some ink. Besides truly blank gutters, accept clear valleys far below
        // the typical text density of the region, but only when they reveal four or more real
        // columns (strips narrower than a column are read with their neighbour, not cut out).
        const strictColRuns = () => blankRuns(c.map(n => n <= blankShare * height), minGutter);
        const valleyColRuns = (): Array<[number, number]> => {
          const sorted = c.filter(n => n > 0).sort((a2, b2) => a2 - b2);
          if (sorted.length < 20) return [];
          const limit = Math.max(blankShare * height, valleyRatio * sorted[Math.floor(sorted.length / 2)]);
          const runs = blankRuns(c.map(n => n <= limit), minGutter);
          for (;;) {
            let from = 0;
            let drop = -1;
            for (let i = 0; i <= runs.length; i++) {
              const end = i < runs.length ? runs[i][0] : c.length;
              if (end > from && (end - from) * cellIn < minColumnWidthIn) { drop = i < runs.length ? i : i - 1; break; }
              if (i < runs.length) from = runs[i][1];
            }
            if (drop < 0 || runs.length === 0) break;
            runs.splice(drop, 1);
          }
          return runs.length >= minValleyGutters ? runs : [];
        };
        const tryAxis = (axis: 'x' | 'y'): boolean => {
          if (axis === 'x' && height * cellIn < minColumnHeightIn) return false;
          let runs: Array<[number, number]>;
          if (axis === 'y') runs = blankRuns(r.map(n => n <= blankShare * width), minRow);
          else {
            runs = valleyColRuns();
            if (runs.length === 0) runs = strictColRuns();
          }
          if (runs.length === 0) return false;
          let from = 0;
          const parts: Array<[number, number]> = [];
          for (const [s, e] of runs) { parts.push([from, s]); from = e; }
          parts.push([from, (axis === 'y' ? r.length : c.length)]);
          for (const [a, b] of parts) {
            if (b <= a) continue;
            if (axis === 'y') cut(x0, y0 + a, x1, y0 + b, depth + 1, 'y');
            else cut(x0 + a, y0, x0 + b, y1, depth + 1, 'x');
          }
          return true;
        };
        // Prefer the axis we did not just cut on; fall back to the other.
        let order: Array<'x' | 'y'> = lastAxis === 'y' ? ['x', 'y'] : ['y', 'x'];
        // A tall multi-column region (newspaper page) has text lines whose gaps line up across
        // columns, so a horizontal cut first would slice it into bands too short to split into
        // columns, and lines of neighbouring columns would be read as one line. When the
        // horizontal cut leaves mostly short bands, cut the columns first.
        if (order[0] === 'y' && height * cellIn >= minColumnHeightIn * 2 && width * cellIn >= 2.5) {
          const runs = blankRuns(r.map(n => n <= blankShare * width), minRow);
          let from = 0;
          let shortRows = 0;
          const bounds: Array<[number, number]> = [];
          for (const [s0, e0] of runs) { bounds.push([from, s0]); from = e0; }
          bounds.push([from, r.length]);
          for (const [a, b] of bounds) if ((b - a) * cellIn < minColumnHeightIn) shortRows += Math.max(0, b - a);
          if (runs.length > 0 && shortRows > 0.5 * height && valleyColRuns().length > 0) order = ['x', 'y'];
        }
        for (const axis of order) if (tryAxis(axis)) return;
        leaves.push([x0, y0, x1, y1]);
      };
      cut(0, 0, w, h, 0, null);

      const pad = Math.round(page.dpi * 0.015);
      const rects: Rect[] = [];
      for (const [a, b, c2, d] of leaves) {
        const rect = { x: a * f - pad, y: b * f - pad, w: (c2 - a) * f + pad * 2, h: (d - b) * f + pad * 2 };
        const area = ((c2 - a) * cellIn) * ((d - b) * cellIn);
        if (area < minAreaSqIn) continue;
        const x = Math.max(0, rect.x);
        const y = Math.max(0, rect.y);
        rects.push({ x, y, w: Math.min(page.width, rect.x + rect.w) - x, h: Math.min(page.height, rect.y + rect.h) - y });
      }
      for (const r of headlines) {
        const x = Math.max(0, r.x - pad), y = Math.max(0, r.y - pad);
        rects.push({ x, y, w: Math.min(page.width, r.x + r.w + pad) - x, h: Math.min(page.height, r.y + r.h + pad) - y });
      }
      return headlines.length ? orderBlocks(rects, page.dpi) : rects;
    },
  };
}

/**
 * Reading order for blocks: columns left to right, top to bottom inside a
 * column. A column is a group of blocks whose left edges lie within 0.35 inch;
 * a block that spans several columns belongs to the one it starts in.
 */
export function orderBlocks(rects: Rect[], dpi: number): Rect[] {
  const tol = dpi * 0.35;
  const sortedX = [...rects].sort((a, b) => a.x - b.x);
  const starts: number[] = [];
  for (const r of sortedX) if (!starts.some(s => Math.abs(s - r.x) <= tol)) starts.push(r.x);
  starts.sort((a, b) => a - b);
  const col = (r: Rect) => {
    let best = 0;
    let d = Infinity;
    starts.forEach((s, i) => { const dist = Math.abs(s - r.x); if (dist < d) { d = dist; best = i; } });
    return best;
  };
  return rects
    .map(r => ({ r, c: col(r) }))
    .sort((a, b) => a.c - b.c || a.r.y - b.r.y || a.r.x - b.r.x)
    .map(e => e.r);
}

/**
 * Adapter for WP2's bitmap column finder (`splitColumnsFromImage`): same
 * `ColumnSplitter` interface, so it can replace `xyCutSplitter` unchanged.
 * Its boxes are full-height columns in points; they are converted to pixels.
 */
export function layoutColumnSplitter(find: (image: import('../doc/model').PageImage) => import('../doc/model').Box[]): ColumnSplitter {
  return {
    split(page) {
      const image = { width: page.width, height: page.height, dpi: page.dpi, getData: () => { const d = new Uint8ClampedArray(page.width * page.height * 4); for (let i = 0; i < page.data.length; i++) { const v = page.data[i]; d[i * 4] = v; d[i * 4 + 1] = v; d[i * 4 + 2] = v; d[i * 4 + 3] = 255; } return d; } };
      const k = page.dpi / 72;
      const boxes = find(image);
      if (boxes.length === 0) return [{ x: 0, y: 0, w: page.width, h: page.height }];
      return boxes.map(b => ({ x: Math.max(0, b.x * k), y: Math.max(0, b.y * k), w: b.w * k, h: b.h * k }));
    },
  };
}
