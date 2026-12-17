/**
 * Finds the fillable slots on a flat page from what the page itself draws:
 * ruled lines, box outlines and printed text. No form-specific tables and no
 * form dictionary is read. Pure TypeScript, no DOM.
 *
 * How it works
 *  1. Ruled lines and shaded boxes are painted into a small bitmap; the empty
 *     regions left between them are the page's "cells" (flood fill).
 *  2. Small empty square cells are tick boxes; runs of equal adjacent narrow
 *     cells are comb boxes; other empty cells (after setting aside the printed
 *     label) are text slots.
 *  3. Long rules with empty space above them and no cell around are text slots
 *     too (write-on lines); runs of underscores in the text are blanks.
 *  4. Each slot is named from the nearest label, and overlaps are resolved so
 *     no two slots touch.
 */
import type { Box, Word } from '../doc/model';
import type { PageVectors, Rect, Rule } from './vector';

export type FieldKind = 'text' | 'comb' | 'checkbox';

export interface DetectedField {
  kind: FieldKind;
  /** 1-based page number. */
  page: number;
  /** Where the slot is, page points, origin top-left. */
  box: Box;
  /** Unique field name for the AcroForm (set by `nameFields`). */
  name: string;
  /** The printed label the name came from (may be empty). */
  label: string;
  /** Number of character cells for a comb box. */
  maxLength?: number;
  multiline?: boolean;
  /** How the slot was found. */
  source: 'cell' | 'underline' | 'blank' | 'comb' | 'tick' | 'tick-rule';
  /** 0 to 1. */
  confidence: number;
}

export interface DetectOptions {
  /** Bitmap resolution for the cell search, pixels per point (default 3). */
  scale?: number;
  /** Ignore fills drawn inside form XObjects (flattened widget backgrounds). Measurement mode only. */
  ignoreXObjectFills?: boolean;
  /** Smallest text slot height in points (default 7). */
  minHeight?: number;
  /** Smallest text slot width in points (default 14). */
  minWidth?: number;
}

interface Face { box: Box; px: number }

const clampBox = (b: Box): Box => ({ x: b.x, y: b.y, w: Math.max(0, b.w), h: Math.max(0, b.h) });
const area = (b: Box) => b.w * b.h;
const right = (b: Box) => b.x + b.w;
const bottom = (b: Box) => b.y + b.h;

export function intersection(a: Box, b: Box): number {
  const w = Math.min(right(a), right(b)) - Math.max(a.x, b.x);
  const h = Math.min(bottom(a), bottom(b)) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

const isSolidFill = (r: Rect, opts: DetectOptions): boolean => {
  if (!r.fill) return false;
  if (opts.ignoreXObjectFills && r.inXObject) return false;
  const { r: R, g, b } = r.fill;
  const luma = 0.299 * R + 0.587 * g + 0.114 * b;
  const sat = (Math.max(R, g, b) - Math.min(R, g, b)) / 255;
  // Dark or grey shading blocks entry. Pale tints (the colour some forms give their entry boxes) do not.
  return luma < 238 && sat < 0.12;
};

/** Paints the rules and shaded boxes into a bitmap and returns the empty regions between them. */
export function findFaces(vec: PageVectors, opts: DetectOptions = {}): Face[] {
  const scale = opts.scale ?? 3;
  const W = Math.ceil(vec.width * scale) + 2;
  const H = Math.ceil(vec.height * scale) + 2;
  const wall = new Uint8Array(W * H);
  const fillRect = (x0: number, y0: number, x1: number, y1: number) => {
    const ax = Math.max(0, Math.floor(x0)), bx = Math.min(W - 1, Math.ceil(x1));
    const ay = Math.max(0, Math.floor(y0)), by = Math.min(H - 1, Math.ceil(y1));
    for (let y = ay; y <= by; y++) wall.fill(1, y * W + ax, y * W + bx + 1);
  };
  for (const r of vec.rules) {
    const half = Math.max(0.5, (r.width * scale) / 2);
    const ext = 0.6 * scale; // close hairline gaps where lines meet
    if (r.dir === 'h') fillRect(r.from * scale - ext, r.at * scale - half, r.to * scale + ext, r.at * scale + half);
    else fillRect(r.at * scale - half, r.from * scale - ext, r.at * scale + half, r.to * scale + ext);
  }
  // Many forms leave the outer side of a table open. Close the page at the left and right ends of its ruled content.
  const longH = vec.rules.filter(r => r.dir === 'h' && r.to - r.from >= 40);
  if (longH.length >= 2) {
    const lo = Math.min(...longH.map(r => r.from));
    const hi = Math.max(...longH.map(r => r.to));
    fillRect(lo * scale - 1, 0, lo * scale + 1, H);
    fillRect(hi * scale - 1, 0, hi * scale + 1, H);
  }
  for (const r of vec.rects) {
    if (isSolidFill(r, opts) && r.w * r.h < vec.width * vec.height * 0.5) fillRect(r.x * scale, r.y * scale, (r.x + r.w) * scale, (r.y + r.h) * scale);
  }
  // Flood fill the empty pixels.
  const label = new Int32Array(W * H);
  const faces: Face[] = [];
  const stack = new Int32Array(W * H);
  let next = 0;
  for (let start = 0; start < W * H; start++) {
    if (wall[start] || label[start]) continue;
    next++;
    let sp = 0;
    stack[sp++] = start;
    label[start] = next;
    let minX = W, maxX = 0, minY = H, maxY = 0, count = 0, touchesEdge = false;
    while (sp) {
      const p = stack[--sp];
      const x = p % W, y = (p - x) / W;
      count++;
      if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (x === 0 || y === 0 || x === W - 1 || y === H - 1) touchesEdge = true;
      if (x > 0 && !wall[p - 1] && !label[p - 1]) { label[p - 1] = next; stack[sp++] = p - 1; }
      if (x < W - 1 && !wall[p + 1] && !label[p + 1]) { label[p + 1] = next; stack[sp++] = p + 1; }
      if (y > 0 && !wall[p - W] && !label[p - W]) { label[p - W] = next; stack[sp++] = p - W; }
      if (y < H - 1 && !wall[p + W] && !label[p + W]) { label[p + W] = next; stack[sp++] = p + W; }
    }
    if (touchesEdge) continue;
    const w = maxX - minX + 1, h = maxY - minY + 1;
    if (w < 4 || h < 4) continue;
    // Walls are about one pixel thick on each side of the empty region.
    faces.push({ box: { x: (minX - 0.5) / scale, y: (minY - 0.5) / scale, w: (w + 1) / scale, h: (h + 1) / scale }, px: count / (w * h) });
  }
  return faces;
}

const median = (v: number[]) => { const s = [...v].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0; };

/** Largest empty strip of a cell once its printed words and inner marks are set aside. */
function freeSlot(cell: Box, obstacles: Box[], minW: number, minH: number): Box | undefined {
  if (!obstacles.length) return cell;
  const top = Math.max(...obstacles.map(bottom));
  const bot = Math.min(...obstacles.map(o => o.y));
  const lft = Math.min(...obstacles.map(o => o.x));
  const rgt = Math.max(...obstacles.map(right));
  const gap = 0.6;
  const cands: Box[] = [
    { x: cell.x, y: top + gap, w: cell.w, h: bottom(cell) - top - gap }, // below everything
    { x: cell.x, y: cell.y, w: cell.w, h: bot - cell.y - gap }, // above everything
    { x: rgt + gap, y: cell.y, w: right(cell) - rgt - gap, h: cell.h }, // right of everything
    { x: cell.x, y: cell.y, w: lft - cell.x - gap, h: cell.h }, // left of everything
  ].map(clampBox).filter(c => c.w >= minW && c.h >= minH);
  if (!cands.length) return undefined;
  // Prefer the strip below the label (the usual place to write), then the biggest.
  cands.sort((a, b) => area(b) * (b === cands[0] ? 1 : 1) - area(a));
  const below = cands.find(c => c.y >= top && c.h >= minH && c.w >= cell.w * 0.9);
  return below && area(below) >= area(cands[0]) * 0.5 ? below : cands[0];
}

interface Ctx { words: Word[]; vec: PageVectors; opts: DetectOptions; page: number }

const BLANK_RUN = /^[_—–-]{3,}$|^\.{6,}$/;

export function detectFields(vec: PageVectors, words: Word[], page: number, opts: DetectOptions = {}): DetectedField[] {
  const minH = opts.minHeight ?? 7;
  const minW = opts.minWidth ?? 14;
  const ctx: Ctx = { words, vec, opts, page };
  const faces = findFaces(vec, opts);
  const out: DetectedField[] = [];
  const pageArea = vec.width * vec.height;

  // Words that are only blank leaders (____ or ....) are not obstacles: they ARE the slot.
  const textWords = words.filter(w => !BLANK_RUN.test(w.text));
  const wordCenter = (w: Word) => ({ x: w.box.x + w.box.w / 2, y: w.box.y + w.box.h / 2 });
  const inside = (b: Box, w: Word) => { const c = wordCenter(w); return c.x >= b.x - 0.5 && c.x <= right(b) + 0.5 && c.y >= b.y - 0.5 && c.y <= bottom(b) + 0.5; };

  // 1. Small empty cells: tick boxes and comb runs.
  const small: Face[] = [];
  const larger: Face[] = [];
  for (const f of faces) {
    if (f.px < 0.9) continue;
    const b = f.box;
    if (b.w >= 5 && b.w <= 30 && b.h >= 5 && b.h <= 30 && !textWords.some(w => inside(b, w))) small.push(f);
    else larger.push(f);
  }
  const used = new Set<Face>();
  // Comb runs: three or more equal neighbours on one row.
  const rows = new Map<string, Face[]>();
  for (const f of small) {
    const key = `${Math.round(f.box.y * 2)}:${Math.round(f.box.h * 2)}`;
    (rows.get(key) ?? rows.set(key, []).get(key)!).push(f);
  }
  const runs: Face[][] = [];
  for (const group of rows.values()) {
    group.sort((a, b) => a.box.x - b.box.x);
    let run: Face[] = [];
    for (const f of group) {
      const prev = run[run.length - 1];
      if (prev && f.box.x - right(prev.box) <= 1.8 && Math.abs(f.box.w - prev.box.w) <= 1.5) run.push(f);
      else { if (run.length) runs.push(run); run = [f]; }
    }
    if (run.length) runs.push(run);
  }
  for (const run of runs) {
    const isComb = run.length >= 3 && run[0].box.h >= 9 && run[0].box.w <= 26;
    if (isComb) {
      const x0 = run[0].box.x, x1 = right(run[run.length - 1].box);
      out.push({ kind: 'comb', page, box: { x: x0, y: run[0].box.y, w: x1 - x0, h: run[0].box.h }, name: '', label: '', maxLength: run.length, source: 'comb', confidence: 0.85 });
      run.forEach(f => used.add(f));
    }
  }
  for (const f of small) {
    if (used.has(f)) continue;
    const b = f.box;
    const ratio = b.w / b.h;
    if (b.w <= 20 && b.h <= 20 && ratio > 0.6 && ratio < 1.7) {
      // Use the drawn outline when there is one so the slot sits on the printed box.
      const outline = vec.rects.find(r => r.stroked && Math.abs(r.x + r.w / 2 - (b.x + b.w / 2)) < 1.2 && Math.abs(r.y + r.h / 2 - (b.y + b.h / 2)) < 1.2 && r.w < 22);
      const box = outline ? { x: outline.x, y: outline.y, w: outline.w, h: outline.h } : b;
      out.push({ kind: 'checkbox', page, box, name: '', label: '', source: 'tick', confidence: outline ? 0.9 : 0.7 });
    } else if (b.w >= minW && b.h >= minH) larger.push(f);
  }

  // 2. Larger empty cells: text slots.
  for (const f of larger) {
    const b = f.box;
    if (b.w < minW || b.h < minH || f.px < 0.85) continue;
    if (area(b) > pageArea * 0.35) continue;
    const inner = textWords.filter(w => inside(b, w));
    const marks: Box[] = inner.map(w => w.box);
    for (const r of vec.rects) if (r.stroked && r.w < b.w * 0.95 && r.x > b.x && right(r) < right(b) && r.y > b.y && bottom(r) < bottom(b)) marks.push({ x: r.x, y: r.y, w: r.w, h: r.h });
    const wordArea = inner.reduce((s, w) => s + area(w.box), 0);
    if (inner.length > 14 || wordArea > area(b) * 0.4) continue;
    const slot = freeSlot(b, marks, minW, minH);
    if (!slot) continue;
    const multiline = slot.h > 26;
    out.push({ kind: 'text', page, box: slot, name: '', label: '', multiline, source: 'cell', confidence: inner.length ? 0.8 : 0.7 });
  }

  // 3. Write-on lines with empty space above and no cell around them.
  for (const r of vec.rules) {
    if (r.dir !== 'h' || r.to - r.from < 30) continue;
    const slotH = 13;
    const band: Box = { x: r.from + 0.5, y: r.at - slotH, w: r.to - r.from - 1, h: slotH - 0.5 };
    if (out.some(o => intersection(o.box, band) > 0.15 * Math.min(area(o.box), area(band)))) continue;
    if (textWords.some(w => intersection(w.box, band) > 0.2 * area(w.box))) continue;
    // A rule that sits right under the next row of text (a table divider) is not a write-on line:
    // the band must also be clear of other rules and shaded boxes.
    if (vec.rules.some(o => o !== r && ((o.dir === 'h' && o.at > band.y + 1 && o.at < r.at - 1 && o.to > band.x + 8 && o.from < right(band) - 8) || (o.dir === 'v' && o.at > band.x + 1 && o.at < right(band) - 1 && o.to > band.y + 3 && o.from < r.at - 3)))) continue;
    if (vec.rects.some(o => isSolidFill(o, opts) && intersection(o, band) > 0.2 * area(band))) continue;
    // Skip rules that are the bottom edge of a heading block or the page frame (very long).
    if (r.to - r.from > vec.width * 0.92) continue;
    out.push({ kind: 'text', page, box: band, name: '', label: '', source: 'underline', confidence: 0.6 });
  }

  // 4. Underscore / dot leader runs in the text.
  for (const w of words) {
    if (!BLANK_RUN.test(w.text) || w.box.w < 24) continue;
    const box: Box = { x: w.box.x, y: w.box.y, w: w.box.w, h: Math.max(w.box.h, 10) };
    if (out.some(o => intersection(o.box, box) > 0.2 * area(box))) continue;
    out.push({ kind: 'text', page, box, name: '', label: '', source: 'blank', confidence: 0.55 });
  }

  void ctx;
  return resolveOverlaps(out);
}

/** Drops slots that overlap a stronger one, so no two widgets touch. */
export function resolveOverlaps(fields: DetectedField[], tolerance = 0.5): DetectedField[] {
  const rank: Record<FieldKind, number> = { checkbox: 3, comb: 2, text: 1 };
  const order = [...fields].sort((a, b) => b.confidence - a.confidence || rank[b.kind] - rank[a.kind] || area(a.box) - area(b.box));
  const kept: DetectedField[] = [];
  for (const f of order) {
    const shrunk = { x: f.box.x + tolerance, y: f.box.y + tolerance, w: f.box.w - 2 * tolerance, h: f.box.h - 2 * tolerance };
    if (kept.some(k => intersection({ x: k.box.x + tolerance, y: k.box.y + tolerance, w: k.box.w - 2 * tolerance, h: k.box.h - 2 * tolerance }, shrunk) > 0)) continue;
    kept.push(f);
  }
  return kept.sort((a, b) => a.page - b.page || a.box.y - b.box.y || a.box.x - b.box.x);
}
export { median };
