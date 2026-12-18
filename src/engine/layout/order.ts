/**
 * Reading order for a page of blocks.
 *
 * Partial order, then a topological walk:
 *  - a block above another one in the same horizontal span comes first
 *    (a headline before the text under it, a full-width table between the
 *    text above and the text below);
 *  - a block to the left of another one on the same rows comes first
 *    (column by column).
 * Among the blocks that are ready, the leftmost goes next, which reads a column
 * to its end before starting the next. A cycle (rare, odd layouts) falls back
 * to top-to-bottom.
 */
import type { Block, Box } from '../doc/model';
import { bottom, right, xOverlap, yOverlap } from './geometry';

export interface OrderOptions {
  /** Type size proxy of body text, points; sets the tolerance. */
  bodyHeight: number;
  /**
   * Single-line pieces on one printed row, set apart by a few type heights (a verse line broken by a dash, a line with a long
   * leader), are read across before the line that wraps under them. Off for newspapers, whose columns are single lines too.
   */
  rowRuns?: boolean;
}

function before(a: Box, b: Box, eps: number): boolean {
  const xo = xOverlap(a, b);
  const minW = Math.min(a.w, b.w);
  if (xo >= 0.2 * minW && xo > 1) {
    // same horizontal span: the upper one first
    if (bottom(a) <= b.y + eps) return true;
    return false;
  }
  const yo = yOverlap(a, b);
  const minH = Math.min(a.h, b.h);
  if (yo >= 0.25 * minH && yo > 1 && right(a) <= b.x + eps) return true;
  return false;
}

/** Returns indices of `boxes` in reading order. */
export function readingOrder(boxes: readonly Box[], options: OrderOptions): number[] {
  const n = boxes.length;
  const eps = Math.max(1, options.bodyHeight * 0.5);
  const preds: number[][] = Array.from({ length: n }, () => []);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i !== j && before(boxes[i], boxes[j], eps) && !before(boxes[j], boxes[i], eps)) preds[j].push(i);
    }
  }
  const done = new Array<boolean>(n).fill(false);
  const remaining = new Array<number>(n).fill(0).map((_, i) => preds[i].length);
  const order: number[] = [];
  const key = (i: number) => boxes[i];
  const sameRowRight = (l: number, i: number): boolean => {
    const a = boxes[l];
    const b = boxes[i];
    const bh = options.bodyHeight;
    const yo = yOverlap(a, b);
    return a.h <= bh * 1.6 && b.h <= bh * 1.6 && yo >= 0.5 * Math.min(a.h, b.h) && b.x >= right(a) - eps && b.x - right(a) <= bh * 6;
  };
  while (order.length < n) {
    let pick = -1;
    const lastPicked = order.length ? order[order.length - 1] : -1;
    if (options.rowRuns && lastPicked >= 0) {
      for (let i = 0; i < n; i++) {
        if (done[i] || remaining[i] > 0 || !sameRowRight(lastPicked, i)) continue;
        if (pick < 0 || boxes[i].x < boxes[pick].x) pick = i;
      }
    }
    const byRow = pick >= 0;
    for (let i = 0; i < n && !byRow; i++) {
      if (done[i] || remaining[i] > 0) continue;
      if (pick < 0) { pick = i; continue; }
      const a = key(i);
      const b = key(pick);
      // leftmost first; nearly equal left edges: higher first
      if (a.x < b.x - eps * 2 || (Math.abs(a.x - b.x) <= eps * 2 && a.y < b.y)) pick = i;
    }
    if (pick < 0) {
      // cycle: take the topmost, then leftmost, unfinished block
      for (let i = 0; i < n; i++) {
        if (done[i]) continue;
        if (pick < 0 || boxes[i].y < boxes[pick].y - eps || (Math.abs(boxes[i].y - boxes[pick].y) <= eps && boxes[i].x < boxes[pick].x)) pick = i;
      }
    }
    done[pick] = true;
    order.push(pick);
    for (let j = 0; j < n; j++) if (!done[j] && preds[j].includes(pick)) remaining[j]--;
  }
  return order;
}

/** Assigns `readingIndex` to blocks in place from a box order; returns the blocks sorted by it. */
export function assignReadingIndex(blocks: Block[], order: number[]): Block[] {
  const sorted = order.map(i => blocks[i]);
  sorted.forEach((b, idx) => { b.readingIndex = idx; });
  return sorted;
}
