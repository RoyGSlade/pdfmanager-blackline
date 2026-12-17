/**
 * Turns a page's words into text lines with the measurements heading, flow and
 * index code needs: height or font size, bold/italic, column-aware splitting.
 */
import { groupWordsIntoLines, unionBox, type Box, type Word } from '../doc/model';
import type { StructurePage } from './types';

export interface StructLine {
  /** Words left to right. */
  words: Word[];
  text: string;
  box: Box;
  /** Line height measure in points: font size for born-digital text, tallest word box for OCR. */
  height: number;
  /** Share of words in a bold font (born-digital only). */
  bold: number;
  /** Share of words in an italic font (born-digital only). */
  italic: number;
  /** Lines that share a visual row (columns, leader lines) have the same row number. */
  row: number;
  /** Mean OCR confidence (100 for the text layer). */
  confidence: number;
}

const median = (xs: number[]): number => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
export { median };

/** Style (size, bold, italic) of one word from the page's text-item runs. */
function styleOf(page: StructurePage, w: Word): { size: number; bold: boolean; italic: boolean } | undefined {
  const runs = page.styleRuns;
  if (!runs) return undefined;
  const cx = w.box.x + w.box.w / 2;
  const cy = w.box.y + w.box.h / 2;
  let best: (typeof runs)[number] | undefined;
  for (const r of runs) {
    if (cx >= r.box.x - 1 && cx <= r.box.x + r.box.w + 1 && cy >= r.box.y - 2 && cy <= r.box.y + r.box.h + 2) {
      if (!best || Math.abs(r.box.y + r.box.h / 2 - cy) < Math.abs(best.box.y + best.box.h / 2 - cy)) best = r;
    }
  }
  return best;
}

/** Lines of one page, top to bottom, with noise words dropped. Split at wide gaps so columns do not merge. */
export function buildLines(page: StructurePage): StructLine[] {
  let words = page.words.filter(w => /[\p{L}\p{N}]/u.test(w.text));
  if (!words.length) return [];
  const hs = words.map(w => w.box.h);
  const typical = median(hs);
  if (page.kind === 'scan') words = words.filter(w => w.box.h >= typical * 0.45 && w.box.h <= typical * 4 && w.confidence >= 20);
  const rows = groupWordsIntoLines(words);
  const out: StructLine[] = [];
  rows.forEach((row, rowIndex) => {
    const rowHeight = Math.max(...row.words.map(w => w.box.h));
    // Split at gaps wider than 2.4 line heights so columns and leader lines do not merge into one line.
    const segments: Word[][] = [[row.words[0]]];
    for (let i = 1; i < row.words.length; i++) {
      const prev = row.words[i - 1];
      const gap = row.words[i].box.x - (prev.box.x + prev.box.w);
      if (gap > rowHeight * 2.4 && gap > 14) segments.push([row.words[i]]); else segments[segments.length - 1].push(row.words[i]);
    }
    for (const seg of segments) {
      const styles = seg.map(w => styleOf(page, w));
      const known = styles.filter((s): s is NonNullable<typeof s> => !!s);
      const height = known.length ? median(known.map(s => s.size)) : Math.max(...seg.map(w => w.box.h));
      out.push({
        words: seg,
        text: seg.map(w => w.text).join(' '),
        box: unionBox(seg.map(w => w.box)),
        height,
        bold: known.length ? known.filter(s => s.bold).length / seg.length : 0,
        italic: known.length ? known.filter(s => s.italic).length / seg.length : 0,
        row: rowIndex,
        confidence: seg.reduce((s, w) => s + w.confidence, 0) / seg.length,
      });
    }
  });
  return out.sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
}

export function letters(text: string): string {
  return text.replace(/[^\p{L}]/gu, '');
}

/** Share of letters that are uppercase (0 when fewer than 3 letters). */
export function capsRatio(text: string): number {
  const l = letters(text);
  if (l.length < 3) return 0;
  const up = l.replace(/[^\p{Lu}]/gu, '').length;
  return up / l.length;
}

/** Lowercase letters only: the comparison key for running headers and fuzzy title matching. */
export function normKey(text: string): string {
  return letters(text).toLowerCase();
}

/** Dice similarity of letter bigrams, 0..1. */
export function similarity(a: string, b: string): number {
  const x = normKey(a), y = normKey(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.length < 2 || y.length < 2) return 0;
  const grams = (s: string) => { const m = new Map<string, number>(); for (let i = 0; i < s.length - 1; i++) { const g = s.slice(i, i + 2); m.set(g, (m.get(g) ?? 0) + 1); } return m; };
  const gx = grams(x), gy = grams(y);
  let inter = 0;
  for (const [g, n] of gx) inter += Math.min(n, gy.get(g) ?? 0);
  return (2 * inter) / (x.length - 1 + y.length - 1);
}
