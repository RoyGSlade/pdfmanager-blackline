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
    const ws = [word('Cl', 75, 90, 12, { conf: 30 }), ...lineWords('LIST OF MEMBERS.', 90, 90, 12), word('OY,', 235, 90, 12, { conf: 20 })];
    const [line] = buildLines(scan(1, ws));
    expect(trimNoise(line).text).toBe('LIST OF MEMBERS.');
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
      ...centredLine('ANNIVERSARY', 250, 60, 20),
      word('Qx', 250, 112, 8, { conf: 55 }),
      ...centredLine('NORTHERN ACADEMY,', 250, 130, 12),
      word('Zv', 250, 160, 6, { conf: 37 }),
      ...centredLine('WESTBROOK,', 250, 175, 8),
      ...body(58, 300, 6),
    ];
    const found = detectHeadings([scan(1, words), scan(2, body(58, 60, 30))]);
    expect(found.some(h => /ANNIVERSARY NORTHERN ACADEMY, WESTBROOK,/.test(h.text))).toBe(true);
  });

  const heading = (n: number, text: string, conf: number, h = 12) => scan(n, [...lineWords(text, 80, 130 + n * 40, h).map(w => ({ ...w, confidence: conf })), ...body(58, 40, 8), ...body(58, 150 + n * 40 + 30, 10)]);
  const found = (pages: StructurePage[], page: number) => detectHeadings(pages).filter(h => h.page === page).map(h => h.text);

  it('takes a display line badly read on one page from the same heading read well on another', () => {
    const pages = [heading(1, 'ANNUAL SUMMAEY', 40), heading(2, 'ANNUAL SUMMARY', 95)];
    expect(found(pages, 1)).toEqual(['ANNUAL SUMMARY']);
  });

  it('does not rewrite a different heading that shares a word', () => {
    const pages = [heading(1, 'ANNUAL SHIPPING', 40), heading(2, 'ANNUAL SUMMARY', 95)];
    expect(found(pages, 1).some(t => /SUMMARY/.test(t))).toBe(false);
  });

  it('never turns one heading of a numbered series into its neighbour (roman numerals)', () => {
    const pages = [heading(1, 'CHAPTER VII', 95), heading(2, 'CHAPTER VIII', 45), heading(3, 'APPENDIX II', 95), heading(4, 'APPENDIX III', 45)];
    expect(found(pages, 2).some(t => /^CHAPTER VII(\s|$)/.test(t))).toBe(false);
    expect(found(pages, 4).some(t => /^APPENDIX II(\s|$)/.test(t))).toBe(false);
  });

  it('joins a centred line ending in a comma with the heading directly under it', () => {
    const words = [
      ...centredLine('Regional Council of Commerce,', 250, 60, 14),
      ...centredLine('TRADE OFFICE.', 250, 82, 8),
      ...body(58, 200, 20),
    ];
    const found = detectHeadings([scan(1, words), scan(2, body(58, 60, 30))]);
    expect(found.some(h => h.text.startsWith('Regional Council of Commerce, TRADE OFFICE'))).toBe(true);
  });
});

describe('run-in numbered headings', () => {
  it('finds "5. The supply section.-- Text ..." as a level-2 heading and leaves ordinary sentences alone', () => {
    const run = (text: string, y: number) => lineWords(text, 58, y, 6.6);
    const words = [...body(58, 60, 4), ...run('5. The supply section.\u2014This branch handles all of the stores', 100), ...body(58, 110, 6), ...run('In 1860 the committee met. It rose at noon and went home', 170)];
    const found = detectHeadings([scan(1, words), scan(2, body(58, 60, 30))]);
    const run5 = found.find(h => h.text === '5. The supply section.');
    expect(run5?.level).toBe(2);
    expect(found.some(h => /1860/.test(h.text))).toBe(false);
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
