/**
 * Bottom-up page segmentation from word boxes.
 *
 * 1. Words that sit on one row and are closer than a word space join into a
 *    "segment" (one line of one column). Whitespace rivers (gutters) are wider
 *    than any word space, so a line never runs across columns.
 * 2. Segments that stack on each other (same column, same type size, tight
 *    leading) join into "raw blocks": a column of text, a headline, a caption.
 */
import type { Box, Word } from '../doc/model';
import { unionBox } from '../doc/model';
import { isKnownWord } from '../textclean/lexicon';
import { DisjointSet, median, overlap1d, right, bottom, xOverlap } from './geometry';
import type { Rule } from './rules';

export interface Segment {
  words: Word[];
  box: Box;
  /** Typical word height in the segment (points): the type size proxy. */
  h: number;
}

export interface RawBlock {
  segments: Segment[];
  box: Box;
  /** Median segment height: the block's type size proxy. */
  h: number;
}

export interface SegmentStats {
  /** Median word height of the page. */
  wordHeight: number;
  /** Median gap between neighbouring words on a row. */
  wordGap: number;
  /** Horizontal gap that separates two segments. */
  splitGap: number;
  /** Median gap between a body line and the line below it. */
  lineGap: number;
}

/** A word with an inner apostrophe whose stem is in the dictionary. */
function realWordShape(text: string): boolean {
  // Tesseract's confidence 0 on a clean word comes with an inner apostrophe ("driver's", "o'clock"); plain words at 0 are mostly specks
  const m = /^[^A-Za-z]{0,2}([A-Za-z]{2,}['\u2019][a-z]{1,2})[.,;:!?'\u2019"\u201d)]{0,2}$/.exec(text.trim());
  if (!m) return false;
  const [stem] = m[1].split(/['\u2019]/);
  return isKnownWord(m[1]) || isKnownWord(stem);
}

/** Drops empty and obviously stray words (specks, single low-confidence marks). */
export function usableWords(words: readonly Word[]): Word[] {
  const hs = words.filter(w => w.box.h > 0).map(w => w.box.h);
  const hMed = median(hs);
  return words.filter(w => {
    if (!w.text || !w.text.trim()) return false;
    if (w.box.w <= 0 || w.box.h <= 0) return false;
    if (w.source === 'ocr') {
      if (hMed > 0 && w.box.h < hMed * 0.3) return false;
      // Tesseract reports 0 for some clean words (an apostrophe or a hyphen is enough): a dictionary word of real size is kept
      if (w.confidence < 20 && !(realWordShape(w.text) && hMed > 0 && w.box.h >= hMed * 0.6)) return false;
      if (w.text.length === 1 && w.confidence < 45 && !/[A-Za-z0-9]/.test(w.text)) return false;
    }
    return true;
  });
}

function sameRow(a: Box, b: Box): boolean {
  const ov = overlap1d(a.y, bottom(a), b.y, bottom(b));
  return ov >= 0.55 * Math.min(a.h, b.h);
}

/**
 * Two words on one row: their boxes overlap vertically and, for OCR words, their baselines agree. A box that is far too short
 * (a misread word with a 2 pt box on 6 pt type) overlaps the line above or below by a point or two; its baseline says which
 * line it belongs to.
 */
function sameRowWords(a: Word, b: Word): boolean {
  if (!sameRow(a.box, b.box)) return false;
  if (a.source === 'ocr' && b.source === 'ocr') return Math.abs(a.baseline - b.baseline) <= 0.6 * Math.max(a.box.h, b.box.h);
  return true;
}

/** Estimates spacing statistics from the words themselves. */
export function measure(words: readonly Word[]): SegmentStats {
  const wordHeight = median(words.map(w => w.box.h)) || 10;
  const sorted = [...words].sort((a, b) => a.box.x - b.box.x);
  const gaps: number[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i];
    let best = Infinity;
    for (let j = i + 1; j < sorted.length; j++) {
      const b = sorted[j];
      if (b.box.x - right(a.box) > wordHeight * 3) break;
      if (b.box.x < a.box.x) continue;
      if (!sameRowWords(a, b)) continue;
      const g = b.box.x - right(a.box);
      if (g < best) best = g;
    }
    if (best < wordHeight * 1.2) gaps.push(Math.max(0, best));
  }
  const wordGap = median(gaps) || wordHeight * 0.3;
  // A word space is rarely more than 2.2 times the median; gutters are at least about one em.
  const splitGap = Math.max(2.6 * wordGap, 0.8 * wordHeight);
  return { wordHeight, wordGap, splitGap, lineGap: 0 };
}

/**
 * Whitespace rivers: tall vertical strips that no word touches. Gutters between
 * columns are rivers; so are the margins between a column and a sidebar. They
 * are found on a 1-point grid so that even a tight gutter (narrower than twice
 * a word space) still splits the line.
 */
export interface RiverMap {
  /** Page height in whole points (stride of `free`). */
  height: number;
  /** free[x * height + y] is 1 when a river passes through the point (x, y). */
  free: Uint8Array;
  /** Fewest consecutive free columns that count as a river. */
  minWidth: number;
  /** Merged bounding boxes of the rivers (approximate; for drawing and column boxes). */
  boxes: Box[];
}

/**
 * A point is in a river when the strip of one-point columns around it is almost
 * empty for `minRun` points up and down (a few stray OCR specks are tolerated).
 */
export function findRivers(words: readonly Word[], pageWidth: number, pageHeight: number, stats: SegmentStats): RiverMap {
  const W = Math.max(1, Math.ceil(pageWidth));
  const H = Math.max(1, Math.ceil(pageHeight));
  const covered = new Uint8Array(W * H);
  for (const w of words) {
    const x0 = Math.max(0, Math.floor(w.box.x));
    const x1 = Math.min(W - 1, Math.ceil(right(w.box)) - 1);
    const y0 = Math.max(0, Math.floor(w.box.y));
    const y1 = Math.min(H - 1, Math.ceil(bottom(w.box)) - 1);
    for (let y = y0; y <= y1; y++) covered.fill(1, y * W + x0, y * W + x1 + 1);
  }
  const minRun = Math.max(80, Math.round(stats.wordHeight * 16));
  const minWidth = Math.max(2, Math.round(stats.wordGap * 0.9));
  const half = minRun >> 1;
  const cand = new Uint8Array(W * H);
  const free = new Uint8Array(W * H);
  const prefix = new Int32Array(H + 1);
  const boxes: Box[] = [];
  interface Open { x0: number; x1: number; y0: number; y1: number }
  let open: Open[] = [];
  const done: Open[] = [];
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) prefix[y + 1] = prefix[y] + covered[y * W + x];
    const col: [number, number][] = [];
    let start = -1;
    for (let y = 0; y <= H; y++) {
      let isFree = false;
      if (y < H) {
        const lo = Math.max(0, y - half);
        const hi = Math.min(H, y + half);
        isFree = hi - lo >= minRun * 0.6 && prefix[hi] - prefix[lo] <= (hi - lo) * 0.07 && covered[y * W + x] === 0;
        if (isFree) cand[x * H + y] = 1;
      }
      if (isFree && start < 0) start = y;
      if (!isFree && start >= 0) {
        if (y - start >= minRun) col.push([start, y]);
        start = -1;
      }
    }
    const next: Open[] = [];
    for (const [y0, y1] of col) {
      const m = open.find(o => o.x1 === x - 1 && overlap1d(o.y0, o.y1, y0, y1) >= 0.7 * Math.min(o.y1 - o.y0, y1 - y0));
      if (m) { m.x1 = x; m.y0 = Math.min(m.y0, y0); m.y1 = Math.max(m.y1, y1); next.push(m); } else next.push({ x0: x, x1: x, y0, y1 });
    }
    for (const o of open) if (!next.includes(o)) done.push(o);
    open = next;
  }
  done.push(...open);
  for (const o of done) {
    const w = o.x1 - o.x0 + 1;
    const len = o.y1 - o.y0;
    let ok = w >= minWidth && o.x0 > 0 && o.x1 < W - 1;
    if (ok) {
      // a river has text on both sides along most of its length; a bare margin or a lone line gap does not
      const look = Math.max(3, Math.round(stats.wordHeight * 0.8));
      const y0 = Math.max(0, Math.floor(o.y0));
      const y1 = Math.min(H, Math.ceil(o.y1));
      const n = y1 - y0;
      const lp = new Int32Array(n + 1);
      const rp = new Int32Array(n + 1);
      for (let y = y0; y < y1; y++) {
        let l = 0;
        let r = 0;
        for (let d = 1; d <= look && !(l && r); d++) {
          if (o.x0 - d >= 0 && covered[y * W + o.x0 - d]) l = 1;
          if (o.x1 + d < W && covered[y * W + o.x1 + d]) r = 1;
        }
        lp[y - y0 + 1] = lp[y - y0] + l;
        rp[y - y0 + 1] = rp[y - y0] + r;
      }
      // text on a side "counts" within about a line either way, so lines that sit at different heights still pair up
      const band = Math.max(3, Math.round(stats.wordHeight * 1.3));
      let both = 0;
      let either = 0;
      for (let i = 0; i < n; i++) {
        const lo = Math.max(0, i - band);
        const hi = Math.min(n, i + band + 1);
        const l = lp[hi] - lp[lo] > 0;
        const r = rp[hi] - rp[lo] > 0;
        if (l && r) both++;
        if (l || r) either++;
      }
      ok = either >= minRun * 0.5 && both >= either * 0.6;
    }
    if (ok) {
      boxes.push({ x: o.x0, y: o.y0, w, h: len });
      for (let x = o.x0; x <= o.x1; x++) for (let y = Math.floor(o.y0); y < Math.min(H, Math.ceil(o.y1)); y++) free[x * H + y] = cand[x * H + y];
    }
  }
  boxes.sort((a, b) => a.x - b.x || a.y - b.y);
  return { height: H, free, minWidth, boxes };
}

/** True when a vertical ruled line stands between two boxes on a row. */
function ruleBetween(vRules: readonly Box[], a: Box, b: Box): boolean {
  const rowY = (Math.max(a.y, b.y) + Math.min(bottom(a), bottom(b))) / 2;
  const x0 = right(a) - 1;
  const x1 = b.x + 1;
  return vRules.some(r => r.x + r.w / 2 >= x0 && r.x + r.w / 2 <= x1 && rowY >= r.y && rowY <= bottom(r));
}

/** True when the gap between two boxes on a row contains a river through this row's height. */
function riverBetween(map: RiverMap, a: Box, b: Box): boolean {
  const rowY = Math.round((Math.max(a.y, b.y) + Math.min(bottom(a), bottom(b))) / 2);
  if (rowY < 0 || rowY >= map.height) return false;
  const W = map.free.length / map.height;
  const x0 = Math.max(0, Math.ceil(right(a)));
  const x1 = Math.min(W - 1, Math.floor(b.x));
  let streak = 0;
  for (let x = x0; x <= x1; x++) {
    if (map.free[x * map.height + rowY]) {
      if (++streak >= map.minWidth) return true;
    } else streak = 0;
  }
  return false;
}

const BULLET_MARK = /^[\u2022\u25aa\u25e6\u2023\u25cf\u25cb\u25a0\u25a1\u2043\u00b7\u2219]$/;

export function buildSegments(words: readonly Word[], stats: SegmentStats, rivers?: RiverMap, vRules: readonly Box[] = []): Segment[] {
  const order = [...words].sort((a, b) => a.box.x - b.box.x || a.box.y - b.box.y);
  const set = new DisjointSet(order.length);
  const bulletLefts = new Map<number, number>();
  for (const w of order) if (BULLET_MARK.test(w.text.trim())) { const k = Math.round(w.box.x / 2); bulletLefts.set(k, (bulletLefts.get(k) ?? 0) + 1); }
  for (let i = 0; i < order.length; i++) {
    const a = order[i];
    // local threshold follows the word's own height (headlines have wider spaces)
    let T = Math.max(stats.splitGap, stats.splitGap * (a.box.h / stats.wordHeight) * 0.9);
    // A bullet mark hangs out to the left of its text, further than a word space: it belongs to the line it leads.
    // Only a bullet that stands in a hanging list (other bullet marks share its left edge) reaches past a word space and a river;
    // a lone "•" (OCR noise, a dot between columns) is an ordinary word.
    const bullet = BULLET_MARK.test(a.text.trim()) && (bulletLefts.get(Math.round(a.box.x / 2)) ?? 0) >= 2;
    if (bullet) T = Math.max(T, 2.2 * a.box.h);
    let best = -1;
    let bestGap = Infinity;
    for (let j = i + 1; j < order.length; j++) {
      const b = order[j];
      const gap = b.box.x - right(a.box);
      if (gap > T) {
        if (b.box.x - a.box.x > T + a.box.w) break;
        continue;
      }
      if (!sameRowWords(a, b)) continue;
      if (gap < -a.box.w * 0.6) continue; // overlapping duplicate
      if (rivers && gap > 0 && !bullet && riverBetween(rivers, a.box, b.box)) continue;
      if (vRules.length && ruleBetween(vRules, a.box, b.box)) continue;
      if (gap < bestGap) { bestGap = gap; best = j; }
    }
    if (best >= 0) set.union(i, best);
  }
  const groups = new Map<number, Word[]>();
  order.forEach((w, i) => {
    const r = set.find(i);
    const g = groups.get(r);
    if (g) g.push(w); else groups.set(r, [w]);
  });
  const segments: Segment[] = [];
  for (const ws of groups.values()) {
    ws.sort((a, b) => a.box.x - b.box.x);
    const box = unionBox(ws.map(w => w.box));
    segments.push({ words: ws, box, h: segmentHeight(ws) });
  }
  return segments.sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
}

/** Type size proxy: median word height, but a lone short word uses its own height. */
function segmentHeight(ws: Word[]): number {
  // words with ascenders and descenders are the tallest; use an upper-middle value for stability
  const hs = ws.map(w => w.box.h).sort((a, b) => a - b);
  return hs[Math.min(hs.length - 1, Math.floor(hs.length * 0.6))];
}

export function lineGapOf(segments: readonly Segment[]): number {
  const gaps: number[] = [];
  const sorted = [...segments].sort((a, b) => a.box.y - b.box.y);
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i];
    if (a.words.length < 3) continue;
    let best = Infinity;
    for (let j = i + 1; j < sorted.length; j++) {
      const b = sorted[j];
      if (b.box.y - bottom(a.box) > a.h * 2) break;
      if (b.words.length < 3) continue;
      if (xOverlap(a.box, b.box) < 0.7 * Math.min(a.box.w, b.box.w)) continue;
      if (b.box.y < a.box.y + a.h * 0.5) continue;
      best = Math.min(best, b.box.y - bottom(a.box));
    }
    if (best < a.h * 1.5) gaps.push(best);
  }
  return median(gaps);
}

export interface BlockOptions {
  /** Median line gap of the page; defaults to a fraction of the word height. */
  lineGap?: number;
  /** Rules that separate text: segments are not joined across a horizontal rule. */
  rules?: readonly Rule[];
}

const startsWithBullet = (g: Segment) => BULLET_MARK.test(g.words[0]?.text.trim() ?? '');

/** Joins stacked segments into blocks. Deterministic. */
export function buildBlocks(segments: readonly Segment[], options: BlockOptions = {}): RawBlock[] {
  const blocks: RawBlock[] = [];
  const hRules = (options.rules ?? []).filter(r => r.orientation === 'h');
  const lineGap = options.lineGap ?? 0;
  for (const s of segments) {
    let best: RawBlock | undefined;
    let bestScore = Infinity;
    for (let bi = blocks.length - 1; bi >= 0; bi--) {
      const b = blocks[bi];
      const last = b.segments[b.segments.length - 1];
      const gap = s.box.y - bottom(last.box);
      if (s.box.y + s.box.h * 0.5 < last.box.y + last.box.h * 0.5) continue; // not below
      const ref = Math.max(s.h, last.h);
      const maxGap = Math.max(0.6 * ref, lineGap * 2.0);
      if (gap > maxGap) continue;
      if (gap < -0.35 * ref) continue; // overlapping rows belong to a different column
      const ratio = s.h / last.h;
      if (ratio < 0.74 || ratio > 1.36) continue;
      const ov = xOverlap(s.box, last.box);
      if (ov < 0.5 * Math.min(s.box.w, last.box.w)) continue;
      const blockW = Math.max(b.box.w, last.box.w);
      // A list item may be one short line; the next item (a bullet too, same left edge) can be wider than it.
      const lone = b.segments.length === 1 && Math.abs(s.box.x - last.box.x) <= 0.5 * ref && startsWithBullet(s) && startsWithBullet(last);
      if (!lone && s.box.w > blockW * 1.3 + 3 * ref) continue;
      const tol = 2.5 * ref;
      const leftAligned = Math.abs(s.box.x - last.box.x) <= tol || Math.abs(s.box.x - b.box.x) <= tol;
      const rightAligned = Math.abs(right(s.box) - right(last.box)) <= tol || Math.abs(right(s.box) - right(b.box)) <= tol;
      const centered = Math.abs(s.box.x + s.box.w / 2 - (last.box.x + last.box.w / 2)) <= 1.2 * ref;
      if (!(leftAligned || rightAligned || centered)) continue;
      // a horizontal rule between the two lines separates articles
      const yMid = (bottom(last.box) + s.box.y) / 2;
      const cut = hRules.some(r => r.box.y + r.box.h >= bottom(last.box) - 1 && r.box.y <= s.box.y + 1 && Math.abs(r.box.y - yMid) < Math.max(ref, 6) * 1.5 && xOverlap(r.box, s.box) >= 0.5 * Math.min(r.box.w, s.box.w));
      if (cut) continue;
      const score = Math.abs(gap) + Math.abs(s.box.x - last.box.x) * 0.05;
      if (score < bestScore) { bestScore = score; best = b; }
    }
    if (best) {
      best.segments.push(s);
      best.box = unionBox([best.box, s.box]);
      best.h = median(best.segments.map(g => g.h));
    } else {
      blocks.push({ segments: [s], box: { ...s.box }, h: s.h });
    }
  }
  return blocks;
}
