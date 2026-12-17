/**
 * Page skew from word baselines, and the rotation that removes it. Scans are
 * rarely square to the sheet; a tilt of half a degree is enough to push a
 * narrow gutter into the words of the next column, so layout works on words
 * rotated upright and maps the result back to the page.
 */
import type { Box, Word } from '../doc/model';
import { median, right, bottom } from './geometry';
import { buildSegments, measure } from './segment';

/** Skew from OCR baselines (works for wide lines; Tesseract baselines are coarse, so a flat answer is not trusted). */
function baselineSkew(words: readonly Word[]): number {
  const stats = measure(words);
  const segments = buildSegments(words, stats);
  const slopes: number[] = [];
  for (const s of segments) {
    if (s.words.length < 4 || s.box.w < stats.wordHeight * 10) continue;
    const a = s.words[0];
    const b = s.words[s.words.length - 1];
    const dx = b.box.x + b.box.w / 2 - (a.box.x + a.box.w / 2);
    if (dx < stats.wordHeight * 8) continue;
    const slope = (b.baseline - a.baseline) / dx;
    if (Math.abs(slope) < 0.12) slopes.push(slope);
  }
  if (slopes.length < 8) return 0;
  return Math.atan(median(slopes));
}

/**
 * Skew from the straight edges of text columns: the left and right ends of
 * lines drift sideways as one goes down a tilted page. Theil-Sen slope of x
 * against y inside each column, median over columns.
 */
function edgeSkew(words: readonly Word[]): number {
  const stats = measure(words);
  const segments = buildSegments(words, stats).filter(s => s.words.length >= 3);
  let samples: Array<{ x: number; y: number }> = [];
  for (const s of segments) {
    samples.push({ x: s.box.x, y: s.box.y + s.box.h / 2 }, { x: s.box.x + s.box.w, y: s.box.y + s.box.h / 2 });
  }
  if (samples.length < 60) return 0;
  const step = Math.max(1, Math.ceil(samples.length / 700));
  samples = samples.filter((_, i) => i % step === 0);
  // pairs on the same straight edge: far apart vertically, nearly the same x
  const slopes: number[] = [];
  for (let i = 0; i < samples.length; i++) {
    for (let j = i + 1; j < samples.length; j++) {
      const dy = samples[j].y - samples[i].y;
      const dx = samples[j].x - samples[i].x;
      const ady = Math.abs(dy);
      if (ady < 150 || ady > 900) continue;
      if (Math.abs(dx) > 0.08 * ady + 6) continue;
      slopes.push(dx / dy);
    }
  }
  if (slopes.length < 40) return 0;
  const dxdy = median(slopes);
  // a column edge that moves left as y grows means the lines descend to the right
  return Math.abs(dxdy) < 0.1 ? Math.atan(-dxdy) : 0;
}

/** Skew angle in radians (positive: lines run down to the right), 0 when the page is square or unknown. */
export function estimateSkew(words: readonly Word[]): number {
  if (words.length < 30) return 0;
  const edge = edgeSkew(words);
  // column edges are the more sensitive reading; Tesseract baselines are coarse and are the fallback
  return edge !== 0 ? edge : baselineSkew(words);
}

export interface Rotation {
  /** Angle removed, radians. */
  theta: number;
  cx: number;
  cy: number;
}

/** Rotates a point by -theta about (cx, cy): a line with slope tan(theta) becomes level. */
export function deskewPoint(r: Rotation, x: number, y: number): [number, number] {
  const c = Math.cos(r.theta);
  const s = Math.sin(r.theta);
  const dx = x - r.cx;
  const dy = y - r.cy;
  return [r.cx + dx * c + dy * s, r.cy - dx * s + dy * c];
}

/** The inverse: from the upright frame back to the page. */
export function reskewPoint(r: Rotation, x: number, y: number): [number, number] {
  const c = Math.cos(r.theta);
  const s = Math.sin(r.theta);
  const dx = x - r.cx;
  const dy = y - r.cy;
  return [r.cx + dx * c - dy * s, r.cy + dx * s + dy * c];
}

function mapBox(box: Box, f: (x: number, y: number) => [number, number]): Box {
  const pts = [f(box.x, box.y), f(right(box), box.y), f(box.x, bottom(box)), f(right(box), bottom(box))];
  const xs = pts.map(p => p[0]);
  const ys = pts.map(p => p[1]);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

export const deskewBox = (r: Rotation, b: Box): Box => mapBox(b, (x, y) => deskewPoint(r, x, y));
export const reskewBox = (r: Rotation, b: Box): Box => mapBox(b, (x, y) => reskewPoint(r, x, y));

/** Words rotated upright: boxes are the bounding boxes of the rotated rectangles, baselines move with them. */
export function deskewWords(words: readonly Word[], r: Rotation): Word[] {
  return words.map(w => {
    const box = deskewBox(r, w.box);
    const [, by] = deskewPoint(r, w.box.x + w.box.w / 2, w.baseline);
    return { ...w, box, baseline: by };
  });
}
