/** Synthetic word layouts for layout tests: columns of "text" with known geometry. */
import type { Word } from '../../doc/model';

const SAMPLE = 'the quick brown fox jumps over the lazy dog while seven bright lamps glow above quiet hills and old rivers keep moving toward distant seas where small boats carry grain'.split(' ');

export interface ColumnSpec {
  x: number;
  y: number;
  width: number;
  /** Number of text lines. */
  lines: number;
  /** Word height in points (type size). Default 8. */
  h?: number;
  /** Line pitch in points. Default h * 1.35. */
  pitch?: number;
  /** Indent first line of each paragraph of this many lines (0 = none). */
  paragraphEvery?: number;
  /** Text to cycle through; default sample words. */
  words?: string[];
  /** Start offset into the word list, so columns read differently. */
  offset?: number;
  /** Center lines (for titles). */
  centered?: boolean;
  /** Use the word list exactly once per line instead of filling the line (titles, labels). */
  once?: boolean;
}

export function makeColumn(spec: ColumnSpec): Word[] {
  const h = spec.h ?? 8;
  const pitch = spec.pitch ?? h * 1.35;
  const list = spec.words ?? SAMPLE;
  const charW = h * 0.5;
  const space = h * 0.28;
  const out: Word[] = [];
  let k = spec.offset ?? 0;
  for (let line = 0; line < spec.lines; line++) {
    const y = spec.y + line * pitch;
    const indent = spec.paragraphEvery && line % spec.paragraphEvery === 0 ? h * 1.5 : 0;
    // collect words until the line is full
    const row: string[] = [];
    let width = indent;
    for (;;) {
      const w = list[k % list.length];
      const wWidth = w.length * charW;
      if (spec.once && row.length >= list.length) break;
      if (row.length && width + space + wWidth > spec.width) break;
      row.push(w);
      width += (row.length > 1 ? space : 0) + wWidth;
      k++;
    }
    // justify: stretch spaces so the line fills the column
    const gaps = Math.max(1, row.length - 1);
    const total = row.reduce((s, w) => s + w.length * charW, 0);
    const gap = spec.centered ? space : (spec.width - indent - total) / gaps;
    let x = spec.x + indent + (spec.centered ? (spec.width - indent - (total + gap * gaps)) / 2 : 0);
    for (const text of row) {
      const w = text.length * charW;
      out.push({ text, box: { x, y, w, h }, confidence: 100, baseline: y + h * 0.8, source: 'textLayer' });
      x += w + gap;
    }
  }
  return out;
}

export function wordsText(words: readonly Word[]): string {
  return words.map(w => w.text).join(' ');
}
