import { describe, expect, it } from 'vitest';
import { createGray, resizeGray, type GrayImage } from '../../imaging/gray';
import { layoutPage } from '../page';
import { makeColumn } from './fixtures';
import { components, gutterWalls, inkMask, segmentNewspaperPage } from '../newspaperBlocks';

const W = 1200, H = 1400;
const COLS = [150, 300, 450, 600, 750, 900].map(x => ({ x0: x, x1: x + 145 }));

function fill(g: GrayImage, x0: number, y0: number, x1: number, y1: number, v = 20) {
  for (let y = Math.max(0, y0); y < Math.min(g.height, y1); y++) for (let x = Math.max(0, x0); x < Math.min(g.width, x1); x++) g.data[y * g.width + x] = v;
}
function frame(g: GrayImage, x0: number, y0: number, x1: number, y1: number, t = 2) {
  fill(g, x0, y0, x1, y0 + t); fill(g, x0, y1 - t, x1, y1); fill(g, x0, y0, x0 + t, y1); fill(g, x1 - t, y0, x1, y1);
}
/** A justified line of "words" (small ink blocks) across [x0, x1); the last word of a short line stops early. */
function textLine(g: GrayImage, x0: number, x1: number, y: number, seed: number, short = false) {
  let x = x0;
  let n = seed;
  const stop = short ? x0 + (x1 - x0) * 0.4 : x1;
  while (x < stop - 8) {
    n = (n * 1103515245 + 12345) & 0x7fffffff;
    const w = Math.min(stop - x, 14 + (n % 16));
    fill(g, x, y, x + w, y + 3, 25); // x-height
    fill(g, x + 1, y - 2, x + 3, y, 25); // ascender
    x += w + 3;
  }
}
/** Running text: line pitch 9, from y0 down to y1. */
function paragraphs(g: GrayImage, x0: number, x1: number, y0: number, y1: number, seed = 1) {
  for (let y = y0, i = 0; y < y1 - 6; y += 9, i++) textLine(g, x0, x1, y, seed + i, i % 12 === 11);
}
/** A line of big type: letter blocks 12 px tall. */
function bigType(g: GrayImage, x0: number, x1: number, y: number, h = 14) {
  for (let x = x0; x + 12 < x1; x += 16) fill(g, x, y, x + 10, y + h, 15);
}

/** A broadsheet-like page: masthead, six columns with hairline rules between them, a headline over two columns, one boxed ad left of the columns. */
function newspaperPage() {
  const g = createGray(W, H, 72);
  // masthead
  for (let x = 300; x < 900; x += 70) fill(g, x, 30, x + 50, 80, 15);
  // columns with hairlines in the gutters
  for (const [i, c] of COLS.entries()) {
    const top = i === 0 || i === 2 ? 250 : 170;
    if (i === 0 || i === 2) bigType(g, c.x0 + 4, c.x1 - 4, 190, 22); // headline
    paragraphs(g, c.x0, c.x1, top + (i === 0 || i === 2 ? 0 : 0), 1330, 7 * i + 1);
    if (i < COLS.length - 1) fill(g, c.x1 + 2, 160, c.x1 + 3, 1340, 140);
  }
  // column 4: a blank gap (new article) in the middle
  fill(g, COLS[3].x0, 700, COLS[3].x1, 722, 255);
  // an ad left of the columns: a frame with big type and a little text
  frame(g, 10, 170, 140, 640);
  bigType(g, 20, 130, 200, 26);
  bigType(g, 20, 130, 260, 20);
  paragraphs(g, 20, 130, 320, 420, 99);
  bigType(g, 20, 130, 500, 24);
  // light speckle
  let n = 7;
  for (let i = 0; i < 6000; i++) {
    n = (n * 1103515245 + 12345) & 0x7fffffff;
    const x = n % W, y = (n >> 10) % H;
    g.data[y * W + x] = 160;
  }
  return g;
}

const iou = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) => {
  const x0 = Math.max(a.x, b.x), y0 = Math.max(a.y, b.y), x1 = Math.min(a.x + a.w, b.x + b.w), y1 = Math.min(a.y + a.h, b.y + b.h);
  const i = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  return i / (a.w * a.h + b.w * b.h - i);
};

describe('newspaper block segmentation from the page image', () => {
  const g = newspaperPage();
  const seg = segmentNewspaperPage(g);

  it('finds the masthead in the top band', () => {
    const m = seg.blocks.filter(b => b.label === 'masthead');
    expect(m).toHaveLength(1);
    expect(m[0].box.y).toBeLessThan(60);
    expect(m[0].box.w).toBeGreaterThan(450);
  });

  it('keeps each column of running text as its own body block, none across a gutter', () => {
    const bodies = seg.blocks.filter(b => b.label === 'body');
    for (const b of bodies) {
      const col = COLS.find(c => b.box.x >= c.x0 - 6 && b.box.x + b.box.w <= c.x1 + 6);
      expect(col, `body at x=${b.box.x} w=${b.box.w} sits in one column`).toBeDefined();
    }
    // every column holds text
    for (const c of COLS) expect(bodies.some(b => b.box.x >= c.x0 - 6 && b.box.x + b.box.w <= c.x1 + 6 && b.box.h > 250)).toBe(true);
  });

  it('splits a column at a blank gap between articles', () => {
    const col = COLS[3];
    const inCol = seg.blocks.filter(b => b.label === 'body' && b.box.x >= col.x0 - 6 && b.box.x + b.box.w <= col.x1 + 6);
    expect(inCol.some(b => b.box.y + b.box.h <= 705)).toBe(true);
    expect(inCol.some(b => b.box.y >= 715)).toBe(true);
  });

  it('labels big type at the head of a column as a headline above that column\'s body', () => {
    for (const i of [0, 2]) {
      const c = COLS[i];
      const heads = seg.blocks.filter(b => b.label === 'headline' && b.box.x >= c.x0 - 8 && b.box.x + b.box.w <= c.x1 + 8 && b.box.y < 230);
      expect(heads.length, `headline over column ${i}`).toBe(1);
      expect(heads[0].box.y + heads[0].box.h).toBeLessThanOrEqual(255);
    }
  });

  it('boxes the framed ad as one ad block', () => {
    const ads = seg.blocks.filter(b => b.label === 'ad');
    const best = Math.max(0, ...ads.map(a => iou(a.box, { x: 10, y: 170, w: 130, h: 470 })));
    expect(best).toBeGreaterThan(0.6);
  });

  it('is deterministic', () => {
    expect(JSON.stringify(segmentNewspaperPage(newspaperPage()).blocks)).toBe(JSON.stringify(seg.blocks));
  });

  it('does not invent blocks on a blank page', () => {
    expect(segmentNewspaperPage(createGray(W, H, 72)).blocks).toEqual([]);
  });
});

describe('scale', () => {
  it('finds the same structure when the page is rendered 1.4x larger (lengths follow the text height)', () => {
    const base = segmentNewspaperPage(newspaperPage());
    const big = segmentNewspaperPage(resizeGray(newspaperPage(), 1.4));
    const count = (r: typeof base, l: string) => r.blocks.filter(b => b.label === l).length;
    for (const l of ['masthead', 'headline', 'ad']) expect(count(big, l), l).toBe(count(base, l));
    expect(Math.abs(count(big, 'body') - count(base, 'body'))).toBeLessThanOrEqual(2);
    const bm = big.blocks.find(b => b.label === 'masthead')!;
    expect(bm.box.w).toBeGreaterThan(400); // boxes come back in page points of the original, whatever the render size
  });
});

describe('segmentation parts', () => {
  it('ink mask ignores light speckle and keeps dark strokes', () => {
    const g = createGray(60, 60, 72);
    g.data[5 * 60 + 5] = 170;
    fill(g, 20, 20, 30, 22, 10);
    const m = inkMask(g);
    expect(m[5 * 60 + 5]).toBe(0);
    expect(m[20 * 60 + 25]).toBe(1);
  });

  it('removes components below the minimum area', () => {
    const g = createGray(40, 40, 72);
    fill(g, 5, 5, 6, 6, 0);
    fill(g, 20, 20, 28, 28, 0);
    const m = inkMask(g);
    const c = components(m, 40, 40, 4);
    expect(c).toHaveLength(1);
    expect(m[5 * 40 + 5]).toBe(0);
  });

  it('a white corridor is a wall even with a faint hairline in it', () => {
    const W2 = 80, H2 = 300;
    const mask = new Uint8Array(W2 * H2);
    for (let y = 0; y < H2; y++) for (let x = 0; x < W2; x++) if ((x < 30 || x > 40) && (x + y) % 2 === 0) mask[y * W2 + x] = 1;
    for (let y = 0; y < H2; y += 25) mask[y * W2 + 35] = 1; // dashes of a hairline
    const walls = gutterWalls(mask, W2, H2, 100, 6, 3);
    expect(walls[150 * W2 + 35]).toBe(1);
    expect(walls[150 * W2 + 10]).toBe(0);
  });
});

describe('page layout from image blocks', () => {
  const blocks = [
    { type: 'headline' as const, box: { x: 100, y: 100, w: 200, h: 30 } },
    { type: 'body' as const, box: { x: 100, y: 135, w: 200, h: 200 } },
    { type: 'ad' as const, box: { x: 320, y: 100, w: 150, h: 235 } },
  ];
  const words = [
    ...makeColumn({ x: 105, y: 105, width: 190, lines: 1, h: 18, once: true }),
    ...makeColumn({ x: 100, y: 140, width: 200, lines: 20, h: 8 }),
    ...makeColumn({ x: 330, y: 120, width: 130, lines: 6, h: 10 }),
  ];
  const page = { pageNumber: 1, width: 900, height: 1200, words };

  it('puts the words inside each box into that block and keeps the box', () => {
    const out = layoutPage(page, { kind: 'newspaper', imageBlocks: blocks });
    expect(out.blocks.map(b => b.type).sort()).toEqual(['ad', 'body', 'headline']);
    const body = out.blocks.find(b => b.type === 'body')!;
    expect(body.box).toEqual({ x: 100, y: 135, w: 200, h: 200 });
    expect(body.lines.length).toBeGreaterThan(10);
    const head = out.blocks.find(b => b.type === 'headline')!;
    expect(head.lines).toHaveLength(1);
    expect(out.blocks.map(b => b.readingIndex).sort()).toEqual([0, 1, 2]);
  });

  it('drops a text block that holds no word, keeps an empty ad', () => {
    const out = layoutPage(page, { kind: 'newspaper', imageBlocks: [...blocks, { type: 'body', box: { x: 600, y: 600, w: 100, h: 50 } }, { type: 'ad', box: { x: 600, y: 800, w: 100, h: 50 } }] });
    expect(out.blocks.filter(b => b.type === 'body')).toHaveLength(1);
    expect(out.blocks.filter(b => b.type === 'ad')).toHaveLength(2);
  });

  it('is not used for other kinds', () => {
    const out = layoutPage(page, { kind: 'book', imageBlocks: blocks });
    expect(out.blocks.some(b => b.type === 'ad')).toBe(false);
  });
});
