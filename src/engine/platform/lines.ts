import type { RawOcrLine } from './types';

/** Shared by browser and node implementations. */
export function flattenLines(blocks: import('tesseract.js').Block[] | null | undefined): RawOcrLine[] {
  return (blocks ?? []).flatMap(b => b.paragraphs).flatMap(p => p.lines).map(line => ({
    words: line.words
      .filter(w => w.text.trim())
      .map(w => ({ text: w.text.trim(), x0: w.bbox.x0, y0: w.bbox.y0, x1: w.bbox.x1, y1: w.bbox.y1, confidence: w.confidence })),
    baseline: line.baseline && (line.baseline.x1 !== 0 || line.baseline.y1 !== 0 || line.baseline.y0 !== 0)
      ? { x0: line.baseline.x0, y0: line.baseline.y0, x1: line.baseline.x1, y1: line.baseline.y1 }
      : undefined,
  })).filter(l => l.words.length > 0);
}
