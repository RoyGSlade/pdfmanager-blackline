/**
 * Newspaper page segmentation from the page IMAGE alone (no OCR, no text layer).
 *
 * 1. ink mask (local threshold, so a grey or stained scan still gives crisp ink);
 * 2. long thin ink runs are rules (column rules, cut-offs between articles, box frames): they are taken
 *    out of the ink and kept as cut lines;
 * 3. recursive XY-cut on the remaining ink: white gutters and rules cut the page into cells;
 * 4. each cell is read as a stack of text lines; line height, ink weight, width and centring tell
 *    headline lines from body lines, and cells that are not made of running text become ads;
 * 5. neighbouring pieces are merged into the blocks a reader sees (one headline, one body per article,
 *    one ad per boxed or graphic area).
 *
 * Pure TypeScript, deterministic. Input is a grey page bitmap; output boxes are in page points (origin top-left).
 */
import type { Box } from '../doc/model';
import type { GrayImage } from '../imaging/gray';
import { findFrames } from './rules';

export type NewsLabel = 'masthead' | 'headline' | 'body' | 'ad' | 'header' | 'table' | 'figure' | 'pageNumber';

export interface NewsBlock {
  label: NewsLabel;
  /** Page points. */
  box: Box;
  /** Text lines found inside (0 for ads and pictures). */
  lines: number;
}

export interface NewsSegmentation {
  blocks: NewsBlock[];
  /** Cells of the XY-cut (debug and tests), page points. */
  cells: Box[];
  /** Rules found (debug and tests), page points. */
  rules: Array<{ orientation: 'h' | 'v'; box: Box }>;
  /** Typical height of a body text line, points. */
  bodyLineHeight: number;
}

export interface NewsSegmentOptions {
  /** Debug hook: called with named stages. */
  trace?: (stage: string, data: unknown) => void;
}

interface Px { x0: number; y0: number; x1: number; y1: number } // inclusive-exclusive pixel rectangle

// ---------------------------------------------------------------- ink

/** Ink mask: a pixel is ink when it is dark in absolute terms or clearly darker than its neighbourhood. */
export function inkMask(g: GrayImage): Uint8Array {
  const { width: W, height: H, data } = g;
  const win = Math.max(9, Math.round(W * 0.015)) | 1; // about 1.5% of the page width
  const half = win >> 1;
  // integral image of the grey levels
  const ii = new Float64Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) {
    let row = 0;
    for (let x = 0; x < W; x++) {
      row += data[y * W + x];
      ii[(y + 1) * (W + 1) + x + 1] = ii[y * (W + 1) + x + 1] + row;
    }
  }
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    const ya = Math.max(0, y - half), yb = Math.min(H, y + half + 1);
    for (let x = 0; x < W; x++) {
      const v = data[y * W + x];
      if (v >= 150) continue;
      if (v < 130) { out[y * W + x] = 1; continue; }
      const xa = Math.max(0, x - half), xb = Math.min(W, x + half + 1);
      const sum = ii[yb * (W + 1) + xb] - ii[ya * (W + 1) + xb] - ii[yb * (W + 1) + xa] + ii[ya * (W + 1) + xa];
      const mean = sum / ((xb - xa) * (yb - ya));
      if (v < mean * 0.7) out[y * W + x] = 1;
    }
  }
  return out;
}

// ---------------------------------------------------------------- rules

/** Pixels grey enough to be part of a printed hairline (before any widening). */
export function lineMask(g: GrayImage): Uint8Array {
  const out = new Uint8Array(g.width * g.height);
  for (let i = 0; i < out.length; i++) out[i] = g.data[i] < 190 ? 1 : 0;
  return out;
}

interface RulePx { horizontal: boolean; x0: number; y0: number; x1: number; y1: number }

/** Long thin ink runs. `minLen` and `maxThick` in pixels. */
export function findRules(mask: Uint8Array, W: number, H: number, minLen: number, maxThick: number): RulePx[] {
  const out: RulePx[] = [];
  const scan = (horizontal: boolean) => {
    const major = horizontal ? W : H, minor = horizontal ? H : W;
    // a hairline wobbles by a pixel: look one pixel to each side across the line
    const at = horizontal
      ? (a: number, b: number) => mask[b * W + a] || (b > 0 && mask[(b - 1) * W + a]) || (b < H - 1 && mask[(b + 1) * W + a])
      : (a: number, b: number) => mask[a * W + b] || (b > 0 && mask[a * W + b - 1]) || (b < W - 1 && mask[a * W + b + 1]);
    interface Run { a0: number; a1: number; b0: number; b1: number }
    let open: Run[] = [];
    const done: Run[] = [];
    for (let b = 0; b < minor; b++) {
      const runs: Array<{ a0: number; a1: number }> = [];
      let a = 0;
      while (a < major) {
        if (!at(a, b)) { a++; continue; }
        const start = a;
        let end = a, ink = 1, gap = 0;
        a++;
        while (a < major) {
          if (at(a, b)) { end = a; ink++; gap = 0; } else if (++gap > 1) break;
          a++;
        }
        // a rule is solid: a line of words has holes
        if (end - start + 1 >= minLen && ink >= 0.93 * (end - start + 1)) runs.push({ a0: start, a1: end });
        a = end + 1;
      }
      const next: Run[] = [];
      for (const r of runs) {
        const m = open.find(o => o.b1 === b - 1 && Math.min(o.a1, r.a1) - Math.max(o.a0, r.a0) >= 0.8 * Math.min(o.a1 - o.a0, r.a1 - r.a0));
        if (m) { m.a0 = Math.min(m.a0, r.a0); m.a1 = Math.max(m.a1, r.a1); m.b1 = b; next.push(m); } else next.push({ a0: r.a0, a1: r.a1, b0: b, b1: b });
      }
      for (const o of open) if (!next.includes(o)) done.push(o);
      open = next;
    }
    done.push(...open);
    for (const r of done) {
      const thick = r.b1 - r.b0 + 1, len = r.a1 - r.a0 + 1;
      if (thick > maxThick || len < thick * 8) continue;
      out.push(horizontal ? { horizontal, x0: r.a0, x1: r.a1 + 1, y0: r.b0, y1: r.b1 + 1 } : { horizontal, x0: r.b0, x1: r.b1 + 1, y0: r.a0, y1: r.a1 + 1 });
    }
  };
  scan(true);
  scan(false);
  return out;
}

// ---------------------------------------------------------------- components

interface Comp { x0: number; y0: number; x1: number; y1: number; area: number }

/** 8-connected components of the mask; the mask is cleared for components smaller than `minArea`. */
export function components(mask: Uint8Array, W: number, H: number, minArea: number): Comp[] {
  const seen = new Uint8Array(W * H);
  const comps: Comp[] = [];
  const stack: number[] = [];
  for (let s = 0; s < mask.length; s++) {
    if (!mask[s] || seen[s]) continue;
    seen[s] = 1; stack.length = 0; stack.push(s);
    let x0 = W, y0 = H, x1 = 0, y1 = 0, area = 0;
    const members: number[] = [];
    while (stack.length) {
      const c = stack.pop() as number;
      members.push(c);
      const x = c % W, y = (c / W) | 0;
      area++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const ni = ny * W + nx;
        if (mask[ni] && !seen[ni]) { seen[ni] = 1; stack.push(ni); }
      }
    }
    if (area < minArea) { for (const m of members) mask[m] = 0; continue; }
    comps.push({ x0, y0, x1: x1 + 1, y1: y1 + 1, area });
  }
  return comps;
}

// ---------------------------------------------------------------- walls

const median = (a: number[]): number => { if (!a.length) return 0; const s = [...a].sort((p, q) => p - q); return s[s.length >> 1]; };

/**
 * Wall pixels: vertical white corridors (column gutters) and the rules between articles. A pixel is in a corridor when the
 * column through it is nearly free of ink over a window of `win` rows centred on it and the same holds for the
 * neighbour columns up to `minWidth` wide. Hairlines and speckle inside a gutter are tolerated (at most `maxInk` ink pixels).
 */
export function gutterWalls(mask: Uint8Array, W: number, H: number, win: number, maxInk: number, minWidth: number): Uint8Array {
  const pref = new Int32Array((H + 1) * W);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) pref[(y + 1) * W + x] = pref[y * W + x] + mask[y * W + x];
  const clear = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    const y0 = Math.max(0, Math.min(H - win, y - (win >> 1))), y1 = Math.min(H, y0 + win);
    for (let x = 0; x < W; x++) if (pref[y1 * W + x] - pref[y0 * W + x] <= maxInk) clear[y * W + x] = 1;
  }
  const walls = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    let x = 0;
    while (x < W) {
      if (!clear[y * W + x]) { x++; continue; }
      let e = x;
      while (e < W && clear[y * W + e]) e++;
      if (e - x >= minWidth) for (let q = x; q < e; q++) walls[y * W + q] = 1;
      x = e;
    }
  }
  return walls;
}

/** Closes small gaps in the ink (words into lines, lines into columns) without crossing a wall. */
export function smear(mask: Uint8Array, walls: Uint8Array, W: number, H: number, gapX: number, gapY: number): Uint8Array {
  const out = Uint8Array.from(mask);
  for (let y = 0; y < H; y++) {
    let last = -1;
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (walls[i]) { last = -1; continue; }
      if (mask[i]) { if (last >= 0 && x - last - 1 <= gapX && x - last > 1) for (let q = last + 1; q < x; q++) out[y * W + q] = 1; last = x; }
    }
  }
  for (let x = 0; x < W; x++) {
    let last = -1;
    for (let y = 0; y < H; y++) {
      const i = y * W + x;
      if (walls[i]) { last = -1; continue; }
      if (mask[i]) { if (last >= 0 && y - last - 1 <= gapY && y - last > 1) for (let q = last + 1; q < y; q++) out[q * W + x] = 1; last = y; }
    }
  }
  return out;
}

interface Blob { x0: number; y0: number; x1: number; y1: number; ink: number; id: number }

/** 4-connected blobs of a smeared mask; boxes are tightened to the real ink (`ink` mask). */
export function blobs(smeared: Uint8Array, ink: Uint8Array, W: number, H: number, label?: Int32Array): Blob[] {
  const seen = new Uint8Array(W * H);
  const out: Blob[] = [];
  const stack: number[] = [];
  for (let s = 0; s < smeared.length; s++) {
    if (!smeared[s] || seen[s]) continue;
    seen[s] = 1; stack.length = 0; stack.push(s);
    let x0 = W, y0 = H, x1 = 0, y1 = 0, n = 0;
    const id = out.length + 1;
    while (stack.length) {
      const c = stack.pop() as number;
      const x = c % W, y = (c / W) | 0;
      if (label) label[c] = id;
      if (ink[c]) { n++; if (x < x0) x0 = x; if (x >= x1) x1 = x + 1; if (y < y0) y0 = y; if (y >= y1) y1 = y + 1; }
      if (x > 0 && smeared[c - 1] && !seen[c - 1]) { seen[c - 1] = 1; stack.push(c - 1); }
      if (x < W - 1 && smeared[c + 1] && !seen[c + 1]) { seen[c + 1] = 1; stack.push(c + 1); }
      if (y > 0 && smeared[c - W] && !seen[c - W]) { seen[c - W] = 1; stack.push(c - W); }
      if (y < H - 1 && smeared[c + W] && !seen[c + W]) { seen[c + W] = 1; stack.push(c + W); }
    }
    if (n > 0) out.push({ x0, y0, x1, y1, ink: n, id }); else if (label) { /* ink-free smear: forget */ }
  }
  return out;
}

const toBox = (r: { x0: number; y0: number; x1: number; y1: number }, k: number): Box => ({ x: r.x0 * k, y: r.y0 * k, w: (r.x1 - r.x0) * k, h: (r.y1 - r.y0) * k });

// ---------------------------------------------------------------- lines and labels

interface Line { y0: number; y1: number; x0: number; x1: number; ink: number; type?: number }

/** Text lines (bands of ink rows) inside a rectangle, top to bottom. A band needs a few ink pixels per row to count. */
export function linesIn(mask: Uint8Array, W: number, r: { x0: number; y0: number; x1: number; y1: number }, label?: Int32Array, id = 0): Line[] {
  const own = (i: number) => mask[i] === 1 && (!label || label[i] === id);
  const h = r.y1 - r.y0;
  const rowInk = new Int32Array(h);
  for (let y = r.y0; y < r.y1; y++) { let n = 0; for (let x = r.x0; x < r.x1; x++) n += own(y * W + x) ? 1 : 0; rowInk[y - r.y0] = n; }
  const lines: Line[] = [];
  let s = -1;
  for (let i = 0; i <= h; i++) {
    const on = i < h && rowInk[i] >= 2;
    if (on && s < 0) s = i;
    if (!on && s >= 0) {
      let x0 = r.x1, x1 = r.x0, ink = 0;
      for (let y = r.y0 + s; y < r.y0 + i; y++) for (let x = r.x0; x < r.x1; x++) if (own(y * W + x)) { ink++; if (x < x0) x0 = x; if (x >= x1) x1 = x + 1; }
      if (ink >= 4) lines.push({ y0: r.y0 + s, y1: r.y0 + i, x0, x1, ink });
      s = -1;
    }
  }
  return lines;
}

interface Piece { x0: number; y0: number; x1: number; y1: number; kind: 'head' | 'body' | 'display' | 'table'; lines: number; h: number }
type R = { x0: number; y0: number; x1: number; y1: number };

const ovX = (a: R, b: R) => Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
const ovY = (a: R, b: R) => Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
const union = (a: R, b: R): R => ({ x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) });
const wOf = (a: R) => a.x1 - a.x0;
const hOf = (a: R) => a.y1 - a.y0;
const inside = (a: R, b: R, slack = 0) => a.x0 >= b.x0 - slack && a.x1 <= b.x1 + slack && a.y0 >= b.y0 - slack && a.y1 <= b.y1 + slack;

export function segmentNewspaperPage(gray: GrayImage, options: NewsSegmentOptions = {}): NewsSegmentation {
  const { width: W, height: H, dpi } = gray;
  const k = 72 / dpi;
  const mask = inkMask(gray);
  const comps = components(mask, W, H, 4);
  // text scale: the height of a typical letter (middle fifth of the letter heights), in pixels. Every length below is a multiple of it.
  const heights = comps.filter(c => c.y1 - c.y0 >= 3 && c.x1 - c.x0 >= 2 && c.area >= 6).map(c => c.y1 - c.y0).sort((p, q) => p - q);
  const mid = heights.slice(Math.floor(heights.length * 0.4), Math.max(Math.floor(heights.length * 0.4) + 1, Math.ceil(heights.length * 0.6)));
  const letterH = mid.length ? mid.reduce((a, v) => a + v, 0) / mid.length : 6;
  const sc = letterH;
  const rules = findRules(lineMask(gray), W, H, Math.round(sc * 7), Math.max(4, Math.round(sc * 1)));
  // vertical hairlines are not ink: take them out so gutters read clear
  for (const r of rules) if (!r.horizontal && r.y1 - r.y0 >= sc * 7) for (let y = r.y0; y < r.y1; y++) for (let x = Math.max(0, r.x0 - 1); x < Math.min(W, r.x1 + 1); x++) mask[y * W + x] = 0;
  // broken pieces of vertical hairlines (thin and tall) are not ink either
  for (const c of comps) if (c.x1 - c.x0 <= sc * 0.75 && c.y1 - c.y0 >= sc * 2.5) for (let y = c.y0; y < c.y1; y++) for (let x = c.x0; x < c.x1; x++) mask[y * W + x] = 0;
  const walls = gutterWalls(mask, W, H, Math.round(sc * 25), Math.round(sc * 1.5), Math.max(2, Math.round(sc * 0.75)));
  options.trace?.('walls', { data: walls, W, H });
  const hRules: R[] = rules.filter(r => r.horizontal && r.x1 - r.x0 >= sc * 21);
  for (const r of hRules) for (let y = r.y0; y < r.y1; y++) for (let x = r.x0; x < r.x1; x++) { walls[y * W + x] = 1; mask[y * W + x] = 0; }
  const sm = smear(mask, walls, W, H, Math.max(2, Math.round(sc * 2.0)), Math.max(2, Math.round(sc * 1.0)));
  const label = new Int32Array(W * H);
  const bl = blobs(sm, mask, W, H, label).filter(b => b.ink >= sc * sc / 2);
  const withLines = bl.map(b => ({ b, lines: linesIn(mask, W, b, label, b.id) }));
  // letter size per line: the tall end of the heights of the letters on it
  const lcomps = comps.filter(c => c.area >= 6);
  const typeSize = (l: Line, bx0: number, bx1: number): number => {
    const hs = lcomps.filter(c => (c.y0 + c.y1) / 2 >= l.y0 && (c.y0 + c.y1) / 2 < l.y1 && (c.x0 + c.x1) / 2 >= bx0 && (c.x0 + c.x1) / 2 < bx1).map(c => c.y1 - c.y0).sort((p, q) => p - q);
    return hs.length ? hs[Math.min(hs.length - 1, Math.floor(hs.length * 0.75))] : 0;
  };
  for (const t of withLines) for (const l of t.lines) l.type = typeSize(l, t.b.x0, t.b.x1);
  // body line height and weight from the tall narrow blobs (running text)
  const tall = withLines.filter(t => t.lines.length >= 8 && t.b.x1 - t.b.x0 <= W * 0.2);
  const bodyLine = median(tall.flatMap(t => t.lines.map(l => l.y1 - l.y0))) || letterH * 1.6;
  const dens = (l: Line) => l.ink / Math.max(1, (l.x1 - l.x0) * (l.y1 - l.y0));
  const bodyType = median(tall.flatMap(t => t.lines.map(l => l.type ?? 0)).filter(v => v > 0)) || letterH;
  const bodyDens = median(tall.flatMap(t => t.lines.map(dens))) || 0.3;
  const colWidth = median(tall.map(t => t.b.x1 - t.b.x0)) || W * 0.12;
  options.trace?.('params', { letterH, bodyLine, bodyType, bodyDens, colWidth });
  options.trace?.('lines', withLines.flatMap((t, bi) => t.lines.map(l => ({ ...l, bw: t.b.x1 - t.b.x0, bx0: t.b.x0, bx1: t.b.x1, n: t.lines.length, bi }))));
  const isCentred = (l: Line, bx0: number, bx1: number) => {
    const bw = Math.max(1, bx1 - bx0), lm = (l.x0 - bx0) / bw, rm = (bx1 - l.x1) / bw;
    return Math.min(lm, rm) >= 0.08 && Math.abs(lm - rm) <= 0.2 && l.y1 - l.y0 >= sc * 0.75;
  };
  /** A headline line: big type, short and centred in its column, or noticeably heavier than running text. */
  const isHead = (l: Line, bx0: number, bx1: number) => {
    const h = l.y1 - l.y0, bw = Math.max(1, bx1 - bx0);
    const lm = (l.x0 - bx0) / bw, rm = (bx1 - l.x1) / bw;
    if ((l.type ?? 0) >= bodyType * 1.45) return true;
    return isCentred(l, bx0, bx1);
  };

  // ---- pieces: runs of head or body lines inside a text blob, or a whole non-text blob
  let pieces: Piece[] = [];
  for (const { b, lines } of withLines) {
    if (!lines.length) continue;
    const mh = median(lines.map(l => l.y1 - l.y0));
    const textLike = lines.length >= 3 && b.x1 - b.x0 <= colWidth * 1.5 && mh <= bodyLine * 1.5 && mh >= bodyLine * 0.6;
    if (!textLike) { pieces.push({ x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1, kind: 'display', lines: lines.length, h: Math.max(...lines.map(l => l.y1 - l.y0)) }); continue; }
    // a table: a run of lines that stop short of the column edge (running text is justified, so a few ragged lines in a row are not prose)
    const bw = b.x1 - b.x0;
    const ragged = lines.map(l => l.y1 - l.y0 >= sc * 0.75 && l.x1 - l.x0 < 0.88 * bw);
    const inTable = new Array<boolean>(lines.length).fill(false);
    for (let i = 0; i < lines.length;) {
      if (!ragged[i]) { i++; continue; }
      let j = i, n = 0;
      while (j < lines.length && (ragged[j] || lines[j].y1 - lines[j].y0 < 3)) { if (ragged[j]) n++; j++; }
      if (n >= 7) for (let q = i; q < j; q++) inTable[q] = true;
      i = j;
    }
    let run: Line[] = [];
    let runKind: Piece['kind'] = 'body';
    const flush = () => {
      if (!run.length) return;
      pieces.push({ x0: Math.min(...run.map(l => l.x0)), x1: Math.max(...run.map(l => l.x1)), y0: run[0].y0, y1: run[run.length - 1].y1, kind: runKind, lines: run.length, h: Math.max(...run.map(l => l.y1 - l.y0)) });
      run = [];
    };
    let leading = true;
    lines.forEach((l, li) => {
      if (l.y1 - l.y0 < sc * 0.75 && run.length) { run.push(l); return; }
      let kind: Piece['kind'];
      if (inTable[li]) kind = 'table';
      else {
        // a headline opens an article: lines after the first body line only count as headline when the type is big or the line is centred
        const hd = leading ? isHead(l, b.x0, b.x1) : isCentred(l, b.x0, b.x1) || (l.type ?? 0) >= bodyType * 1.6;
        kind = hd ? 'head' : 'body';
        if (!hd) leading = false;
      }
      if (run.length && (kind !== runKind || (kind === 'table' && isCentred(l, b.x0, b.x1) && run.length > 3))) flush();
      runKind = kind; run.push(l);
    });
    flush();
  }

  const contentTop = Math.min(...[H, ...tall.filter(t => t.lines.length >= 12).map(t => t.b.y0)]);
  const margin = Math.round(W * 0.03);
  pieces = pieces.filter(p => !(p.x0 >= W - margin || p.x1 <= margin * 0.4));
  pieces = pieces.filter(p => !(p.kind === 'display' && (hOf(p) <= sc * 0.5 || wOf(p) >= 30 * hOf(p))));
  const wallBetween = (a: R, b: R): boolean => {
    // is the white between two pieces on one row a gutter? sample the middle of the gap along the shared rows
    if (a.y1 < contentTop || b.y1 < contentTop) return false;
    const gx = ((a.x1 <= b.x0 ? a.x1 : b.x1) + (a.x1 <= b.x0 ? b.x0 : a.x0)) >> 1;
    const ya = Math.max(a.y0, b.y0), yb = Math.min(a.y1, b.y1);
    let n = 0;
    for (let y = ya; y < yb; y++) if (walls[y * W + Math.min(W - 1, Math.max(0, gx))]) n++;
    return yb > ya && n >= 0.4 * (yb - ya);
  };
  /** Joins pieces of one row (same band, small gap, no gutter between). */
  const rowMerge = (list: Piece[], gapFactor: number): Piece[] => {
    const items = [...list].sort((p, q) => p.x0 - q.x0);
    let changed = true;
    while (changed) {
      changed = false;
      outer: for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
        const a = items[i], b = items[j];
        const oy = ovY(a, b);
        if (oy < 0.6 * Math.min(hOf(a), hOf(b))) continue;
        if (Math.max(hOf(a), hOf(b)) > 3 * Math.min(hOf(a), hOf(b)) || Math.abs((a.y0 + a.y1) - (b.y0 + b.y1)) > 0.7 * Math.max(hOf(a), hOf(b))) continue;
        const gap = Math.max(a.x0, b.x0) - Math.min(a.x1, b.x1);
        if (gap > gapFactor * Math.max(a.h, b.h) || gap < -2) continue;
        if (gap > 2 && wallBetween(a, b)) continue;
        items[i] = { ...union(a, b), kind: a.kind, lines: Math.max(a.lines, b.lines), h: Math.max(a.h, b.h) };
        items.splice(j, 1);
        changed = true;
        break outer;
      }
    }
    return items;
  };

  const blocks: Array<{ label: NewsLabel; r: R; lines: number }> = [];
  const take = (pred: (p: Piece) => boolean): Piece[] => { const out = pieces.filter(pred); pieces = pieces.filter(p => !pred(p)); return out; };

  // ---- columns: x-extent of confident text columns
  const lattice: R[] = [];
  for (const t of tall.filter(t => t.lines.length >= 15 && t.b.y1 - t.b.y0 >= bodyLine * 25).map(t => ({ x0: t.b.x0, x1: t.b.x1, y0: t.b.y0, y1: t.b.y1 })).sort((p, q) => p.x0 - q.x0)) {
    const c = lattice.find(l => ovX(l, t) >= 0.6 * Math.min(wOf(l), wOf(t)));
    if (c) { c.x0 = Math.min(c.x0, t.x0); c.x1 = Math.max(c.x1, t.x1); c.y0 = Math.min(c.y0, t.y0); c.y1 = Math.max(c.y1, t.y1); } else lattice.push({ ...t });
  }
  const inLattice = (p: R) => lattice.some(c => ovX(p, c) >= 0.85 * wOf(p) && wOf(p) <= wOf(c) * 1.25);

  // ---- masthead: the biggest type in the top fifth
  const edge = Math.round(W * 0.01);
  const top = pieces.filter(p => p.y1 < H * 0.2 && p.kind === 'display' && p.x0 > edge && p.x1 < W - edge);
  const hmax = top.length ? Math.max(...top.map(p => p.h)) : 0;
  if (hmax >= bodyLine * 4) {
    const big = rowMerge(top.filter(p => p.h >= hmax * 0.6), 4);
    const m = big.sort((p, q) => wOf(q) - wOf(p))[0];
    if (m && wOf(m) >= W * 0.25) {
      blocks.push({ label: 'masthead', r: m, lines: m.lines });
      pieces = pieces.filter(p => !(inside(p, m, 3)));
    }
  }
  const mast = blocks.find(b => b.label === 'masthead');

  // ---- frames: boxes drawn with rules are ads
  const frameRules = rules.filter(r => r.x1 - r.x0 >= sc * 7 || r.y1 - r.y0 >= sc * 7);
  const frames = findFrames(frameRules.map(r => ({ orientation: r.horizontal ? 'h' as const : 'v' as const, box: toBox(r, k) })), W * k, H * k)
    .map(f => ({ x0: Math.round(f.box.x / k), y0: Math.round(f.box.y / k), x1: Math.round((f.box.x + f.box.w) / k), y1: Math.round((f.box.y + f.box.h) / k) }))
    // a frame around the page, or around several running-text columns, is the paper's border, not an ad
    .filter(f => wOf(f) >= colWidth * 0.8 && hOf(f) >= bodyLine * 4 && wOf(f) * hOf(f) <= 0.35 * W * H && lattice.filter(c => (c.x0 + c.x1) / 2 > f.x0 && (c.x0 + c.x1) / 2 < f.x1 && c.y0 < f.y1 && c.y1 > f.y0).length < 2);
  const maxFrames = frames.filter((f, i) => !frames.some((g, j) => j !== i && inside(f, g, 6) && (hOf(g) * wOf(g) > hOf(f) * wOf(f) || j < i)));
  options.trace?.('frames', maxFrames.length);
  for (const f of maxFrames) {
    const inner = take(p => (p.x0 + p.x1) / 2 >= f.x0 && (p.x0 + p.x1) / 2 <= f.x1 && (p.y0 + p.y1) / 2 >= f.y0 && (p.y0 + p.y1) / 2 <= f.y1);
    if (inner.length) blocks.push({ label: 'ad', r: f, lines: 0 });
  }

  // ---- header band: small lines under the masthead, above the first long rule that closes the title block
  if (mast) {
    const closing = hRules.map(r => r.y0).filter(y => y > mast.r.y1 + bodyLine * 5).sort((p, q) => p - q)[0] ?? contentTop;
    const band = take(p => p.kind === 'display' && p.y0 >= mast.r.y1 - 2 && p.y1 <= closing + 2 && p.h >= sc && p.h <= bodyLine * 2.5 && wOf(p) <= W * 0.5);
    for (const h of rowMerge(band, 2.5)) blocks.push({ label: 'header', r: h, lines: h.lines });
  }

  // ---- ad seeds: pieces that do not sit in a text column
  const seeds = take(p => !inLattice(p) && p.y0 > (mast ? mast.r.y1 : 0) + 2);
  options.trace?.('seeds', seeds.map(q => ({ ...q })));
  options.trace?.('lattice', lattice);
  // join seeds that touch, unless a long rule runs between them
  const sep = (a: R, b: R): boolean => {
    const [u, v] = a.y0 <= b.y0 ? [a, b] : [b, a];
    return hRules.some(r => r.y0 >= u.y1 - 3 && r.y0 <= v.y0 + 3 && Math.min(r.x1, u.x1, v.x1) - Math.max(r.x0, u.x0, v.x0) >= 0.5 * Math.min(wOf(u), wOf(v)));
  };
  // an ad is a part of the page: a join that would swallow a quarter of it, or most of its width, is not one ad
  const fits = (r: R) => wOf(r) * hOf(r) <= 0.25 * W * H && wOf(r) <= 0.6 * W;
  const ge = Math.max(Math.round(sc * 2), Math.round(bodyLine * 2.5));
  const groups: Array<{ r: R; n: number }> = seeds.map(s => ({ r: { x0: s.x0, y0: s.y0, x1: s.x1, y1: s.y1 }, n: s.lines }));
  for (let ch = true; ch;) {
    ch = false;
    for (let i = 0; i < groups.length && !ch; i++) for (let j = i + 1; j < groups.length && !ch; j++) {
      const a = groups[i].r, b = groups[j].r;
      if (ovX({ ...a, x0: a.x0 - ge, x1: a.x1 + ge }, b) > 0 && ovY({ ...a, y0: a.y0 - ge, y1: a.y1 + ge }, b) > 0 && !sep(a, b) && fits(union(a, b))) {
        groups[i] = { r: union(a, b), n: groups[i].n + groups[j].n };
        groups.splice(j, 1);
        ch = true;
      }
    }
  }
  for (const g of groups) {
    // whatever else sits inside an ad belongs to it
    const inner = take(p => (p.x0 + p.x1) / 2 >= g.r.x0 && (p.x0 + p.x1) / 2 <= g.r.x1 && (p.y0 + p.y1) / 2 >= g.r.y0 && (p.y0 + p.y1) / 2 <= g.r.y1);
    for (const q of inner) g.r = union(g.r, q);
    blocks.push({ label: 'ad', r: g.r, lines: 0 });
  }

  // ---- headlines: display and head pieces in a column, stacked
  const heads = rowMerge(take(p => p.kind === 'display' || p.kind === 'head'), 2.2).sort((p, q) => p.y0 - q.y0);
  const stacks: Piece[] = [];
  for (const h of heads) {
    const prev = stacks.find(s => ovX(s, h) >= 0.6 * Math.min(wOf(s), wOf(h)) && h.y0 - s.y1 <= bodyLine * 2 && h.y0 - s.y1 >= -2 && h.y1 - s.y0 <= bodyLine * 22 && !sepRules(s, h));
    if (prev) { Object.assign(prev, { ...union(prev, h), lines: prev.lines + h.lines, h: Math.max(prev.h, h.h) }); } else stacks.push({ ...h });
  }
  function sepRules(a: R, b: R): boolean { return sep(a, b); }
  const pad = Math.max(1, Math.round(bodyLine * 0.4));
  for (const s of stacks) {
    const col = lattice.find(c => ovX(s, c) >= 0.85 * wOf(s) && wOf(s) <= wOf(c) * 1.25);
    blocks.push({ label: 'headline', r: { x0: col ? col.x0 : s.x0, x1: col ? col.x1 : s.x1, y0: s.y0 - pad, y1: s.y1 + pad }, lines: s.lines });
  }

  // pieces of one headline line that were snapped to the same column collapse into one box
  for (let ch = true; ch;) {
    ch = false;
    const hs = blocks.filter(b => b.label === 'headline');
    for (let i = 0; i < hs.length && !ch; i++) for (let j = i + 1; j < hs.length && !ch; j++) {
      const a = hs[i].r, b = hs[j].r;
      if (ovX(a, b) >= 0.5 * Math.min(wOf(a), wOf(b)) && ovY(a, b) >= 0.4 * Math.min(hOf(a), hOf(b))) {
        hs[i].r = union(a, b); hs[i].lines += hs[j].lines;
        blocks.splice(blocks.indexOf(hs[j]), 1);
        ch = true;
      }
    }
  }

  for (const t of pieces.filter(p => p.kind === 'table')) {
    const col = lattice.find(c => ovX(t, c) >= 0.5 * wOf(t) && wOf(t) <= wOf(c) * 1.25);
    blocks.push({ label: 'table', r: col ? { ...t, x0: col.x0, x1: col.x1 } : t, lines: t.lines });
  }
  pieces = pieces.filter(p => p.kind !== 'table');
  // ---- bodies: runs of text in a column; neighbours with only a small gap and no headline between join
  const bodies = pieces.filter(p => p.kind === 'body').sort((p, q) => p.x0 - q.x0 || p.y0 - q.y0);
  for (const b of bodies) blocks.push({ label: 'body', r: b, lines: b.lines });

  const out: NewsBlock[] = blocks.map(b => ({ label: b.label, box: toBox(b.r, k), lines: b.lines }));
  return {
    blocks: out,
    cells: bl.map(b => toBox(b, k)),
    rules: rules.map(r => ({ orientation: r.horizontal ? 'h' as const : 'v' as const, box: toBox(r, k) })),
    bodyLineHeight: bodyLine * k,
  };
}
