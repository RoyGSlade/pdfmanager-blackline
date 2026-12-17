import { describe, expect, it } from 'vitest';
import type { Word } from '../../doc/model';
import { detectHeadings, heuristicHeadingSource, reconcileRepeatedDisplay, stackHeadingLines, trimNoise } from '../headings';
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
    const pages = [scan(1, words), scan(2, body(58, 60, 30))];
    const on = detectHeadings(pages, heuristicHeadingSource({ stackAcrossJunk: true }));
    expect(on.some(h => /ANNIVERSARY NORTHERN ACADEMY, WESTBROOK,/.test(h.text))).toBe(true);
    // off by default
    expect(detectHeadings(pages).some(h => /ANNIVERSARY NORTHERN/.test(h.text))).toBe(false);
  });

  const stack = (words: Word[], sparse: boolean) => stackHeadingLines(buildLines(scan(1, words)), () => 0, () => 300, sparse, true).map(l => l.text);

  it('stacking across junk is skipped on a page that is not sparse (not a cover)', () => {
    const words = [...lineWords('ANNIVERSARY OF THE', 100, 40, 12), word('Qx', 250, 54, 8, { conf: 55 }), ...lineWords('NORTHERN ACADEMY', 100, 56, 12)];
    expect(stack(words, true)).toContain('ANNIVERSARY OF THE NORTHERN ACADEMY');
    expect(stack(words, false).some(t => /OF THE NORTHERN/.test(t))).toBe(false);
  });

  it('stacking across junk never joins a hyphen-ended or lower-case fragment', () => {
    const words = [...lineWords('the treaty was con-', 58, 60, 12), word('Qx', 250, 74, 8, { conf: 55 }), ...lineWords('cluded at last', 58, 76, 12)];
    expect(stack(words, true).some(t => /con-.*cluded/.test(t))).toBe(false);
  });

  const heading = (n: number, text: string, conf: number, h = 12) => scan(n, [...lineWords(text, 80, 130 + n * 40, h).map(w => ({ ...w, confidence: conf })), ...body(58, 40, 8), ...body(58, 150 + n * 40 + 30, 10)]);
  const found = (pages: StructurePage[], page: number) => detectHeadings(pages, opts).filter(h => h.page === page).map(h => h.text);

  const reconcile = (pages: StructurePage[]) => reconcileRepeatedDisplay(pages, pages.map(p => buildLines(p))).size;
  const pageWith = (n: number, text: string, conf: number, h: number) => scan(n, [...lineWords(text, 80, 130 + n * 40, h).map(w => ({ ...w, confidence: conf })), ...body(58, 40, 8), ...body(58, 150 + n * 40 + 30, 10)]);
  const opts = heuristicHeadingSource({ reconcileRepeated: true });

  it('takes a display line badly read on one page from the same heading read well on another (opt-in)', () => {
    const pages = [pageWith(1, 'ZORKVELT QUANDRIX', 40, 12), pageWith(2, 'ZORKVELT QUANDRIA', 95, 12)];
    expect(detectHeadings(pages, opts).filter(h => h.page === 1).map(h => h.text)).toEqual(['ZORKVELT QUANDRIA']);
    expect(detectHeadings(pages).filter(h => h.page === 1).map(h => h.text)).toEqual([]);
  });

  it('does not reconcile a body-size line (a footer or imprint line)', () => {
    expect(reconcile([pageWith(1, 'ZORKVELT QUANDRIX', 40, 6.6), pageWith(2, 'ZORKVELT QUANDRIA', 95, 12)])).toBe(0);
  });

  it('does not reconcile a line that already holds a dictionary word', () => {
    expect(reconcile([pageWith(1, 'ANNUAL SUMMAEY', 40, 12), pageWith(2, 'ANNUAL SUMMARY', 95, 12)])).toBe(0);
  });

  it('does not rewrite a different heading that shares a word', () => {
    const pages = [heading(1, 'ZORKVELT QUANDRIX', 40), heading(2, 'ZORKVELT FINNICKS', 95)];
    expect(found(pages, 1).some(t => /FINNICKS/.test(t))).toBe(false);
  });

  it('never turns one heading of a numbered series into its neighbour (roman numerals)', () => {
    const pages = [heading(1, 'ZORKVELT VII', 95), heading(2, 'ZORKVELT VIII', 45), heading(3, 'QUANDRIX II', 95), heading(4, 'QUANDRIX III', 45)];
    expect(found(pages, 2).some(t => /^ZORKVELT VII(\s|$)/.test(t))).toBe(false);
    expect(found(pages, 4).some(t => /^QUANDRIX II(\s|$)/.test(t))).toBe(false);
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

describe('round 4 precision rules', () => {
  const page = (text: string, extra: Word[] = []) => scan(1, [...lineWords(text, 120, 150, 12), ...extra, ...body(58, 100 + 80, 18)]);
  const other = scan(2, body(58, 60, 30));
  const has = (pg: StructurePage, re: RegExp) => detectHeadings([pg, other]).some(h => re.test(h.text));

  it('controls: an ordinary large capitals line is a heading', () => {
    expect(has(page('ACME FOUNDRY WORKS'), /ACME FOUNDRY/)).toBe(true);
  });
  it('an imprint line (publisher and city) is not a heading', () => {
    expect(has(page('ACME PRESS, BOSTON'), /ACME PRESS/)).toBe(false);
  });
  it('a library or scanner notice is not a heading', () => {
    expect(has(page('DATE DUE FOR RETURN'), /DATE DUE/)).toBe(false);
  });
  it('a short line ending in a dash (a caption lead-in) is not a heading', () => {
    expect(has(page('Posture of Rest\u2014'), /Posture/)).toBe(false);
  });
  it('a contents entry with dot leaders is not a heading', () => {
    expect(has(scan(1, [...lineWords('ACME FOUNDRY WORKS', 120, 150, 12), ...lineWords('45', 400, 150, 12), ...lineWords('ACME TOOL WORKS', 120, 180, 12), ...lineWords('46', 400, 180, 12), ...lineWords('ACME MILL WORKS', 120, 210, 12), ...lineWords('48', 400, 210, 12), ...body(58, 300, 12)]), /ACME FOUNDRY/)).toBe(false);
  });
  it('a one-word fragment of three letters or fewer is not a heading', () => {
    expect(has(page('AND'), /^AND$/)).toBe(false);
  });
  it('a top line with a page number on its row is a running head, not a heading', () => {
    const top = (n: number, withNumber: boolean) => scan(n, [...lineWords('ACME FOUNDRY WORKS', 120, 10 + n, 12), ...(withNumber ? lineWords('12', 20, 10 + n, 12) : []), ...body(58, 100, 25)]);
    expect(detectHeadings([top(1, false), other]).some(h => /ACME FOUNDRY/.test(h.text))).toBe(true);
    expect(detectHeadings([top(1, true), other]).some(h => /ACME FOUNDRY/.test(h.text))).toBe(false);
  });
  it('a title that tops three or more pages at the same height is a running head (long book)', () => {
    const mk = (n: number, head: boolean) => scan(n, [...(head ? lineWords('ACME FOUNDRY WORKS', 120, 20 + (n % 2), 12) : []), ...body(58, 90, 28)]);
    const pages = Array.from({ length: 40 }, (_, i) => mk(i + 1, [3, 9, 15].includes(i + 1)));
    const heads = buildToc(pages).headings.filter(h => /ACME FOUNDRY/.test(h.text));
    expect(heads.length).toBe(0);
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

describe('round 5 body-versus-heading model', () => {
  const other = scan(2, body(58, 60, 30));
  const withModel = (pg: StructurePage) => buildToc([pg, other], { headings: { bodyModel: true } }).headings.filter(h => !h.signals.includes('fallback-title')).map(h => h.text);
  const without = (pg: StructurePage) => buildToc([pg, other], { headings: { bodyModel: false } }).headings.filter(h => !h.signals.includes('fallback-title')).map(h => h.text);
  const lower = 'and the rest of the line runs on in lower case words';

  it('control: a centred capital line alone between paragraphs is a heading with the model on', () => {
    const pg = scan(1, [...body(58, 60, 8), ...lineWords('DETAILS AND ROSTERS', 190, 140, 6.6), ...body(58, 160, 14)]);
    expect(withModel(pg).some(t => /DETAILS AND/.test(t))).toBe(true);
  });
  it('a run-in label beside its paragraph text on the same row is not a heading', () => {
    const rowText = [...lineWords('PERSONNEL.', 58, 150, 9), ...lineWords(lower, 125, 150, 6.6)];
    const pg = scan(1, [...body(58, 60, 8), ...rowText, ...body(58, 160, 12)]);
    expect(without(pg).some(t => /PERSONNEL/.test(t))).toBe(true);
    expect(withModel(pg).some(t => /PERSONNEL/.test(t))).toBe(false);
  });
  it('a table row (label plus two cells) is not a heading', () => {
    const row = [...lineWords('Fowl', 120, 150, 9), ...lineWords('600 lbs.', 300, 150, 9), ...lineWords('$1.00', 420, 150, 9)];
    const pg = scan(1, [...body(58, 60, 8), ...row, ...body(58, 180, 12)]);
    expect(withModel(pg).some(t => /^Fowl/.test(t))).toBe(false);
  });
  it('a line that stops on a comma or a dangling conjunction is not a heading', () => {
    expect(withModel(scan(1, [...lineWords('ELDERLY LADIES BONNETS,', 120, 150, 12), ...body(58, 180, 18)])).some(t => /ELDERLY/.test(t))).toBe(false);
    expect(withModel(scan(1, [...lineWords('ACME FOUNDRY AND', 120, 150, 12), ...body(58, 180, 18)])).some(t => /ACME FOUNDRY/.test(t))).toBe(false);
  });
  it('a byline is not a heading', () => {
    expect(withModel(scan(1, [...lineWords('By Alice Smith', 150, 150, 12), ...body(58, 180, 18)])).some(t => /Alice/.test(t))).toBe(false);
  });
  it('a page that starts three chapters is a contents list', () => {
    const pg = scan(1, [...lineWords('CHAPTER I The Start', 120, 100, 10), ...lineWords('CHAPTER II The Middle', 120, 130, 10), ...lineWords('CHAPTER III The End', 120, 160, 10), ...body(58, 220, 14)]);
    expect(without(pg).filter(t => /^CHAPTER/.test(t)).length).toBeGreaterThanOrEqual(3);
    expect(withModel(pg).filter(t => /^CHAPTER/.test(t)).length).toBe(0);
  });
  it('a small copy of a chapter title at the page edge is a running head', () => {
    const chap = scan(1, [...lineWords('CHAPTER VII', 190, 100, 14), ...lineWords('INTERPRETATIVE GESTURES', 150, 125, 14), ...body(58, 180, 18)]);
    const run = scan(3, [...lineWords('INTERPRETATIVE GESTURES', 150, 20, 7), ...body(58, 100, 22)]);
    const flat = (on: boolean) => buildToc([chap, other, run], { headings: { bodyModel: on } }).headings.filter(h => h.page === 3).length;
    expect(flat(true)).toBe(0);
  });
  it('a single capital word with no series is not a heading, a keyword word is', () => {
    expect(withModel(scan(1, [...lineWords('STORY', 220, 150, 12), ...body(58, 180, 18)])).some(t => /STORY/.test(t))).toBe(false);
    expect(without(scan(1, [...lineWords('STORY', 220, 150, 12), ...body(58, 180, 18)])).some(t => /STORY/.test(t))).toBe(true);
  });
});
