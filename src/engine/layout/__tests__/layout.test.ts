// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { Block, Word } from '../../doc/model';
import { layoutPage } from '../page';
import { splitColumns } from '../columns';
import { readingOrder } from '../order';
import { makeColumn } from './fixtures';

const W = 600;
const H = 800;

function typeCounts(blocks: Block[]): Record<string, number> {
  const c: Record<string, number> = {};
  for (const b of blocks) c[b.type] = (c[b.type] ?? 0) + 1;
  return c;
}

describe('reading order', () => {
  it('reads left column to its end before the right column', () => {
    const boxes = [
      { x: 310, y: 100, w: 240, h: 300 }, // right top
      { x: 50, y: 100, w: 240, h: 300 }, // left top
      { x: 50, y: 410, w: 240, h: 200 }, // left bottom
      { x: 310, y: 410, w: 240, h: 200 }, // right bottom
    ];
    const order = readingOrder(boxes, { bodyHeight: 8 });
    expect(order).toEqual([1, 2, 0, 3]);
  });

  it('puts a full-width block between the text above and below it', () => {
    const boxes = [
      { x: 50, y: 100, w: 240, h: 200 }, // 0 left above
      { x: 310, y: 100, w: 240, h: 200 }, // 1 right above
      { x: 50, y: 310, w: 500, h: 40 }, // 2 table across
      { x: 50, y: 360, w: 240, h: 200 }, // 3 left below
      { x: 310, y: 360, w: 240, h: 200 }, // 4 right below
    ];
    expect(readingOrder(boxes, { bodyHeight: 8 })).toEqual([0, 1, 2, 3, 4]);
  });
});

describe('two-column page', () => {
  const title = makeColumn({ x: 80, y: 60, width: 440, lines: 1, h: 20, words: ['A', 'Study', 'of', 'Column', 'Flow'], centered: true, once: true });
  const left = makeColumn({ x: 50, y: 140, width: 240, lines: 30, paragraphEvery: 6 });
  const right = makeColumn({ x: 310, y: 140, width: 240, lines: 30, paragraphEvery: 6, offset: 7 });
  const layout = layoutPage({ pageNumber: 2, width: W, height: H, words: [...title, ...left, ...right] }, { kind: 'paper' });

  it('finds the title and two text columns', () => {
    const c = typeCounts(layout.blocks);
    expect(c.headline).toBe(1);
    expect(c.body).toBe(2);
  });

  it('orders title, left column, right column', () => {
    const [a, b, c] = layout.blocks;
    expect(a.type).toBe('headline');
    expect(b.box.x).toBeLessThan(c.box.x);
    expect(b.type).toBe('body');
    expect(layout.blocks.map(x => x.readingIndex)).toEqual([0, 1, 2]);
  });

  it('never lets a line run across the gutter', () => {
    for (const b of layout.blocks.filter(x => x.type === 'body')) {
      for (const l of b.lines) expect(l.box.x + l.box.w).toBeLessThanOrEqual(b.box.x + b.box.w + 0.01);
    }
    const bodies = layout.blocks.filter(x => x.type === 'body');
    expect(bodies[0].box.x + bodies[0].box.w).toBeLessThan(bodies[1].box.x);
  });
});

describe('newspaper page', () => {
  const colW = 90;
  const gap = 10;
  const xs = [0, 1, 2, 3, 4, 5].map(i => 20 + i * (colW + gap));
  const words = [
    ...makeColumn({ x: 20, y: 30, width: 560, lines: 1, h: 36, words: ['THE', 'DAILY', 'TIMES'], centered: true, once: true }),
    // column 1 and 5, 6: full height body
    ...makeColumn({ x: xs[0], y: 120, width: colW, lines: 50, h: 6, offset: 0 }),
    ...makeColumn({ x: xs[4], y: 120, width: colW, lines: 50, h: 6, offset: 11 }),
    ...makeColumn({ x: xs[5], y: 120, width: colW, lines: 50, h: 6, offset: 17 }),
    // headline across columns 2-4, then body below
    ...makeColumn({ x: xs[1], y: 120, width: 3 * colW + 2 * gap, lines: 1, h: 18, words: ['MINERS', 'RETURN', 'TO', 'WORK'], centered: true, once: true }),
    ...makeColumn({ x: xs[1], y: 160, width: colW, lines: 40, h: 6, offset: 3 }),
    ...makeColumn({ x: xs[2], y: 160, width: colW, lines: 40, h: 6, offset: 5 }),
    ...makeColumn({ x: xs[3], y: 160, width: colW, lines: 40, h: 6, offset: 9 }),
  ];
  const layout = layoutPage({ pageNumber: 1, width: 600, height: 800, words }, { kind: 'newspaper' });

  it('marks the masthead and the spanning headline', () => {
    const c = typeCounts(layout.blocks);
    expect(c.masthead).toBe(1);
    expect(c.headline).toBe(1);
  });

  it('reads masthead, column 1, headline, columns 2 to 4, then columns 5 and 6', () => {
    const seq = layout.blocks.map(b => (b.type === 'body' ? `col@${Math.round(b.box.x / 100)}` : b.type));
    expect(seq).toEqual(['masthead', 'col@0', 'headline', 'col@1', 'col@2', 'col@3', 'col@4', 'col@5']);
  });

  it('keeps each column as one block (no weaving)', () => {
    const bodies = layout.blocks.filter(b => b.type === 'body');
    expect(bodies).toHaveLength(6);
    for (const b of bodies) expect(b.box.w).toBeLessThan(colW + 4);
  });
});

describe('column splitter', () => {
  it('returns the column boxes left to right', () => {
    const words = [
      ...makeColumn({ x: 40, y: 100, width: 150, lines: 30 }),
      ...makeColumn({ x: 220, y: 100, width: 150, lines: 30, offset: 4 }),
      ...makeColumn({ x: 400, y: 100, width: 150, lines: 30, offset: 9 }),
    ];
    const cols = splitColumns(words, 600, 800);
    expect(cols).toHaveLength(3);
    expect(cols[0].x).toBeCloseTo(40, 0);
    expect(cols[1].x).toBeGreaterThan(cols[0].x + cols[0].w);
    expect(cols[2].x).toBeGreaterThan(cols[1].x + cols[1].w);
  });

  it('does not count a full-width title as a column', () => {
    const words = [
      ...makeColumn({ x: 40, y: 40, width: 520, lines: 1, h: 22, words: ['Report', 'Title', 'Here'], centered: true, once: true }),
      ...makeColumn({ x: 40, y: 100, width: 250, lines: 30 }),
      ...makeColumn({ x: 310, y: 100, width: 250, lines: 30, offset: 3 }),
    ];
    expect(splitColumns(words, 600, 800)).toHaveLength(2);
  });
});

describe('block types', () => {
  it('finds page number, header and footnote', () => {
    const words = [
      ...makeColumn({ x: 150, y: 20, width: 300, lines: 1, h: 8, words: ['THE', 'HISTORY', 'OF', 'FLOW'], centered: true, once: true }),
      ...makeColumn({ x: 60, y: 90, width: 480, lines: 38, paragraphEvery: 8 }),
      ...makeColumn({ x: 60, y: 660, width: 480, lines: 3, h: 6.5, words: ['1', 'Note', 'text', 'in', 'small', 'type', 'about', 'the', 'claim', 'above'] }),
      ...makeColumn({ x: 280, y: 775, width: 40, lines: 1, h: 8, words: ['47'], once: true }),
    ];
    const layout = layoutPage({ pageNumber: 47, width: 600, height: 800, words }, { kind: 'book' });
    const c = typeCounts(layout.blocks);
    expect(c.header).toBe(1);
    expect(c.pageNumber).toBe(1);
    expect(c.footnote).toBe(1);
    const last = layout.blocks[layout.blocks.length - 1];
    expect(last.type).toBe('pageNumber');
  });

  it('marks WARNING paragraphs as callouts and figure captions as captions', () => {
    const words = [
      ...makeColumn({ x: 60, y: 100, width: 480, lines: 2, words: ['WARNING:', 'Do', 'not', 'touch', 'the', 'hot', 'surface', 'before', 'cooling', 'completes'] }),
      ...makeColumn({ x: 60, y: 200, width: 480, lines: 2, words: ['Figure', '3.', 'The', 'assembled', 'unit', 'seen', 'from', 'the', 'left', 'side'] }),
    ];
    const layout = layoutPage({ pageNumber: 5, width: 600, height: 800, words }, { kind: 'manual' });
    expect(layout.blocks.map(b => b.type)).toEqual(['callout', 'caption']);
  });
});

describe('fix round: layout behaviours', () => {
  const body = (y: number, lines: number, extra: Record<string, unknown> = {}) => makeColumn({ x: 60, y, width: 480, lines, ...extra });

  it('keeps a page number that sits deep in the top margin out of the text', () => {
    const words = [
      ...makeColumn({ x: 60, y: 120, width: 14, lines: 1, h: 8, words: ['24'], once: true }),
      ...makeColumn({ x: 200, y: 120, width: 200, lines: 1, h: 8, words: ['THE', 'GOSPEL', 'WOES'], centered: true, once: true }),
      ...body(160, 30),
    ];
    const layout = layoutPage({ pageNumber: 2, width: 600, height: 800, words }, { kind: 'book' });
    expect(layout.blocks.some(b => b.type === 'pageNumber' && b.lines[0].text.trim() === '24')).toBe(true);
    expect(layout.blocks.filter(b => b.type === 'body').every(b => !b.lines.some(l => l.text.startsWith('24')))).toBe(true);
  });

  it('does not make a two-line justified paragraph start into a heading', () => {
    const words = [
      ...body(100, 24),
      ...body(100 + 24 * 10.8 + 6, 2, { words: ['II.', 'Hitherto', 'I', 'have', 'been', 'guarding', 'against', 'a', 'misinterpretation', 'of', 'our', 'Lords', 'words', 'not'] }),
    ];
    const layout = layoutPage({ pageNumber: 5, width: 600, height: 800, words }, { kind: 'book' });
    expect(layout.blocks.filter(b => b.type === 'headline')).toHaveLength(0);
  });

  it('joins a wide paragraph-start gap inside one row on a single-column book page', () => {
    // one line: a word, a wide gap (paragraph start), then ordinary words with normal spaces
    const toks = ['When', 'He', 'entered', 'on', 'His', 'ministry', 'all', 'wondered', 'at', 'His', 'gracious'];
    const row: Word[] = [{ text: 'man.', box: { x: 60, y: 100, w: 16, h: 8 }, confidence: 100, baseline: 106, source: 'textLayer' }];
    let x = 88;
    for (const t of toks) {
      row.push({ text: t, box: { x, y: 100, w: t.length * 4, h: 8 }, confidence: 100, baseline: 106, source: 'textLayer' });
      x += t.length * 4 + 2.2;
    }
    const words = [...row, ...body(116, 20)];
    const layout = layoutPage({ pageNumber: 5, width: 600, height: 800, words }, { kind: 'book' });
    const top = layout.blocks.find(b => b.lines.some(l => l.text.startsWith('man.')));
    expect(top?.lines[0].text).toContain('When He entered');
  });

  it('marks a footnote with an OCR-glued note number and the notes under it', () => {
    const words = [
      ...body(100, 38, { paragraphEvery: 8 }),
      ...makeColumn({ x: 60, y: 600, width: 480, lines: 1, h: 6.5, words: ['1S.', 'John', 'xiv.', '30;', '2', 'Cor.', 'iv.', '4'], once: true }),
      ...makeColumn({ x: 60, y: 612, width: 480, lines: 2, h: 6.5, words: ['wrapped', 'on', 'with', 'no', 'marker', 'at', 'all', 'here'] }),
    ];
    const layout = layoutPage({ pageNumber: 9, width: 600, height: 800, words }, { kind: 'book' });
    expect(layout.blocks.filter(b => b.type === 'footnote').length).toBeGreaterThanOrEqual(1);
    expect(layout.blocks.filter(b => b.type === 'footnote').flatMap(b => b.lines).map(l => l.text).join(' ')).toContain('wrapped');
  });

  it('does not take a running head for a footnote or a heading-less paragraph for a footnote', () => {
    const words = [...body(100, 40), ...makeColumn({ x: 60, y: 560, width: 480, lines: 3, h: 8, words: ['Natural', 'text', 'of', 'the', 'next', 'paragraph', 'in', 'the', 'same', 'size'] })];
    const layout = layoutPage({ pageNumber: 9, width: 600, height: 800, words }, { kind: 'book' });
    expect(layout.blocks.filter(b => b.type === 'footnote')).toHaveLength(0);
  });

  it('merges a text column that was cut into stacked pieces', () => {
    const a = makeColumn({ x: 60, y: 100, width: 200, lines: 12 });
    const b = makeColumn({ x: 60, y: 100 + 12 * 10.8 + 5, width: 200, lines: 12, offset: 5 });
    const layout = layoutPage({ pageNumber: 1, width: 600, height: 800, words: [...a, ...b] }, { kind: 'newspaper' });
    expect(layout.blocks.filter(x => x.type === 'body')).toHaveLength(1);
  });

  it('keeps a headline deck above a text column out of the ads', () => {
    const deck = [
      ...makeColumn({ x: 60, y: 120, width: 180, lines: 1, h: 18, words: ['MR.', 'MARSDEN'], centered: true, once: true }),
      ...makeColumn({ x: 60, y: 150, width: 180, lines: 2, h: 10, words: ['Sound', 'Talk', 'By', 'the', 'Commissioner'], centered: true, once: true }),
      ...makeColumn({ x: 60, y: 185, width: 180, lines: 1, h: 13, words: ['ANNEXATION', 'SURE', 'IN', 'FEBRUARY'], centered: true, once: true }),
    ];
    const text = makeColumn({ x: 60, y: 230, width: 180, lines: 40 });
    const layout = layoutPage({ pageNumber: 2, width: 600, height: 800, words: [...deck, ...text, ...makeColumn({ x: 280, y: 100, width: 180, lines: 60, offset: 7 }), ...makeColumn({ x: 480, y: 100, width: 100, lines: 60, offset: 11 })] }, { kind: 'newspaper' });
    expect(layout.blocks.filter(b => b.type === 'ad')).toHaveLength(0);
  });

  it('does not take the first lines of the columns beside a head for running heads', () => {
    const head = makeColumn({ x: 150, y: 10, width: 300, lines: 1, h: 8, words: ['PAPER', 'TUESDAY', 'DECEMBER'], centered: true, once: true });
    const cols = [60, 250, 440].flatMap((x, i) => makeColumn({ x, y: 40, width: 150, lines: 60, offset: i * 3 }));
    const layout = layoutPage({ pageNumber: 2, width: 600, height: 800, words: [...head, ...cols] }, { kind: 'newspaper' });
    expect(layout.blocks.filter(b => b.type === 'header')).toHaveLength(1);
  });
});

describe('line grouping and reading order for verse', () => {
  it('keeps a word with a short box on its line (shared baseline)', async () => {
    const { groupLines } = await import('../geometry');
    const w = (text: string, x: number, y: number, h: number, baseline: number) => ({ text, box: { x, y, w: text.length * 5, h }, confidence: 90, baseline, source: 'ocr' as const });
    const lines = groupLines([w('streams', 100, 100, 11, 109), w('my', 140, 103, 6, 109), w('wife', 160, 100, 11, 109), w('quaffed,', 120, 120, 11, 129)]);
    expect(lines.map(l => l.text)).toEqual(['streams my wife', 'quaffed,']);
  });
  it('reads a verse line broken by a dash before the line that wraps under it', async () => {
    const { readingOrder } = await import('../order');
    const boxes = [
      { x: 100, y: 100, w: 60, h: 10 }, // "I can't forget"
      { x: 150, y: 114, w: 45, h: 12 }, // wrapped "appears,"
      { x: 205, y: 101, w: 150, h: 10 }, // "Just at this point another form"
    ];
    expect(readingOrder(boxes, { bodyHeight: 10, rowRuns: true })).toEqual([0, 2, 1]);
  });
});

describe('round 4: spreads, text-as-rules, short boxes', () => {
  const text = (blocks: Block[]) => blocks.map(b => b.lines.map(l => l.text).join(' ')).join(' | ');

  it('reads the two pages of a spread apart, left page first', () => {
    const words = [
      ...makeColumn({ x: 30, y: 30, width: 150, lines: 22, h: 6, words: 'left page text runs down the first sheet of this book'.split(' ') }),
      ...makeColumn({ x: 250, y: 30, width: 150, lines: 22, h: 6, words: 'right page text runs down the second sheet of that book'.split(' ') }),
    ];
    const out = layoutPage({ pageNumber: 1, width: 430, height: 200, words }, { kind: 'book' });
    expect(out.blocks.length).toBeGreaterThanOrEqual(2);
    const t = text(out.blocks);
    expect(t.indexOf('first sheet')).toBeLessThan(t.indexOf('second sheet'));
    // no line mixes words of both pages
    for (const b of out.blocks) for (const l of b.lines) expect(/left/.test(l.text) && /right/.test(l.text)).toBe(false);
  });

  it('does not treat a single wide page as a spread', () => {
    const words = makeColumn({ x: 30, y: 30, width: 380, lines: 12, h: 8 });
    const out = layoutPage({ pageNumber: 1, width: 430, height: 200, words }, { kind: 'book' });
    expect(out.blocks.length).toBe(1);
  });

  it('keeps a line apart from its neighbour when a short misread box reaches into both', () => {
    const w = (text: string, x: number, y: number, h: number, baseline: number): Word => ({ text, box: { x, y, w: text.length * 3.2, h }, confidence: 90, baseline, source: 'ocr' });
    const upper = ['alpha', 'beta', 'gamma'].map((t, i) => w(t, 30 + i * 24, 60, 7, 64.7));
    // lower line, 6 pt below; its third word is a misread 1.9 pt box that overlaps the upper line's band
    const lower = [w('one', 30, 66, 6.7, 70.3), w('two', 54, 66, 6.7, 70.3), w('three', 96, 65.5, 1.9, 70.3), w('four', 120, 66, 6.7, 70.3)];
    const out = layoutPage({ pageNumber: 1, width: 200, height: 100, words: [...upper, ...lower] }, { kind: 'book' });
    const lines = out.blocks.flatMap(b => b.lines.map(l => l.text));
    expect(lines.some(l => /alpha/.test(l) && /three/.test(l))).toBe(false);
  });
});

describe('footnotes side by side', () => {
  it('types a small unmarked block beside a note, inside the text width, as a note', () => {
    const body = makeColumn({ x: 30, y: 30, width: 240, lines: 25, h: 8, paragraphEvery: 8 });
    const left = makeColumn({ x: 40, y: 330, width: 80, lines: 1, h: 6, words: ['1', 'Wisd.', 'ii.', '12', 'sq.'], once: true });
    const right = makeColumn({ x: 170, y: 330, width: 80, lines: 1, h: 6, words: ['S.', 'John', 'iii.', '20.'], once: true });
    const out = layoutPage({ pageNumber: 1, width: 300, height: 400, words: [...body, ...left, ...right] }, { kind: 'book' });
    const notes = out.blocks.filter(b => b.type === 'footnote').map(b => b.lines.map(l => l.text).join(' ')).join(' | ');
    expect(notes).toMatch(/John iii/);
  });
});

describe('low-confidence words', () => {
  it('keeps a dictionary word reported with confidence 0 and drops junk of the same confidence', async () => {
    const { usableWords } = await import('../segment');
    const w = (text: string, conf: number): Word => ({ text, box: { x: 10, y: 10, w: 30, h: 8 }, confidence: conf, baseline: 18, source: 'ocr' });
    const kept = usableWords([w('seated', 95), w('seat.', 95), w("driver's", 0), w('xqzvk', 0), w('sq', 5), w('seated', 0)]).map(x => x.text);
    expect(kept).toContain("driver's");
    expect(kept).not.toContain('xqzvk');
    expect(kept.filter(t => t === 'seated').length).toBe(1);
  });
});
