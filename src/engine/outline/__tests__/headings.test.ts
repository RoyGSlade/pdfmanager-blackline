import { describe, expect, it } from 'vitest';
import type { Word } from '../../doc/model';
import { detectHeadings, trimNoise } from '../headings';
import { buildLines } from '../lines';
import { buildToc, fallbackTitle } from '../toc';
import { lineWords, makePage, word } from './fixtures';
import type { StructurePage } from '../types';

/** A scanned page: OCR words, no styles. */
const scan = (n: number, words: Word[], width = 500, height = 560): StructurePage => ({
  ...makePage(n, words.map(w => ({ ...w, source: 'ocr' as const })), { width, height }), kind: 'scan', hasTextLayer: false, ocrMeanConfidence: 95,
});
const TAIL = 'alpha beta gamma delta epsilon zeta eta theta iota';
const body = (x: number, y: number, n: number, pitch = 8, h = 6.6) => Array.from({ length: n }, (_, i) => lineWords(`line${i} ${TAIL}`, x, y + i * pitch, h)).flat();

describe('heading detection on small scanned pages', () => {
  it('finds a heading in one column of a two-column spread, judging white space inside the column', () => {
    // Left column: body, gap, heading, gap, body. Right column: body lines at the same heights (so a y-ordered scan would never see a gap).
    const left = [...body(58, 60, 10), ...lineWords('Marvelous Growth of the Electrical Industry', 90, 150, 7.5), ...body(58, 168, 10)];
    const right = body(270, 60, 28);
    const pages = [scan(1, [...left, ...right]), scan(2, [...body(58, 60, 28), ...body(270, 60, 28)])];
    const found = detectHeadings(pages);
    expect(found.map(h => h.text)).toContain('Marvelous Growth of the Electrical Industry');
  });

  it('joins a title set over several centred lines and leaves the byline out', () => {
    const words = [
      ...lineWords('National Electrical Development', 140, 60, 10),
      ...lineWords('and', 210, 76, 7),
      ...lineWords('Its Effect Upon Utility Regulation', 125, 90, 10),
      ...lineWords('By', 240, 118, 7),
      ...lineWords('M. H. AYLESWORTH', 190, 134, 7),
      ...body(58, 190, 20),
    ];
    const found = detectHeadings([scan(1, words), scan(2, body(58, 60, 30))]);
    expect(found.map(h => h.text)).toContain('National Electrical Development and Its Effect Upon Utility Regulation');
    expect(found.some(h => /AYLESWORTH/.test(h.text))).toBe(false);
  });

  it('drops ornament noise at the ends of a heading line', () => {
    const ws = [word('Cl', 75, 90, 12, { conf: 30 }), ...lineWords('LIST OF GRADUATES.', 90, 90, 12), word('OY,', 235, 90, 12, { conf: 20 })];
    const [line] = buildLines(scan(1, ws));
    expect(trimNoise(line).text).toBe('LIST OF GRADUATES.');
  });

  it('keeps an introduction at the same level as the other plain sub-headings', () => {
    const pages = [1, 2, 3].map(n => scan(n, [
      ...body(58, 60, 8), ...lineWords(['Introduction of Alternating Current', 'Consolidation of Power Companies', 'Formation of Holding Companies'][n - 1], 150, 135, 7), ...body(58, 153, 14),
    ]));
    const levels = detectHeadings(pages).map(h => h.level);
    expect(levels.length).toBe(3);
    expect(new Set(levels).size).toBe(1);
  });
});

/** A line of words centred on x = cx. */
const centredLine = (text: string, cx: number, y: number, h: number) => {
  const toks = text.split(' ');
  const width = toks.reduce((a, t) => a + t.length * h * 0.5, 0) + (toks.length - 1) * h * 0.3;
  return lineWords(text, cx - width / 2, y, h);
};

describe('round 4 heading rules', () => {
  it('stacks a cover title across specks and ornament noise between its lines', () => {
    const words = [
      ...centredLine('GRADUATION', 250, 60, 20),
      word('Gu', 250, 112, 8, { conf: 55 }),
      ...centredLine('HENRY WILSON SCHOOL,', 250, 130, 12),
      word('Fue', 250, 160, 6, { conf: 37 }),
      ...centredLine('NATICK,', 250, 175, 8),
      ...body(58, 300, 6),
    ];
    const found = detectHeadings([scan(1, words), scan(2, body(58, 60, 30))]);
    expect(found.some(h => /GRADUATION HENRY WILSON SCHOOL, NATICK,/.test(h.text))).toBe(true);
  });

  it('takes a display line badly read on one page from the same heading read well on another', () => {
    const ornate = [word('PROGRATTIE.', 100, 30, 19, { conf: 33 }), word('[5+', 200, 30, 17, { conf: 20 })];
    const pages = [
      scan(1, [...ornate, ...body(58, 100, 20)]),
      scan(2, [...lineWords('PROGRAMME.', 100, 30, 12), ...body(58, 100, 20)]),
    ];
    const found = detectHeadings(pages).filter(h => h.text === 'PROGRAMME.');
    expect(found.map(h => h.page).sort()).toEqual([1, 2]);
  });

  it('does not rewrite an unrelated low-confidence line', () => {
    const pages = [
      scan(1, [word('QZXKWVJPL', 100, 30, 12, { conf: 33 }), ...body(58, 100, 20)]),
      scan(2, [...lineWords('PROGRAMME.', 100, 30, 12), ...body(58, 100, 20)]),
    ];
    expect(detectHeadings(pages).some(h => h.page === 1 && /PROGRAMME/.test(h.text))).toBe(false);
  });

  it('joins a centred line ending in a comma with the heading directly under it', () => {
    const words = [
      ...centredLine('United States Department of Agriculture,', 250, 60, 14),
      ...centredLine('BUREAU OF ENTOMOLOGY.', 250, 82, 8),
      ...body(58, 200, 20),
    ];
    const found = detectHeadings([scan(1, words), scan(2, body(58, 60, 30))]);
    expect(found.some(h => h.text.startsWith('United States Department of Agriculture, BUREAU OF ENTOMOLOGY'))).toBe(true);
  });
});

describe('fallback title', () => {
  it('takes the stacked letterhead lines at the top of the first page when nothing else is a heading', () => {
    const words = [...lineWords('Mint of the United States', 100, 40, 30), ...lineWords('MELTING AND REFINING DEPARTMENT', 140, 84, 14), ...body(58, 300, 6, 20, 14)];
    const page = scan(1, words, 562, 892);
    const t = fallbackTitle([page]);
    expect(t?.text).toContain('Mint of the United States');
    expect(t?.text).toContain('REFINING DEPARTMENT');
    const toc = buildToc([page]);
    expect(toc.fallback === true || toc.headings.length > 0).toBe(true);
  });
});
