/** Small geometry helpers for layout analysis (points, origin top-left, y down). */
import { unionBox, type Box, type Line, type Word } from '../doc/model';

export const right = (b: Box): number => b.x + b.w;
export const bottom = (b: Box): number => b.y + b.h;
export const cx = (b: Box): number => b.x + b.w / 2;
export const cy = (b: Box): number => b.y + b.h / 2;

/** Length of the overlap of two 1-D ranges (0 when disjoint). */
export function overlap1d(a0: number, a1: number, b0: number, b1: number): number {
  return Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
}

/** Horizontal overlap in points. */
export function xOverlap(a: Box, b: Box): number {
  return overlap1d(a.x, right(a), b.x, right(b));
}

/** Vertical overlap in points. */
export function yOverlap(a: Box, b: Box): number {
  return overlap1d(a.y, bottom(a), b.y, bottom(b));
}

export function union(a: Box, b: Box): Box {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(right(a), right(b)) - x, h: Math.max(bottom(a), bottom(b)) - y };
}

export function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Weighted median: the value below which half of the total weight lies. */
export function weightedMedian(items: readonly { v: number; w: number }[]): number {
  if (items.length === 0) return 0;
  const s = [...items].sort((a, b) => a.v - b.v);
  const total = s.reduce((t, i) => t + i.w, 0);
  let acc = 0;
  for (const i of s) {
    acc += i.w;
    if (acc >= total / 2) return i.v;
  }
  return s[s.length - 1].v;
}

export function roundBox(b: Box, digits = 2): Box {
  const k = 10 ** digits;
  const r = (n: number) => Math.round(n * k) / k;
  return { x: r(b.x), y: r(b.y), w: r(b.w), h: r(b.h) };
}

/** Union-find over integers. */
export class DisjointSet {
  private parent: number[];
  constructor(n: number) {
    this.parent = Array.from({ length: n }, (_, i) => i);
  }
  find(i: number): number {
    let r = i;
    while (this.parent[r] !== r) r = this.parent[r];
    while (this.parent[i] !== r) {
      const next = this.parent[i];
      this.parent[i] = r;
      i = next;
    }
    return r;
  }
  union(a: number, b: number): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent[Math.max(ra, rb)] = Math.min(ra, rb);
  }
}

/**
 * Words into lines like the document model's grouping, plus one more rule: words that share a baseline are one line. A word
 * with no ascender or capital ("my", "was", "a") has a short box whose centre sits below the rest of its line; centres alone
 * then put it on a line of its own and the line reads "... streams wife has never / my".
 */
export function groupLines(words: readonly Word[]): Line[] {
  const sorted = [...words].sort((a, b) => cy(a.box) - cy(b.box) || a.box.x - b.box.x);
  const groups: Word[][] = [];
  for (const word of sorted) {
    const c = cy(word.box);
    const group = groups.find(g => {
      const gy = g.reduce((t, w) => t + cy(w.box), 0) / g.length;
      const gh = Math.min(...g.map(w => w.box.h), word.box.h);
      if (Math.abs(gy - c) <= gh * 0.5) return true;
      const gb = g.reduce((t, w) => t + w.baseline, 0) / g.length;
      const mh = median([...g.map(w => w.box.h), word.box.h]);
      return Math.abs(gb - word.baseline) <= mh * 0.3;
    });
    if (group) group.push(word); else groups.push([word]);
  }
  return groups
    .map(g => {
      const ws = [...g].sort((a, b) => a.box.x - b.box.x);
      const box = unionBox(ws.map(w => w.box));
      const mid = box.x + box.w / 2;
      let best = ws[0];
      let d = Infinity;
      for (const w of ws) {
        const dist = Math.abs(w.box.x + w.box.w / 2 - mid);
        if (dist < d) { d = dist; best = w; }
      }
      return { words: ws, box, text: ws.map(w => w.text).join(' '), baseline: best.baseline };
    })
    .sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
}
