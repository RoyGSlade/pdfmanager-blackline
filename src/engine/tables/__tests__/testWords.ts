import type { Word } from '../../doc/model';

/** Builds words from rows of [text, x] pairs: row i sits at y0 + i * pitch. Word width = 5.2 pt per character. */
export function wordsFromRows(rows: Array<Array<[string, number]>>, opts: { y0?: number; pitch?: number; h?: number; source?: Word['source'] } = {}): Word[] {
  const { y0 = 100, pitch = 12, h = 9, source = 'textLayer' } = opts;
  const words: Word[] = [];
  rows.forEach((row, i) => {
    for (const [text, x] of row) {
      for (const part of text.split(' ')) void part;
      // each token separated by a single space inside a cell becomes its own word
      let cx = x;
      for (const token of text.split(' ')) {
        const w = token.length * 5.2;
        words.push({ text: token, box: { x: cx, y: y0 + i * pitch, w, h }, confidence: 100, baseline: y0 + i * pitch + h * 0.8, source });
        cx += w + 3;
      }
    }
  });
  return words;
}
