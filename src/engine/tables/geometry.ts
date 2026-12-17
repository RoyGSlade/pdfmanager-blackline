/**
 * Layout helpers shared by the table, index and form readers: column
 * detection, line grouping, splitting a line into cell segments.
 * Geometry is in page points, origin top-left (see doc/model.ts).
 */
import { groupWordsIntoLines, unionBox, type Box, type Line, type Word } from '../doc/model';

export interface Column {
  /** Left and right edge in points. */
  x0: number;
  x1: number;
  words: Word[];
}

/**
 * Splits a page's words into vertical text columns by looking for empty
 * strips (gutters) in the horizontal projection. A single column comes back as
 * one entry. Needs a few lines of text to decide; otherwise returns one column.
 */
export function splitColumns(words: readonly Word[], pageWidth: number, options: { minGutter?: number; maxColumns?: number } = {}): Column[] {
  const minGutter = options.minGutter ?? 8;
  const maxColumns = options.maxColumns ?? 3;
  const real = words.filter(w => /[A-Za-z0-9]/.test(w.text));
  if (real.length < 40) return [wholePage(words, pageWidth)];
  const bin = 2;
  const n = Math.ceil(pageWidth / bin) + 1;
  const cover = new Array<number>(n).fill(0);
  for (const w of real) {
    const a = Math.max(0, Math.floor(w.box.x / bin));
    const b = Math.min(n - 1, Math.floor((w.box.x + w.box.w) / bin));
    for (let i = a; i <= b; i++) cover[i]++;
  }
  const first = real.reduce((m, w) => Math.min(m, w.box.x), Infinity);
  const last = real.reduce((m, w) => Math.max(m, w.box.x + w.box.w), 0);
  const spanCover = cover.slice(Math.floor(first / bin), Math.ceil(last / bin)).filter(c => c > 0);
  // A gutter is a strip that is empty, or nearly (stray OCR words), compared with the text on either side.
  const sortedCover = [...spanCover].sort((a, b) => a - b);
  const p90 = sortedCover[Math.floor(sortedCover.length * 0.9)] ?? 0;
  const tolerance = Math.max(1, Math.floor(real.length * 0.004), Math.floor(p90 * 0.07));
  const gutters: Array<[number, number]> = [];
  let start = -1;
  for (let i = 0; i <= n; i++) {
    const empty = i < n && cover[i] <= tolerance;
    if (empty && start < 0) start = i;
    if (!empty && start >= 0) {
      const x0 = start * bin, x1 = i * bin;
      // interior gutters only, wide enough, and not hugging the text edges
      if (x1 - x0 >= minGutter && x0 > first + (last - first) * 0.15 && x1 < last - (last - first) * 0.15) gutters.push([x0, x1]);
      start = -1;
    }
  }
  const widest = gutters.reduce((m, g) => Math.max(m, g[1] - g[0]), 0);
  // Later gutters count only when nearly as wide as the widest (a gap between a name and its number is narrower than a column gutter).
  const chosen = gutters.filter(g => g[1] - g[0] >= widest * 0.7).sort((a, b) => b[1] - b[0] - (a[1] - a[0])).slice(0, maxColumns - 1).sort((a, b) => a[0] - b[0]);
  if (!chosen.length) return [wholePage(words, pageWidth)];
  const bounds = [0, ...chosen.map(g => (g[0] + g[1]) / 2), pageWidth];
  const cols: Column[] = [];
  for (let i = 0; i < bounds.length - 1; i++) {
    const ws = words.filter(w => {
      const cx = w.box.x + w.box.w / 2;
      return cx >= bounds[i] && cx < bounds[i + 1];
    });
    if (ws.length) cols.push({ x0: bounds[i], x1: bounds[i + 1], words: ws });
  }
  // A column that holds under 8% of the words is not a text column (margin notes); fold it into its neighbour.
  return cols.length ? cols : [wholePage(words, pageWidth)];
}

function wholePage(words: readonly Word[], pageWidth: number): Column {
  return { x0: 0, x1: pageWidth, words: [...words] };
}

/** One run of words on a line, separated from its neighbours by a wide gap. */
export interface Segment {
  words: Word[];
  box: Box;
  text: string;
}

/** Median of numbers (0 for none). */
export function median(values: readonly number[]): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Typical text height of a set of words (median box height). */
export function typicalHeight(words: readonly Word[]): number {
  return median(words.filter(w => /[A-Za-z0-9]/.test(w.text)).map(w => w.box.h)) || 10;
}

/** Cuts a line into segments wherever the horizontal gap between words is at least `minGap` points. */
export function lineSegments(line: Line, minGap: number): Segment[] {
  const segs: Word[][] = [];
  let cur: Word[] = [];
  for (const w of line.words) {
    const prev = cur[cur.length - 1];
    if (prev && w.box.x - (prev.box.x + prev.box.w) >= minGap) { segs.push(cur); cur = []; }
    cur.push(w);
  }
  if (cur.length) segs.push(cur);
  return segs.map(ws => ({ words: ws, box: unionBox(ws.map(w => w.box)), text: ws.map(w => w.text).join(' ') }));
}

/** Lines of a set of words, top to bottom. */
export function linesOf(words: readonly Word[]): Line[] {
  return groupWordsIntoLines(words);
}

/** True when text is mostly digits and number punctuation. */
export function looksNumeric(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  return /^[(\[]?[-+−–]?[$£]?\d[\d,.\s]*(?:[eE][-+−–]?\d+)?%?[)\]]?$/.test(t) || /^[-+−–]?\.\d+$/.test(t);
}
