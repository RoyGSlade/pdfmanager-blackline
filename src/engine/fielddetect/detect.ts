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
import { notFormVerdict } from './notform';
import { findTypedCheckboxes, mergeDateRuns, splitUnderscoreRuns } from './typed';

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
  /** The empty cell the slot sits in, when it came from one (used for naming). */
  cell?: Box;
  /** The slot as a PDF user-space rectangle [x1, y1, x2, y2] (origin bottom-left, unrotated page). Set by `detectPage`. */
  pdfRect?: [number, number, number, number];
  /** Number of character cells for a comb box. */
  maxLength?: number;
  multiline?: boolean;
  /** How the slot was found. */
  source: 'cell' | 'underline' | 'blank' | 'comb' | 'tick' | 'tick-rule';
  /** 0 to 1. */
  confidence: number;
  /** Lines of one answer stack share a group id; `line` is the 1-based position in it, so a tool can offer to join them. */
  group?: string;
  line?: number;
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
  /** Treat white boxes knocked out of a tinted background as cells (default true). */
  whiteCells?: boolean;
  /** Make one slot per printed MM / DD / YYYY placeholder (default true). */
  datePlaceholders?: boolean;
  /**
   * In a tall cell, put the field on the printed entry line (a drawn rule, a dotted or underscore leader,
   * or a "$" sitting on the cell's bottom row) when one is found in its lower part. Cells with no such
   * line keep the whole cell (default true).
   */
  entryLines?: boolean;
  /** Keep write-on lines (a label beside or a caption under, no vertical or box touching) out of the table-edge measure (default true). */
  writeOnLines?: boolean;
  /**
   * Suppress the slots of a page that is clearly not a form (see notform.ts): running prose with no captioned
   * entry areas, or a grid of numbers with none. Default FALSE (not yet checked on held-out files). Slots whose centre is
   * outside the page are always dropped.
   */
  notFormGuard?: boolean;
  /**
   * Plain-form structure (default true): a cell whose left and right sides are not drawn walls is not an answer
   * area; stacks of ruled lines and of empty rows are one multi-line field; a ruled line with a signature caption is a
   * signature box; a footer rule is not a line; slash dates are one field.
   */
  plainForms?: boolean;
  /**
   * Layout guesses fitted on a handful of forms (default FALSE until an independent checker runs them on files they
   * were not tuned on): an empty cell that is only the other half of a heading row is not a field.
   */
  headingRows?: boolean;
  /**
   * Fitted on three IRS data tables (default FALSE until an independent checker runs it on other forms): in a grid of
   * empty cells two lines tall, the entry sits on the cell's bottom line, one line high.
   */
  gridEntryLine?: boolean;
  /**
   * Evenly spaced answer lines (ruled or typed underscores) are one field each, sharing a group id, instead of one tall
   * field per stack (default TRUE; false gives the union).
   */
  eachAnswerLine?: boolean;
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

/**
 * The left and right edges of the page's ruled content: the outermost places where
 * at least three long rules start (or end). A stray short rule does not move them.
 */
export function contentEdges(vec: PageVectors, skip?: Set<Rule>): { lo: number; hi: number } {
  const longH = vec.rules.filter(r => r.dir === 'h' && r.to - r.from >= 40 && !skip?.has(r));
  if (longH.length < 2) return { lo: 0, hi: 0 };
  const tally = (values: number[]) => {
    const counts = new Map<number, number>();
    for (const v of values) counts.set(Math.round(v * 2) / 2, (counts.get(Math.round(v * 2) / 2) ?? 0) + 1);
    return counts;
  };
  const starts = tally(longH.map(r => r.from));
  const ends = tally(longH.map(r => r.to));
  const need = 3;
  const lo = Math.min(...[...starts].filter(([, n]) => n >= need).map(([v]) => v), Infinity);
  const hi = Math.max(...[...ends].filter(([, n]) => n >= need).map(([v]) => v), -Infinity);
  return Number.isFinite(lo) && Number.isFinite(hi) ? { lo, hi } : { lo: 0, hi: 0 };
}

/** Paints the rules and shaded boxes into a bitmap and returns the empty regions between them. */
export function findFaces(vec: PageVectors, opts: DetectOptions = {}, edges?: { lo: number; hi: number }): Face[] {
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
  const { lo, hi } = edges ?? contentEdges(vec);
  if (hi > lo) {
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


/**
 * Forms that tint the page paint their entry boxes (and label cells) white on top. A white box
 * that no empty region already covers is another cell for the slot search.
 */
export function addWhiteCells(faces: Face[], vec: PageVectors, opts: DetectOptions = {}): void {
  const pageArea = vec.width * vec.height;
  const cells: Box[] = [];
  for (const wr of vec.whites) {
    if (wr.w * wr.h > pageArea * 0.2 || wr.w < 14 || wr.h < 7) continue;
    const b: Box = { x: wr.x, y: wr.y, w: wr.w, h: wr.h };
    // Only where the white box sits on a tint (or other paint) bigger than itself.
    if (!vec.rects.some(t => t.fill && !t.stroked && t.w * t.h > 1.5 * b.w * b.h && intersection(t, b) > 0.5 * b.w * b.h)) continue;
    // Shading painted over a white box (a greyed-out cell) leaves nothing to write in.
    if (vec.rects.some(t => isSolidFill(t, opts) && intersection(t, b) > 0.3 * area(b))) continue;
    cells.push(b);
  }
  // A region that white boxes split, or that holds a white entry box among its label, is several cells (or the box), not one.
  for (let i = faces.length - 1; i >= 0; i--) {
    const f = faces[i].box;
    const parts = cells.filter(c => intersection(f, c) > 0.9 * area(c) && area(c) < 0.8 * area(f));
    if (parts.length >= 1) faces.splice(i, 1);
  }
  for (const c of cells) {
    // A white label cell with a smaller white entry box inside it: the entry box is the cell.
    if (cells.some(o => o !== c && area(o) < 0.8 * area(c) && intersection(c, o) > 0.9 * area(o))) continue;
    if (faces.some(f => intersection(f.box, c) > 0.5 * Math.min(area(f.box), area(c)))) continue;
    faces.push({ box: c, px: 1 });
  }
}

interface Row { top: number; bottom: number; left: number; right: number; words: number }

/** Groups boxes into text rows (boxes whose vertical middles are close). */
function toRows(boxes: Box[]): Row[] {
  const sorted = [...boxes].sort((a, b) => a.y + a.h / 2 - (b.y + b.h / 2));
  const rows: Row[] = [];
  for (const b of sorted) {
    const mid = b.y + b.h / 2;
    const last = rows[rows.length - 1];
    if (last && mid <= last.bottom - (last.bottom - last.top) * 0.35 && mid >= last.top) {
      last.top = Math.min(last.top, b.y); last.bottom = Math.max(last.bottom, bottom(b));
      last.left = Math.min(last.left, b.x); last.right = Math.max(last.right, right(b)); last.words++;
    } else rows.push({ top: b.y, bottom: bottom(b), left: b.x, right: right(b), words: 1 });
  }
  return rows;
}

/**
 * The part of a cell meant for writing: the whole cell when it is empty,
 * otherwise the empty band right under the printed label (or to the right of
 * it when the label sits to the left).
 */
function freeSlot(cell: Box, obstacles: Box[], minW: number, minH: number): Box | undefined {
  if (!obstacles.length) return cell;
  const gap = 0.6;
  const rows = toRows(obstacles);
  // The label block: the first rows, tightly stacked, starting near the top of the cell.
  let end = 0;
  let words = rows[0].words;
  if (rows[0].top - cell.y <= 9) {
    while (end + 1 < rows.length && end < 3 && rows[end + 1].top - rows[end].bottom < 4 && words + rows[end + 1].words <= 60) { end++; words += rows[end].words; }
    const labelBottom = rows[end].bottom;
    const nextTop = end + 1 < rows.length ? rows[end + 1].top : bottom(cell);
    const band: Box = { x: cell.x, y: labelBottom + gap, w: cell.w, h: nextTop - labelBottom - 2 * gap };
    if (band.h >= minH && band.w >= minW) return band;
    if (end + 1 < rows.length) return undefined;
  }
  // Labels on the left (or a "$"): write to the right of everything.
  const rgt = Math.max(...obstacles.map(right));
  const toRight: Box = { x: rgt + gap, y: cell.y, w: right(cell) - rgt - gap, h: cell.h };
  if (toRight.w >= minW && toRight.h >= minH && toRight.w >= cell.w * 0.3) return toRight;
  const lft = Math.min(...obstacles.map(o => o.x));
  const toLeft: Box = { x: cell.x, y: cell.y, w: lft - cell.x - gap, h: cell.h };
  if (toLeft.w >= minW && toLeft.h >= minH && toLeft.w >= cell.w * 0.3) return toLeft;
  const top = Math.max(...obstacles.map(bottom));
  const below: Box = { x: cell.x, y: top + gap, w: cell.w, h: bottom(cell) - top - gap };
  return below.h >= minH && below.w >= minW ? below : undefined;
}

/**
 * Rules that are write-on lines rather than table edges, told apart by structure alone:
 * a thin horizontal rule that no vertical rule touches, that no drawn box edge runs along, and that has
 * label text on its own baseline right beside it (before or after it) or a caption right under it
 * (a signature line). Rules that stack into a grid are never write-on lines (a vertical meets them).
 */
export function findWriteOnRules(vec: PageVectors, words: Word[]): Set<Rule> {
  const out = new Set<Rule>();
  const real = words.filter(w => !/^[.\u2022\u00b7]+$/.test(w.text));
  for (const r of vec.rules) {
    if (r.dir !== 'h' || r.width >= 1 || r.to - r.from < 30) continue;
    if (vec.rules.some(o => o.dir === 'v' && o.at >= r.from - 1.5 && o.at <= r.to + 1.5 && o.from <= r.at + 1.5 && o.to >= r.at - 1.5)) continue;
    if (vec.rects.some(o => o.stroked && o.x <= r.to + 1 && o.x + o.w >= r.from - 1 && (Math.abs(o.y - r.at) < 1.5 || Math.abs(o.y + o.h - r.at) < 1.5))) continue;
    const onBaseline = (w: Word) => bottom(w.box) >= r.at - 3 && bottom(w.box) <= r.at + 5 && w.box.y + w.box.h / 2 < r.at;
    const before = real.some(w => onBaseline(w) && right(w.box) <= r.from + 3 && right(w.box) >= r.from - 90);
    const after = real.some(w => onBaseline(w) && w.box.x >= r.to - 3 && w.box.x <= r.to + 90);
    const caption = real.some(w => w.box.y >= r.at - 0.5 && w.box.y <= r.at + 14 && w.box.x >= r.from - 3 && w.box.x <= r.from + (r.to - r.from) * 0.5);
    if (before || after || caption) out.add(r);
  }
  return out;
}

/** Height of a one-line text field, points. */
const LINE_FIELD_H = 12;
/** A slot at least this tall holds more than one line of writing, so a printed entry line inside it means something. */
const TALL_SLOT = 20;

/**
 * A tall slot with one printed entry line in its lower part: the field sits on that line.
 * The line is a drawn horizontal rule, an underscore / dot leader, or a currency sign "$" whose row is
 * the cell's bottom row (the amount is typed beside it). Returns the slot unchanged when there is none,
 * when two or more rules make it a lined writing area, or when printed text sits on the line.
 */
export function placeOnEntryLine(slot: Box, vec: PageVectors, words: Word[], textWords: Word[], minW: number): Box {
  if (slot.h < TALL_SLOT) return slot;
  const lowFrom = slot.y + slot.h * 0.4;
  const overlapX = (from: number, to: number) => Math.min(to, right(slot)) - Math.max(from, slot.x);
  const within = (y: number) => y > slot.y + 1 && y <= bottom(slot) - 2;
  // Drawn rules inside the slot (the cell's own walls are outside it).
  const rules = vec.rules.filter(r => r.dir === 'h' && r.width < 1.6 && within(r.at) && overlapX(r.from, r.to) >= Math.max(minW, 0.3 * slot.w));
  if (rules.length >= 2) return slot; // ruled writing area, not one entry line
  const candidates: { at: number; x0: number; x1: number }[] = rules.filter(r => r.at >= lowFrom && r.at - slot.y >= 9).map(r => ({ at: r.at, x0: Math.max(slot.x, r.from), x1: Math.min(right(slot), r.to) }));
  // Underscore or dot leaders.
  for (const w of words) {
    if (!BLANK_RUN.test(w.text) || w.box.w < 24) continue;
    const at = bottom(w.box);
    if (at >= lowFrom && at - slot.y >= 9 && within(at) && overlapX(w.box.x, right(w.box)) >= 0.7 * w.box.w) candidates.push({ at, x0: Math.max(slot.x, w.box.x), x1: Math.min(right(slot), right(w.box)) });
  }
  // A "$" on the bottom row, at the left edge of the slot or just outside it.
  for (const w of words) {
    if (w.text !== '$') continue;
    const cy = w.box.y + w.box.h / 2;
    const beside = w.box.x + w.box.w <= slot.x + slot.w * 0.35 && w.box.x + w.box.w >= slot.x - 8;
    if (!beside || cy < lowFrom || cy > bottom(slot) + 1 || bottom(w.box) - slot.y < 9) continue;
    const x0 = Math.max(slot.x, right(w.box) + 1);
    candidates.push({ at: Math.min(bottom(slot) - 0.5, cy + LINE_FIELD_H / 2), x0, x1: right(slot) });
  }
  if (candidates.length !== 1 && !(candidates.length > 1 && candidates.every(c => Math.abs(c.at - candidates[0].at) < 3))) return slot;
  const c = candidates[0];
  if (c.x1 - c.x0 < Math.max(minW, 0.3 * slot.w)) return slot;
  const h = Math.min(LINE_FIELD_H, c.at - slot.y);
  const placed: Box = { x: c.x0, y: c.at - h, w: c.x1 - c.x0, h };
  // Printed text on the line means it underlines a label, not an entry line.
  if (textWords.some(w => intersection(w.box, placed) > 0.25 * area(w.box))) return slot;
  return placed;
}

const BLANK_RUN = /^[_\u2014\u2013/-]{3,}$|^\.{6,}$/;
const LINE_NO = /^\d{1,2}[a-z]?(\([a-z0-9]\))?\.?$|^\([a-z0-9]\)$/i;

export function detectFields(vec: PageVectors, words0: Word[], page: number, opts: DetectOptions = {}): DetectedField[] {
  // Typed fields (plain forms): underscore runs glued to labels become words of their own; typed check boxes leave the text.
  let words = words0;
  let typedBoxes: Box[] = [];
  if (opts.plainForms !== false) {
    const t = findTypedCheckboxes(mergeDateRuns(splitUnderscoreRuns(words0)));
    words = t.words;
    typedBoxes = t.boxes;
  }
  const minH = opts.minHeight ?? 7;
  const minW = opts.minWidth ?? 14;
  const writeOn = opts.writeOnLines === false ? new Set<Rule>() : findWriteOnRules(vec, words);
  const edges = contentEdges(vec, writeOn);
  const faces = findFaces(vec, opts, edges);
  if (opts.whiteCells !== false) addWhiteCells(faces, vec, opts);
  const out: DetectedField[] = [];
  const pageArea = vec.width * vec.height;
  const longH = vec.rules.filter(r => r.dir === 'h' && r.to - r.from >= 40);
  const contentW = edges.hi > edges.lo ? edges.hi - edges.lo : vec.width;

  // Words that are only blank leaders (____ or ....) are not obstacles: they ARE the slot.
  const textWords = words.filter(w => !BLANK_RUN.test(w.text) && !/^[.\u2022\u00b7]+$/.test(w.text));
  const inside = (b: Box, w: Word) => {
    const cx = w.box.x + w.box.w / 2, cy = w.box.y + w.box.h / 2;
    return cx >= b.x - 0.5 && cx <= right(b) + 0.5 && cy >= b.y - 0.5 && cy <= bottom(b) + 0.5;
  };

  const plain = opts.plainForms !== false;
  // Walls the page really draws (not the closure added at the table edges).
  const realV = vec.rules.filter(r => r.dir === 'v');
  const sideReal = (b: Box, side: 'l' | 'r') => {
    const x = side === 'l' ? b.x : right(b);
    return realV.some(r => Math.abs(r.at - x) <= 2.2 && Math.min(r.to, bottom(b)) - Math.max(r.from, b.y) >= 0.5 * b.h);
  };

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
  const rowsMap = new Map<string, Face[]>();
  for (const f of small) {
    const key = `${Math.round(f.box.y * 2)}:${Math.round(f.box.h * 2)}`;
    (rowsMap.get(key) ?? rowsMap.set(key, []).get(key)!).push(f);
  }
  const runs: Face[][] = [];
  for (const group of rowsMap.values()) {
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
    if (run.length >= 3 && run[0].box.h >= 9 && run[0].box.w <= 26) {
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
      // A little air around the printed box (more above and below): form keys draw a tick box slightly taller than it is wide.
      const box = outline ? (plain ? { x: outline.x - 1, y: outline.y - 1.5, w: outline.w + 2, h: outline.h + 3 } : { x: outline.x, y: outline.y, w: outline.w, h: outline.h }) : b;
      out.push({ kind: 'checkbox', page, box, name: '', label: '', source: 'tick', confidence: outline ? 0.9 : 0.7 });
    } else if (b.w >= minW && b.h >= minH) larger.push(f);
  }

  // 2. Larger empty cells: text slots.
  const claimed: Box[] = [];
  const emptyCells = new Set<DetectedField>();
  const printedIn = new Map<DetectedField, Word[]>();
  const leftOf = (b: Box, reach: number) => textWords.filter(w => w.box.x + w.box.w <= b.x + 1 && w.box.x + w.box.w >= b.x - reach && w.box.y < bottom(b) - 2 && bottom(w.box) > b.y + 2);
  for (const f of larger) {
    const b = f.box;
    if (b.w < minW || b.h < minH || f.px < 0.85) continue;
    if (area(b) > pageArea * 0.35) continue;
    const inner = textWords.filter(w => inside(b, w));
    if (inner.length > 40) continue;
    // A region with no drawn wall at either side is the space between rules (a prompt and its lines, a gap between sections), not a cell.
    // (A label printed at the very top of the cell, with room under it, is the usual captioned entry box.)
    if (plain && b.h > 17 && !sideReal(b, 'l') && !sideReal(b, 'r') && !(inner.length && Math.min(...inner.map(w => w.box.y)) - b.y <= 6)) continue;
    // Shaded cells (heading bars, header rows) are not for writing in. Scans have no fill to read, so measure the paper.
    if (plain && vec.shade && vec.shade(b) < 238) continue;
    // Running text across most of the cell is a notice or instruction box.
    if (plain && vec.shade && inner.length >= 8 && bottom(b) - Math.max(...inner.map(w => bottom(w.box))) < 8 && toRows(inner.map(w => w.box)).some(r => r.words >= 6 && r.right - r.left >= 0.8 * b.w)) continue;
    const marks: Box[] = inner.map(w => w.box);
    for (const r of vec.rects) if (r.stroked && r.w < b.w * 0.95 && r.x > b.x && right(r) < right(b) && r.y > b.y && bottom(r) < bottom(b)) marks.push({ x: r.x, y: r.y, w: r.w, h: r.h });
    if (!marks.length) {
      // An empty cell needs a printed label to its left or just above, and is not a full-width gap between sections.
      if (b.w > contentW * 0.85 && (!plain || (!sideReal(b, 'l') && !sideReal(b, 'r')))) continue;
      const left = leftOf(b, 160);
      const above = textWords.some(w => bottom(w.box) <= b.y + 1 && bottom(w.box) >= b.y - 14 && w.box.x < right(b) && w.box.x + w.box.w > b.x + b.w * 0.2);
      // Or it belongs to a table: other empty cells line up with it in a row or a column.
      const sameCol = larger.filter(o => o !== f && Math.abs(o.box.x - b.x) < 1.5 && Math.abs(o.box.w - b.w) < 1.5).length;
      const sameRow = larger.filter(o => o !== f && Math.abs(o.box.y - b.y) < 1.5 && Math.abs(o.box.h - b.h) < 1.5).length;
      // A drawn frame with walls on both sides that is big enough to write in is an answer area even with no printed label.
      const framed = plain && sideReal(b, 'l') && sideReal(b, 'r') && b.h >= 28 && b.w >= 100;
      if (!left.length && !above && sameCol < 1 && sameRow < 1 && !framed) continue;
    }
    // A tall column beside (or holding) a stack of "$" / numbered-line marks: one slot per line.
    if (b.h > 28 && b.w < 200) {
      const near = [...leftOf(b, 150), ...inner];
      const anchors = near.filter(w => (w.text === '$' || LINE_NO.test(w.text)) && w.box.x < b.x + b.w * 0.35 && w.box.y > b.y - 2 && bottom(w.box) < bottom(b) + 2);
      const others = inner.filter(w => !anchors.includes(w));
      const rowsAt: { cy: number; x: number }[] = [];
      for (const a of anchors.sort((p, q) => p.box.y - q.box.y)) {
        const cy = a.box.y + a.box.h / 2;
        const last = rowsAt[rowsAt.length - 1];
        if (!last || cy - last.cy > 5) rowsAt.push({ cy, x: right(a.box) });
        else last.x = Math.max(last.x, right(a.box));
      }
      if (rowsAt.length >= 2 && others.length === 0) {
        for (const row of rowsAt) {
          const top = Math.max(b.y, row.cy - 6.5);
          const x = Math.max(b.x, Math.min(row.x + 1, right(b) - minW));
          out.push({ kind: 'text', page, box: { x, y: top, w: right(b) - x, h: Math.min(13, bottom(b) - top) }, cell: b, name: '', label: '', source: 'cell', confidence: 0.65 });
        }
        continue;
      }
    }
    if (b.h > 2.2 * b.w && b.w < 45) continue; // a tall sliver (margin strip, vertical caption), not a slot
    const slot = freeSlot(b, marks, minW, minH);
    if (!slot) continue;
    const placed = opts.entryLines === false ? slot : placeOnEntryLine(slot, vec, words, textWords, minW);
    if (placed !== slot) claimed.push(slot); // the rest of the cell is still this field's cell: no write-on line is made from its walls
    const made: DetectedField = { kind: 'text', page, box: placed, cell: b, name: '', label: '', multiline: placed.h > 26, source: 'cell', confidence: inner.length ? 0.8 : 0.7 };
    out.push(made);
    if (!inner.length && placed === slot) emptyCells.add(made);
    if (inner.length) printedIn.set(made, inner);
  }
  if (plain) stackRows(out, emptyCells, larger, textWords, vec);
  if (plain) dropPrintedColumns(out, printedIn);

  // 2b. Stacks of open-ended ruled lines (a prompt and its writing lines): one multi-line field per stack.
  const stackRules = new Set<Rule>();
  if (plain) {
    for (const f of ruledStacks(vec, textWords, page, opts.eachAnswerLine !== false)) {
      if (out.some(o => intersection(o.box, f.field.box) > 0.3 * area(f.field.box))) continue;
      out.push(f.field);
      f.rules.forEach(r => stackRules.add(r));
      claimed.push(f.field.box);
    }
  }

  // 3. Write-on lines with empty space above and no cell around them.
  const slashes = words.filter(w => /^[/\u2013-]$/.test(w.text));
  for (const r of vec.rules) {
    // Heavy or very long rules are headings and section dividers, not write-on lines.
    if (stackRules.has(r)) continue;
    if (r.dir !== 'h' || r.width >= 1) continue;
    const len = r.to - r.from;
    // A short piece with a slash right beside it is one part of a written date.
    const slashBeside = plain && len >= 14 && slashes.some(sl => Math.abs(sl.box.y + sl.box.h / 2 - r.at + 5) < 8 && ((sl.box.x >= r.to - 1 && sl.box.x <= r.to + 14) || (right(sl.box) <= r.from + 1 && right(sl.box) >= r.from - 14)));
    if (len < 30 && !slashBeside) continue;
    // A thin rule that is the top edge of a drawn box (a heading bar) is part of that box, not a line to write on.
    if (plain && vec.rects.some(o => (o.stroked || o.fill) && o.y > r.at - 1.5 && o.y < r.at + 1.5 && Math.min(o.x + o.w, r.to) - Math.max(o.x, r.from) > 0.5 * len)) continue;
    // Long rules are headings and dividers, unless a sentence just above asks for an answer on it and nothing is printed below.
    const promptLine = plain && len >= 30 && sentenceAbove(r, textWords);
    if (!writeOn.has(r) && !promptLine && (len > vec.width * 0.92 || len > contentW * 0.8)) continue;
    let slotH = 13;
    if (plain) {
      const below = textWords.filter(w => w.box.y >= r.at - 0.5 && w.box.y <= r.at + 14 && w.box.x < r.to && right(w.box) > r.from);
      // A rule near the foot of the page that runs margin to margin, with small print under it, is a footer rule.
      if (below.length && r.at > vec.height * 0.88 && r.to - r.from > vec.width * 0.7 && Math.abs(r.from - (vec.width - r.to)) < 10) continue;
      // A signature line: its caption names it, and there is room above for a signature.
      if (below.some(w => /^sign|signature/i.test(w.text)) && !textWords.some(w => w.box.y < r.at - 3 && bottom(w.box) > r.at - 34 && right(w.box) > r.from && w.box.x < r.to)) slotH = 33;
    }
    const band: Box = slotH > 13 ? { x: r.from + 0.5, y: r.at - slotH + 1, w: r.to - r.from - 1, h: slotH - 0.5 } : { x: r.from + 0.5, y: r.at - slotH, w: r.to - r.from - 1, h: slotH - 0.5 };
    if (out.some(o => intersection(o.box, band) > 0.15 * Math.min(area(o.box), area(band)))) continue;
    if (claimed.some(c => intersection(c, band) > 0.15 * area(band))) continue;
    if (textWords.some(w => intersection(w.box, band) > 0.2 * area(w.box))) continue;
    // The top edge of a cell or box (something enclosed directly below the rule) is not a write-on line.
    if (faces.some(f => Math.abs(f.box.y - r.at) < 2 && Math.min(right(f.box), r.to) - Math.max(f.box.x, r.from) > 0.5 * Math.min(f.box.w, r.to - r.from) && (!plain || sideReal(f.box, 'l') || sideReal(f.box, 'r')))) continue;
    // A rule just under a row of other rules or boxes is a table divider, not a write-on line.
    if (vec.rules.some(o => o !== r && ((o.dir === 'h' && o.at > band.y + 1 && o.at < r.at - 1 && o.to > band.x + 8 && o.from < right(band) - 8) || (o.dir === 'v' && o.at > band.x + 1 && o.at < right(band) - 1 && o.to > band.y + 3 && o.from < r.at - 3)))) continue;
    if (vec.rects.some(o => isSolidFill(o, opts) && intersection(o, band) > 0.2 * area(band))) continue;
    out.push({ kind: 'text', page, box: band, name: '', label: '', source: 'underline', confidence: 0.6 });
  }

  // 3b. A "$" with open space to its right on the same row: an amount line with no printed box.
  const contentRight = Math.max(...words.map(w => right(w.box)), ...longH.map(r => r.to), 0);
  for (const w of words) {
    if (w.text !== '$') continue;
    const cy = w.box.y + w.box.h / 2;
    const x0 = right(w.box) + 1;
    let x1 = contentRight;
    for (const o of words) if (o !== w && o.box.x >= x0 - 0.5 && Math.abs(o.box.y + o.box.h / 2 - cy) < 6 && !/^[.\u2022\u00b7]+$/.test(o.text)) x1 = Math.min(x1, o.box.x - 1);
    for (const r of vec.rules) if (r.dir === 'v' && r.at > x0 + 2 && r.from < cy + 2 && r.to > cy - 2) x1 = Math.min(x1, r.at - 0.5);
    if (x1 - x0 < 30) continue;
    const box: Box = { x: x0, y: cy - 6.5, w: x1 - x0, h: 13 };
    if (out.some(o => intersection(o.box, box) > 0.1 * area(box))) continue;
    out.push({ kind: 'text', page, box, name: '', label: '', source: 'blank', confidence: 0.5 });
  }

  // 3c. Check boxes typed as "[ ]", "( )", "[_]" or a box glyph.
  for (const b of typedBoxes) {
    // A ruled cell or line that holds the typed box is not itself an answer area: the token is the field.
    for (let i = out.length - 1; i >= 0; i--) if (out[i].kind === 'text' && out[i].source !== 'blank' && intersection(out[i].cell ?? out[i].box, b) > 0.5 * area(b)) out.splice(i, 1);
    if (out.some(o => intersection(o.box, b) > 0.3 * area(b))) continue;
    out.push({ kind: 'checkbox', page, box: b, name: '', label: '', source: 'tick', confidence: 0.8 });
  }

  // 4. Underscore / dot leader blankRuns in the text. Runs stacked at an even spacing with the same extent are one multi-line field.
  const blankRuns = words.filter(w => BLANK_RUN.test(w.text) && w.box.w >= 24);
  const usedRun = new Set<Word>();
  for (const w of blankRuns) {
    if (usedRun.has(w)) continue;
    usedRun.add(w);
    const chain = [w];
    const labelled = (o: Word) => textWords.some(t => !LINE_NO.test(t.text) && right(t.box) <= o.box.x + 1 && o.box.x - right(t.box) < 200 && Math.abs(t.box.y + t.box.h / 2 - (o.box.y + o.box.h / 2)) < 5);
    // The run may follow a prompt sentence on its own row (five or more words); following lines then start at the left margin.
    const rowWords = textWords.filter(t => right(t.box) <= w.box.x + 1 && Math.abs(t.box.y + t.box.h / 2 - (w.box.y + w.box.h / 2)) < 5);
    const promptRow = rowWords.filter(t => /\p{L}{2,}/u.test(t.text)).length >= 5;
    const rowLeft = rowWords.length ? Math.min(...rowWords.map(t => t.box.x)) : w.box.x;
    if (plain && (!labelled(w) || promptRow)) {
      for (;;) {
        const last = chain[chain.length - 1];
        const next = blankRuns.find(o => !usedRun.has(o) && !labelled(o) && (labelled(w) ? o.box.x <= w.box.x + 3 && o.box.x >= rowLeft - 3 : Math.abs(o.box.x - w.box.x) < 3) && o.box.w > 0.3 * w.box.w && o.box.w < 6 * w.box.w && o.box.y - last.box.y > 8 && o.box.y - last.box.y < 40 &&
          (chain.length < 2 || Math.abs(o.box.y - last.box.y - (last.box.y - chain[chain.length - 2].box.y)) < 3) &&
          !textWords.some(t => t.box.y + t.box.h / 2 > last.box.y + last.box.h && t.box.y + t.box.h / 2 < o.box.y && right(t.box) > Math.min(w.box.x, o.box.x) && t.box.x < right(w.box)));
        if (!next) break;
        usedRun.add(next);
        chain.push(next);
      }
    }
    const first = chain[0], lastW = chain[chain.length - 1];
    const lineH = Math.max(first.box.h, 9);
    const x0 = Math.min(...chain.map(c => c.box.x)), x1 = Math.max(...chain.map(c => right(c.box)));
    if (plain && opts.eachAnswerLine !== false && chain.length > 1) {
      const gid = `stack-${page}-${Math.round(first.box.y)}`;
      let ln = 0;
      for (const c of chain) {
        const lb: Box = { x: c.box.x, y: c.box.y - 0.4 * lineH, w: c.box.w, h: 1.4 * lineH };
        if (!out.some(o => intersection(o.box, lb) > 0.2 * area(lb))) out.push({ kind: 'text', page, box: lb, name: '', label: '', source: 'blank', confidence: 0.55, group: gid, line: ++ln });
      }
      continue;
    }
    const box: Box = plain ? { x: x0, y: first.box.y - 0.4 * lineH, w: x1 - x0, h: lastW.box.y + lineH - (first.box.y - 0.4 * lineH) } : { x: w.box.x, y: w.box.y, w: w.box.w, h: Math.max(w.box.h, 10) };
    if (plain && chain.length === 1) {
      const lineBottom = box.y + box.h;
      const caption = textWords.filter(t => t.box.y >= first.box.y + first.box.h - 2 && t.box.y <= first.box.y + first.box.h + 14 && t.box.x < right(first.box) && right(t.box) > first.box.x);
      if (caption.some(t => /^sign|signature/i.test(t.text)) && !textWords.some(t => t.box.y < first.box.y && bottom(t.box) > lineBottom - 34 && right(t.box) > first.box.x && t.box.x < right(first.box))) { box.y = lineBottom - 33; box.h = 33; }
    }
    // A typed tail may overlap the ruled piece it continues (a rule in a picture on a text page); the two are joined below.
    if (out.some(o => intersection(o.box, box) > 0.2 * area(box) && !(plain && !vec.shade && o.source === 'underline' && o.kind === 'text' && !o.group && Math.abs(bottom(o.box) - bottom(box)) <= 4))) continue;
    out.push({ kind: 'text', page, box, name: '', label: '', multiline: chain.length > 1 ? true : undefined, source: 'blank', confidence: 0.55 });
  }

  // 5. Date placeholders (MM / DD / YYYY printed in grey inside the entry boxes): one slot per placeholder.
  if (opts.datePlaceholders !== false) {
    for (const w of words) {
      if (!/^(MM|DD|YYYY)$/.test(w.text) || w.box.w < 8) continue;
      const cy = w.box.y + w.box.h / 2;
      // Part of a sentence ("Date of birth (MM DD YYYY)"), not a placeholder printed in an entry box.
      if (plain && textWords.some(o => o !== w && !/^(MM|DD|YYYY)$/.test(o.text) && /\p{L}{3,}/u.test(o.text) && Math.abs(o.box.y + o.box.h / 2 - cy) < 5 && ((right(o.box) <= w.box.x + 1 && w.box.x - right(o.box) < 10) || (o.box.x >= right(w.box) - 1 && o.box.x - right(w.box) < 10)))) continue;
      // A caption printed under (or beside) the boxes is not inside an entry cell.
      if (plain && vec.rules.some(r => r.dir === 'h' && r.to - r.from <= 120 && r.at >= w.box.y - 7 && r.at <= w.box.y + 1 && Math.min(r.to, right(w.box)) - Math.max(r.from, w.box.x) >= 0.5 * w.box.w)) continue;
      const h = Math.max(10, w.box.h);
      const box: Box = { x: w.box.x - 0.5, y: cy - h / 2, w: w.box.w + 1, h };
      for (let i = out.length - 1; i >= 0; i--) if (intersection(out[i].box, box) > 0.2 * area(box) && out[i].confidence < 0.9) out.splice(i, 1);
      out.push({ kind: 'text', page, box, name: '', label: '', source: 'blank', confidence: 0.9 });
    }
  }

  if (plain) joinCollinear(out, textWords);
  if (plain) mergeSlashDates(out, words);
  if (opts.headingRows === true) dropHeadingRows(out, emptyCells, textWords);
  if (opts.gridEntryLine === true) gridEntryLines(out, emptyCells);
  // A cell that holds a tick box (drawn or typed) with its label is a row of choices, not an answer area: nothing is left to type in.
  if (plain) {
    const ticks = out.filter(f => f.kind === 'checkbox');
    for (let i = out.length - 1; i >= 0; i--) {
      const f = out[i];
      if (f.kind !== 'text' || f.source !== 'cell' || !f.cell) continue;
      const c = f.cell;
      if (ticks.some(t => t.box.x + t.box.w / 2 > c.x && t.box.x + t.box.w / 2 < right(c) && t.box.y + t.box.h / 2 > c.y && t.box.y + t.box.h / 2 < bottom(c))) out.splice(i, 1);
    }
  }
  const kept = resolveOverlaps(out);
  for (const f of kept) {
    f.label = labelFor(f, textWords);
    // Pull each slot in a hair so neighbours that share a printed border never touch.
    if (f.box.w > 4 && f.box.h > 4) f.box = { x: f.box.x + 0.5, y: f.box.y + 0.5, w: f.box.w - 1, h: f.box.h - 1 };
  }
  const onPage = kept.filter(f => f.box.x + f.box.w / 2 >= 0 && f.box.x + f.box.w / 2 <= vec.width && f.box.y + f.box.h / 2 >= 0 && f.box.y + f.box.h / 2 <= vec.height);
  return opts.notFormGuard === true && notFormVerdict(words, onPage) ? [] : onPage;
}

/**
 * Rows of empty cells that sit one on top of the next with the same width and nothing printed beside them
 * (a framed writing area divided by ruled lines) are one multi-line field.
 */
function stackRows(out: DetectedField[], empties: Set<DetectedField>, larger: Face[], textWords: Word[], vec: PageVectors): void {
  const rows = out.filter(f => empties.has(f) && f.box.h >= 10 && f.box.h <= 60).sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
  const used = new Set<DetectedField>();
  for (const a of rows) {
    if (used.has(a)) continue;
    const chain = [a];
    for (;;) {
      const last = chain[chain.length - 1];
      const next = rows.find(b => !used.has(b) && !chain.includes(b) && Math.abs(b.box.x - a.box.x) < 2.5 && Math.abs(b.box.w - a.box.w) < 2.5 && Math.abs(b.box.y - bottom(last.box)) <= 2.5);
      if (!next) break;
      chain.push(next);
    }
    if (chain.length < 2) continue;
    const top = chain[0].box.y, bot = bottom(chain[chain.length - 1].box);
    // Beside a printed label, or in a row of cells, they are table cells.
    if (textWords.some(w => right(w.box) <= a.box.x + 1 && a.box.x - right(w.box) < 150 && w.box.y + w.box.h / 2 > top && w.box.y + w.box.h / 2 < bot)) continue;
    if (chain.some(c => larger.some(o => Math.abs(o.box.y - (c.cell ?? c.box).y) < 1.5 && Math.abs(o.box.h - (c.cell ?? c.box).h) < 1.5 && Math.abs(o.box.x - (c.cell ?? c.box).x) > 2 && o.px >= 0.85 && !textWords.some(w => w.box.x + w.box.w / 2 > o.box.x && w.box.x + w.box.w / 2 < right(o.box) && w.box.y + w.box.h / 2 > o.box.y && w.box.y + w.box.h / 2 < bottom(o.box)) && Math.abs(o.box.x - (c.cell ?? c.box).x) < 400 && (o.box.x + o.box.w <= (c.cell ?? c.box).x + 1 || o.box.x >= right(c.cell ?? c.box) - 1)))) continue;
    // The rows sit inside one drawn frame (a stroked box, or four rules that meet as a box) the size of all of them together.
    const x0 = a.box.x, x1 = right(a.box);
    const framed = vec.rects.some(r => r.stroked && Math.abs(r.x - x0) < 2.5 && Math.abs(r.x + r.w - x1) < 2.5 && Math.abs(r.y - top) < 2.5 && Math.abs(r.y + r.h - bot) < 2.5) ||
      (vec.rules.some(r => r.dir === 'h' && Math.abs(r.at - top) < 2 && r.from < x0 + 2 && r.to > x1 - 2) && vec.rules.some(r => r.dir === 'h' && Math.abs(r.at - bot) < 2 && r.from < x0 + 2 && r.to > x1 - 2) &&
        vec.rules.some(r => r.dir === 'v' && Math.abs(r.at - x0) < 2.5 && r.from < top + 2 && r.to > bot - 2) && vec.rules.some(r => r.dir === 'v' && Math.abs(r.at - x1) < 2.5 && r.from < top + 2 && r.to > bot - 2));
    if (!framed) continue;
    chain.forEach(c => used.add(c));
    const merged: DetectedField = { ...chain[0], box: { x: a.box.x, y: top, w: a.box.w, h: bot - top }, cell: { x: a.box.x, y: top, w: a.box.w, h: bot - top }, multiline: true, confidence: 0.8 };
    out.splice(out.indexOf(chain[0]), 1, merged);
    for (const c of chain.slice(1)) out.splice(out.indexOf(c), 1);
    empties.delete(chain[0]);
  }
}

/** True when a sentence (five words or more) ends just above the rule and nothing is printed just under it. */
function sentenceAbove(r: Rule, textWords: Word[]): boolean {
  const near = (w: Word) => w.box.x < r.to && w.box.x + w.box.w > r.from;
  if (textWords.some(w => near(w) && w.box.y >= r.at - 0.5 && w.box.y <= r.at + 12)) return false;
  const above = textWords.filter(w => near(w) && bottom(w.box) <= r.at - 2 && bottom(w.box) >= r.at - 26);
  if (!above.length) return false;
  const lowest = Math.max(...above.map(w => bottom(w.box)));
  const row = above.filter(w => bottom(w.box) >= lowest - 3);
  return row.length >= 3 && above.length >= 5;
}

/**
 * A column of cells that each hold one printed line (the names of items in a table), with only the leftover space at
 * the right of the print, is data that came printed: nothing to fill in there.
 */
function dropPrintedColumns(out: DetectedField[], printedIn: Map<DetectedField, Word[]>): void {
  const cells = out.filter(f => printedIn.has(f) && f.cell && f.source === 'cell');
  const drop = new Set<DetectedField>();
  for (const a of cells) {
    if (drop.has(a)) continue;
    const col = cells.filter(f => Math.abs(f.cell!.x - a.cell!.x) < 1.5 && Math.abs(f.cell!.w - a.cell!.w) < 1.5);
    if (col.length < 3) continue;
    col.sort((p, q) => p.cell!.y - q.cell!.y);
    // touching, one printed line each, print starting at the same left edge, slot to the right of the print
    const ok = col.every((f, i) => {
      const words = printedIn.get(f)!;
      const left = Math.min(...words.map(w => w.box.x));
      const rightMost = Math.max(...words.map(w => right(w.box)));
      const oneLine = toRows(words.map(w => w.box)).length === 1;
      const touching = i === 0 || Math.abs(f.cell!.y - bottom(col[i - 1].cell!)) <= 2.5;
      return oneLine && touching && left - f.cell!.x < 0.4 * f.cell!.w && f.box.x >= rightMost - 0.5;
    });
    if (ok) col.forEach(f => drop.add(f));
  }
  for (let i = out.length - 1; i >= 0; i--) if (drop.has(out[i])) out.splice(i, 1);
}

/** Open-ended ruled lines stacked at an even spacing with nothing printed between them: one writing area each. */
function ruledStacks(vec: PageVectors, textWords: Word[], page: number, each = false): { field: DetectedField; rules: Rule[] }[] {
  const thin = vec.rules.filter(r => r.dir === 'h' && r.width < 1 && r.to - r.from >= 40).sort((a, b) => a.at - b.at);
  const vs = vec.rules.filter(r => r.dir === 'v');
  const closedEnd = (r: Rule) => vs.some(v => (Math.abs(v.at - r.from) < 2.5 || Math.abs(v.at - r.to) < 2.5) && v.from < r.at + 2 && v.to > r.at - 2 && v.to - v.from > 6);
  const used = new Set<Rule>();
  const res: { field: DetectedField; rules: Rule[] }[] = [];
  if (each) {
    // Rows of one or more rule pieces at one height (a line split by a gap); rows at an even pitch with one extent are a stack.
    const rows: { at: number; from: number; to: number; segs: Rule[] }[] = [];
    for (const r of thin) {
      if (closedEnd(r)) continue;
      const row = rows.find(o => Math.abs(o.at - r.at) < 1.2);
      if (row) { row.segs.push(r); row.from = Math.min(row.from, r.from); row.to = Math.max(row.to, r.to); } else rows.push({ at: r.at, from: r.from, to: r.to, segs: [r] });
    }
    rows.sort((p, q) => p.at - q.at);
    const done = new Set<typeof rows[number]>();
    for (const a of rows) {
      if (done.has(a)) continue;
      const chain = [a];
      for (;;) {
        const last = chain[chain.length - 1];
        const spacing = chain.length > 1 ? last.at - chain[chain.length - 2].at : undefined;
        const next = rows.find(o => !done.has(o) && !chain.includes(o) && Math.abs(o.from - a.from) <= 2.5 && Math.abs(o.to - a.to) <= (o.segs.length > 1 || chain.some(c => c.segs.length > 1) ? 30 : 2.5) && o.at - last.at >= 12 && o.at - last.at <= 40 && (spacing === undefined || Math.abs(o.at - last.at - spacing) <= 2.5));
        if (!next) break;
        chain.push(next);
      }
      if (chain.length < 2) continue;
      const first = chain[0], lastR = chain[chain.length - 1];
      if (textWords.some(w => w.box.x + w.box.w / 2 > a.from && w.box.x + w.box.w / 2 < a.to && w.box.y + w.box.h / 2 > first.at + 0.5 && w.box.y + w.box.h / 2 < lastR.at - 0.5)) continue;
      if (chain.some(r => textWords.some(w => bottom(w.box) >= r.at - 3 && bottom(w.box) <= r.at + 5 && w.box.y + w.box.h / 2 < r.at && (right(w.box) <= r.from + 3 || w.box.x >= r.to - 3)))) continue;
      chain.forEach(r => done.add(r));
      const gid = `stack-${page}-${Math.round(first.at)}`;
      let ln = 0;
      for (const r of chain) for (const sg of r.segs.sort((p, q) => p.from - q.from)) { used.add(sg); res.push({ field: { kind: 'text', page, box: { x: sg.from + 0.5, y: sg.at - 13, w: sg.to - sg.from - 1, h: 12.5 }, name: '', label: '', source: 'underline', confidence: 0.7, group: gid, line: ++ln }, rules: [sg] }); }
    }
    return res;
  }
  for (const a of thin) {
    if (used.has(a) || closedEnd(a)) continue;
    const chain = [a];
    for (;;) {
      const last = chain[chain.length - 1];
      const spacing = chain.length > 1 ? last.at - chain[chain.length - 2].at : undefined;
      const next = thin.find(o => !used.has(o) && !chain.includes(o) && !closedEnd(o) && Math.abs(o.from - a.from) <= 2.5 && Math.abs(o.to - a.to) <= 2.5 && o.at - last.at >= 12 && o.at - last.at <= 40 && (spacing === undefined || Math.abs(o.at - last.at - spacing) <= 2.5));
      if (!next) break;
      chain.push(next);
    }
    if (chain.length < 2) continue;
    const first = chain[0], lastR = chain[chain.length - 1];
    const x0 = Math.min(...chain.map(r => r.from)), x1 = Math.max(...chain.map(r => r.to));
    if (textWords.some(w => w.box.x + w.box.w / 2 > x0 && w.box.x + w.box.w / 2 < x1 && w.box.y + w.box.h / 2 > first.at + 0.5 && w.box.y + w.box.h / 2 < lastR.at - 0.5)) continue;
    // A printed label on the same row, before or after a line, makes it a row of a form, not a writing area.
    if (chain.some(r => textWords.some(w => bottom(w.box) >= r.at - 3 && bottom(w.box) <= r.at + 5 && w.box.y + w.box.h / 2 < r.at && (right(w.box) <= r.from + 3 || w.box.x >= r.to - 3)))) continue;
    chain.forEach(r => used.add(r));
    if (each && x1 - x0 >= 300) {
      for (const r of chain) res.push({ field: { kind: 'text', page, box: { x: r.from + 0.5, y: r.at - 13, w: r.to - r.from - 1, h: 12.5 }, name: '', label: '', source: 'underline', confidence: 0.7 }, rules: [r] });
      continue;
    }
    const top = first.at - 15, bot = lastR.at + 1;
    res.push({ field: { kind: 'text', page, box: { x: x0, y: top, w: x1 - x0, h: bot - top }, name: '', label: '', multiline: true, source: 'underline', confidence: 0.7 }, rules: chain });
  }
  return res;
}

/** Fitted guess (off by default): empty cells two lines tall, in a grid of at least three rows and three columns, take a one-line field on their bottom line. */
function gridEntryLines(out: DetectedField[], empties: Set<DetectedField>): void {
  const cells = out.filter(f => empties.has(f) && f.source === 'cell' && f.cell && f.box.h >= 21 && f.box.h <= 28);
  for (const f of cells) {
    const c = f.cell!;
    const sameRow = cells.filter(o => o !== f && Math.abs(o.cell!.y - c.y) < 1.5 && Math.abs(o.cell!.h - c.h) < 1.5).length;
    const sameCol = cells.filter(o => o !== f && Math.abs(o.cell!.x - c.x) < 1.5 && Math.abs(o.cell!.w - c.w) < 1.5).length;
    if (sameRow >= 2 && sameCol >= 2) f.box = { x: f.box.x, y: bottom(f.box) - 12, w: f.box.w, h: 12 };
  }
}

/**
 * Pieces of one write-on line that sit on one baseline (a ruled piece in a picture, a vector segment, a typed underscore tail)
 * with only a small gap between them are one field when they come from different sources (a line split into two drawn pieces stays two fields), from the first piece to the last. Printed text on the line splits them.
 */
function joinCollinear(out: DetectedField[], textWords: Word[]): void {
  const base = (f: DetectedField) => bottom(f.box);
  const pieces = out.filter(f => f.kind === 'text' && !f.group && !f.multiline && (f.source === 'underline' || f.source === 'blank') && f.box.h <= 20).sort((a, b) => a.box.x - b.box.x);
  const used = new Set<DetectedField>();
  for (const a of pieces) {
    if (used.has(a)) continue;
    const chain = [a];
    for (;;) {
      const last = chain[chain.length - 1];
      const gapTo = (o: DetectedField) => o.box.x - right(last.box);
      const next = pieces.find(o => o !== last && !used.has(o) && !chain.includes(o) && (o.source !== last.source) && Math.abs(base(o) - base(last)) <= 4 && o.box.x >= last.box.x - 1 && gapTo(o) <= 30 &&
        !textWords.some(w => right(w.box) > right(last.box) - 1 && w.box.x < o.box.x + 1 && w.box.y + w.box.h / 2 > Math.min(last.box.y, o.box.y) - 2 && w.box.y + w.box.h / 2 < Math.max(base(last), base(o)) + 2));
      if (!next) break;
      chain.push(next);
    }
    if (chain.length < 2) continue;
    chain.forEach(c => used.add(c));
    const x0 = chain[0].box.x, x1 = Math.max(...chain.map(c => right(c.box)));
    const typed = chain.find(c => c.source === 'blank') ?? chain[chain.length - 1];
    out.splice(out.indexOf(chain[0]), 1, { ...chain[0], box: { x: x0, y: typed.box.y, w: x1 - x0, h: typed.box.h }, confidence: Math.max(...chain.map(c => c.confidence)) });
    for (const c of chain.slice(1)) out.splice(out.indexOf(c), 1);
  }
}

/** A date written as parts separated by slashes (three short boxes or lines) is one field. */
function mergeSlashDates(out: DetectedField[], words: Word[]): void {
  const slashes = words.filter(w => /^[/\u2013-]$/.test(w.text));
  if (!slashes.length) return;
  const parts = out.filter(f => ((f.kind === 'text' && f.source !== 'blank') || (f.kind === 'checkbox' && f.source === 'tick' && f.box.w >= 13)) && f.box.w <= 80 && f.box.h <= 20).sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
  const used = new Set<DetectedField>();
  for (const a of parts) {
    if (used.has(a)) continue;
    const chain = [a];
    for (;;) {
      const last = chain[chain.length - 1];
      const next = parts.find(b => !used.has(b) && !chain.includes(b) && Math.abs(b.box.y + b.box.h / 2 - (last.box.y + last.box.h / 2)) < 4 && b.box.x - right(last.box) > 1 && b.box.x - right(last.box) < 36 &&
        slashes.some(sl => sl.box.x + sl.box.w / 2 > right(last.box) - 1 && sl.box.x + sl.box.w / 2 < b.box.x + 1 && Math.abs(sl.box.y + sl.box.h / 2 - (last.box.y + last.box.h / 2)) < 9));
      if (!next) break;
      chain.push(next);
    }
    if (chain.length < 2) continue;
    chain.forEach(c => used.add(c));
    const x0 = Math.min(...chain.map(c => c.box.x)), x1 = Math.max(...chain.map(c => right(c.box)));
    const y0 = Math.min(...chain.map(c => c.box.y)), y1 = Math.max(...chain.map(c => bottom(c.box)));
    out.splice(out.indexOf(chain[0]), 1, { ...chain[0], kind: 'text', source: chain[0].source === 'tick' ? 'cell' : chain[0].source, box: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, confidence: 0.85 });
    for (const c of chain.slice(1)) out.splice(out.indexOf(c), 1);
  }
}

/** Fitted guess (off by default): an empty cell next to a heading, directly over a bigger answer area, is part of the heading row. */
function dropHeadingRows(out: DetectedField[], empties: Set<DetectedField>, textWords: Word[]): void {
  for (let i = out.length - 1; i >= 0; i--) {
    const a = out[i];
    const c = a.cell ?? a.box;
    if (a.kind !== 'text' || a.source !== 'cell' || !textWords.some(w => right(w.box) <= c.x + 1 && c.x - right(w.box) < 4 && w.box.y + w.box.h / 2 > c.y && w.box.y + w.box.h / 2 < bottom(c))) continue;
    if (out.some(o => o !== a && o.multiline && Math.abs(o.box.y - bottom(c)) < 3 && Math.abs(right(o.box) - right(c)) < 3 && o.box.h > c.h * 1.5)) out.splice(i, 1);
  }
}

/** Drops slots that overlap a stronger one, so no two widgets touch. */
export function resolveOverlaps(fields: DetectedField[], tolerance = 0.5): DetectedField[] {
  const rank: Record<FieldKind, number> = { checkbox: 3, comb: 2, text: 1 };
  const shrink = (b: Box): Box => ({ x: b.x + tolerance, y: b.y + tolerance, w: b.w - 2 * tolerance, h: b.h - 2 * tolerance });
  const order = [...fields].sort((a, b) => b.confidence - a.confidence || rank[b.kind] - rank[a.kind] || area(a.box) - area(b.box));
  const kept: DetectedField[] = [];
  for (const f of order) {
    const mine = shrink(f.box);
    if (kept.some(k => intersection(shrink(k.box), mine) > 0)) continue;
    kept.push(f);
  }
  return kept.sort((a, b) => a.page - b.page || a.box.y - b.box.y || a.box.x - b.box.x);
}

// --- Labels -------------------------------------------------------------

const wordsInReadingOrder = (ws: Word[]) => [...ws].sort((a, b) => Math.round(a.box.y / 4) - Math.round(b.box.y / 4) || a.box.x - b.box.x);

/** The printed words that say what a slot is for: inside its cell above it, to its left, or just above it. */
export function labelFor(f: DetectedField, words: Word[]): string {
  const b = f.box;
  const join = (ws: Word[]) => wordsInReadingOrder(ws).map(w => w.text).join(' ');
  const overlapsX = (w: Word) => w.box.x < right(b) + 1 && w.box.x + w.box.w > b.x - 1;
  if (f.kind === 'checkbox') {
    const row = words.filter(w => w.box.x >= right(b) - 1 && w.box.x - right(b) < 40 && Math.abs(w.box.y + w.box.h / 2 - (b.y + b.h / 2)) < 7);
    if (row.length) {
      const ordered = [...row].sort((p, q) => p.box.x - q.box.x);
      const picked: Word[] = [];
      let edge = right(b);
      for (const w of ordered) {
        if (w.box.x - edge > 14 && picked.length) break;
        if (picked.length >= 7) break;
        picked.push(w); edge = right(w.box);
      }
      return join(picked);
    }
    const left = words.filter(w => right(w.box) <= b.x + 1 && b.x - right(w.box) < 60 && Math.abs(w.box.y + w.box.h / 2 - (b.y + b.h / 2)) < 7);
    if (left.length) return join(left.slice(-5));
  }
  // Inside the cell, above the slot.
  const cell = f.cell;
  if (cell) {
    const inCell = words.filter(w => w.box.y + w.box.h / 2 <= b.y + 1 && w.box.y >= cell.y - 1 && overlapsX(w) && w.box.x >= cell.x - 1 && right(w.box) <= right(cell) + 1);
    if (inCell.length) return join(inCell.slice(0, 12));
  }
  // Just above the slot.
  const above = words.filter(w => bottom(w.box) <= b.y + 1.5 && bottom(w.box) >= b.y - 14 && overlapsX(w));
  if (above.length) {
    const nearest = Math.max(...above.map(w => bottom(w.box)));
    return join(above.filter(w => bottom(w.box) >= nearest - 3).slice(0, 12));
  }
  // To the left on the same row.
  const rowWords = words.filter(w => right(w.box) <= b.x + 1.5 && b.x - right(w.box) < 260 && Math.abs(w.box.y + w.box.h / 2 - (b.y + b.h / 2)) < Math.max(5, b.h / 2));
  if (rowWords.length) {
    const ordered = [...rowWords].sort((p, q) => q.box.x - p.box.x);
    const picked: Word[] = [];
    let edge = b.x;
    for (const w of ordered) {
      if (edge - right(w.box) > 22 && picked.length) break;
      picked.push(w); edge = w.box.x;
    }
    const tokens = picked.reverse().filter(w => !/^[.\u2022\u00b7$_]+$/.test(w.text));
    const lineNo = [...tokens].reverse().find(w => LINE_NO.test(w.text));
    const text = tokens.filter(w => w !== lineNo).slice(0, 8).map(w => w.text).join(' ');
    return [lineNo?.text, text].filter(Boolean).join(' ');
  }
  return '';
}
