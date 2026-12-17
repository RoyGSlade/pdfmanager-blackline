// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { Block } from '../../doc/model';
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
