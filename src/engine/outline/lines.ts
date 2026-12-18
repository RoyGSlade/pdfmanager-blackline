/**
 * Turns a page's words into text lines with the measurements heading, flow and
 * index code needs: height or font size, bold/italic, column-aware splitting.
 */
import { groupWordsIntoLines, unionBox, type Box, type Line, type Word } from '../doc/model';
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
  /** Type size: font size for born-digital text, median word-box height for OCR (steadier than `height`, which one tall letter inflates). */
  size: number;
  /** Mean OCR confidence (100 for the text layer). */
  confidence: number;
  /** Baseline of the main (tallest) words, points. */
  baseline: number;
}

const median = (xs: number[]): number => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
export { median };

/** Style (size, bold, italic) of one word from the page's text-item runs. */
export function styleOf(page: StructurePage, w: Word): { size: number; bold: boolean; italic: boolean } | undefined {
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
  // Born-digital text keeps every symbol (math); OCR drops stray marks that carry no letter, digit or math sign.
  let words = page.words.filter(w => page.kind === 'digital' || /[\p{L}\p{N}=+<>±×÷∑∫√≤≥≈()\[\]]/u.test(w.text));
  if (!words.length) return [];
  // Ornament and speck noise is many tiny low-confidence "words"; the typical size is that of the words read with confidence.
  const sure = words.filter(w => w.confidence >= 60);
  const typical = median((page.kind === 'scan' && sure.length >= 5 ? sure : words).map(w => w.box.h));
  if (page.kind === 'scan') words = words.filter(w => w.box.h >= typical * 0.45 && w.box.h <= typical * 4 && w.confidence >= 20);
  const rows = page.kind === 'digital' ? groupDigitalWords(words) : groupWordsIntoLines(words);
  const out: StructLine[] = [];
  rows.forEach((row, rowIndex) => {
    const rowHeight = Math.max(...row.words.map(w => w.box.h));
    // Split at gaps wider than about 1.25 line heights so columns and leader lines do not merge into one line.
    const segments: Word[][] = [[row.words[0]]];
    for (let i = 1; i < row.words.length; i++) {
      const prev = row.words[i - 1];
      const gap = row.words[i].box.x - (prev.box.x + prev.box.w);
      if (gap > Math.max(rowHeight * 1.25, 10)) segments.push([row.words[i]]); else segments[segments.length - 1].push(row.words[i]);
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
        size: known.length ? height : median(seg.map(w => w.box.h)),
        bold: known.length ? known.filter(s => s.bold).length / seg.length : 0,
        italic: known.length ? known.filter(s => s.italic).length / seg.length : 0,
        row: rowIndex,
        confidence: seg.reduce((s, w) => s + w.confidence, 0) / seg.length,
        baseline: mainBaseline(seg),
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

/** The baseline most of the line's characters share (sub/superscripts sit off it). */
export function mainBaseline(words: readonly Word[]): number {
  const tally = new Map<number, { chars: number; sum: number; n: number }>();
  for (const w of words) {
    const k = Math.round(w.baseline);
    const t = tally.get(k) ?? { chars: 0, sum: 0, n: 0 };
    t.chars += w.text.length; t.sum += w.baseline; t.n++;
    tally.set(k, t);
  }
  const best = [...tally.entries()].sort((a, b) => b[1].chars - a[1].chars || a[0] - b[0])[0][1];
  return best.sum / best.n;
}

/**
 * Rows for born-digital words. Full-size words are grouped by shared baseline;
 * then smaller words (subscripts, superscripts, footnote marks) join the nearby
 * row they sit beside, so mathematics stays on one line.
 */
export function groupDigitalWords(words: readonly Word[]): Line[] {
  if (!words.length) return [];
  const medH = median(words.map(w => w.box.h));
  type G = { words: Word[]; baseline: number; mainH: number };
  const groups: G[] = [];
  const big = words.filter(w => w.box.h >= medH * 0.95).sort((a, b) => a.baseline - b.baseline || a.box.x - b.box.x);
  const small = words.filter(w => w.box.h < medH * 0.95);
  for (const w of big) {
    const g = groups.slice(-8).reverse().find(gr => Math.abs(gr.baseline - w.baseline) <= Math.max(1.5, 0.3 * Math.min(gr.mainH, w.box.h)));
    if (g) { g.words.push(w); g.mainH = Math.max(g.mainH, w.box.h); g.baseline = (g.baseline * (g.words.length - 1) + w.baseline) / g.words.length; }
    else groups.push({ words: [w], baseline: w.baseline, mainH: w.box.h });
  }
  const orphans: Word[] = [];
  for (const w of small.sort((a, b) => a.baseline - b.baseline || a.box.x - b.box.x)) {
    let best: G | undefined;
    let bestScore = Infinity;
    for (const g of groups) {
      const dy = Math.abs(g.baseline - w.baseline);
      if (dy > g.mainH * 0.8) continue;
      // Horizontal gap to the nearest word of the row.
      let gap = Infinity;
      for (const o of g.words) gap = Math.min(gap, Math.max(0, w.box.x - (o.box.x + o.box.w), o.box.x - (w.box.x + w.box.w)));
      if (gap > g.mainH * 1.6) continue;
      const score = dy + gap * 0.25;
      if (score < bestScore) { bestScore = score; best = g; }
    }
    if (best) best.words.push(w); else orphans.push(w);
  }
  // Small words with no row beside them (footnotes, captions in a smaller font) form their own rows by baseline.
  for (const w of orphans) {
    const g = groups.slice(-8).reverse().find(gr => Math.abs(gr.baseline - w.baseline) <= Math.max(1.5, 0.3 * Math.min(gr.mainH, w.box.h)));
    if (g) g.words.push(w); else groups.push({ words: [w], baseline: w.baseline, mainH: w.box.h });
  }
  return groups.map(g => {
    const ws = [...g.words].sort((a, b) => a.box.x - b.box.x);
    const box = unionBox(ws.map(w => w.box));
    return { words: ws, box, text: ws.map(w => w.text).join(' '), baseline: mainBaseline(ws) };
  }).sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
}

/** x of the vertical gutter if the page has two text columns, else undefined. */
export function findGutter(lines: readonly StructLine[], page: { width: number }): number | undefined {
  const real = lines.filter(l => l.words.length >= 2);
  if (real.length < 12) return undefined;
  let best: { x: number; crossing: number } | undefined;
  for (let x = page.width * 0.38; x <= page.width * 0.62; x += 2) {
    const crossing = real.filter(l => l.box.x < x - 3 && l.box.x + l.box.w > x + 3).length;
    if (!best || crossing < best.crossing) best = { x, crossing };
  }
  if (!best) return undefined;
  const leftN = real.filter(l => l.box.x + l.box.w / 2 < best!.x).length;
  const rightN = real.filter(l => l.box.x + l.box.w / 2 >= best!.x).length;
  // Both sides need real text, and the gutter must be mostly clear of lines.
  const wide = real.filter(l => l.box.w > page.width * 0.2);
  if (best.crossing <= real.length * 0.12 && leftN >= 6 && rightN >= 6 && wide.length >= 6) return best.x;
  return undefined;
}

