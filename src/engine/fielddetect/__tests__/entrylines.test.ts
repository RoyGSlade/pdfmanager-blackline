import { describe, expect, it } from 'vitest';
import { detectFields } from '../detect';
import type { PageVectors, Rule } from '../vector';
import type { Word } from '../../doc/model';

const word = (text: string, x: number, y: number, w: number, h = 8): Word => ({ text, box: { x, y, w, h }, confidence: 1, source: 'textLayer' } as unknown as Word);
const h = (at: number, from: number, to: number): Rule => ({ dir: 'h', at, from, to, width: 0.6 });
const v = (at: number, from: number, to: number): Rule => ({ dir: 'v', at, from, to, width: 0.6 });

/** One boxed cell 170 x 52 at (40, 80) plus extra rules inside it. */
function cellPage(inner: Rule[] = []): PageVectors {
  return {
    width: 612, height: 792, images: 0, rects: [], whites: [],
    rules: [h(80, 40, 210), h(132, 40, 210), v(40, 80, 132), v(210, 80, 132), ...inner],
  };
}
const label = word('Bill to', 43, 83, 30);
const texts = (fs: ReturnType<typeof detectFields>) => fs.filter(f => f.kind === 'text');

describe('entry lines inside tall cells', () => {
  it('puts the field on a drawn rule in the lower part of the cell', () => {
    const vec = cellPage([h(120, 48, 202)]);
    const on = texts(detectFields(vec, [label], 1, {}));
    expect(on.length).toBe(1);
    expect(on[0].box.h).toBeLessThanOrEqual(13);
    expect(on[0].box.y + on[0].box.h).toBeGreaterThan(117);
    expect(on[0].box.y + on[0].box.h).toBeLessThanOrEqual(120.5);
    const off = texts(detectFields(vec, [label], 1, { entryLines: false }));
    expect(off.length).toBe(1);
    expect(off[0].box.h).toBeGreaterThan(30); // without the behaviour the whole cell is the field
  });

  it('keeps the whole cell when no line is drawn', () => {
    const on = texts(detectFields(cellPage(), [label], 1, {}));
    expect(on.length).toBe(1);
    expect(on[0].box.h).toBeGreaterThan(30);
  });

  it('keeps the whole cell for a ruled writing area (two or more lines)', () => {
    const on = texts(detectFields(cellPage([h(105, 48, 202), h(120, 48, 202)]), [label], 1, {}));
    expect(on.length).toBe(1);
    expect(on[0].box.h).toBeGreaterThan(30);
  });

  it('ignores a rule near the top (a label underline)', () => {
    const on = texts(detectFields(cellPage([h(94, 48, 202)]), [label], 1, {}));
    expect(on.every(f => f.box.h > 20 || f.box.y < 96)).toBe(true);
  });

  it('puts the field on an underscore leader', () => {
    const words = [label, word('________________', 50, 112, 140, 9)];
    const on = texts(detectFields(cellPage(), words, 1, {}));
    expect(on.length).toBe(1);
    expect(on[0].box.h).toBeLessThanOrEqual(13);
    expect(on[0].box.y).toBeGreaterThan(100);
    const off = texts(detectFields(cellPage(), words, 1, { entryLines: false }));
    expect(off[0].box.h).toBeGreaterThan(30);
  });

  it('puts the field beside a "$" on the cell\'s bottom row, not one at the top', () => {
    const bottomRow = texts(detectFields(cellPage(), [word('$', 43, 120, 5, 9)], 1, {}));
    expect(bottomRow.length).toBe(1);
    expect(bottomRow[0].box.h).toBeLessThanOrEqual(13);
    expect(bottomRow[0].box.y).toBeGreaterThan(105);
    const off = texts(detectFields(cellPage(), [word('$', 43, 120, 5, 9)], 1, { entryLines: false }));
    expect(off[0].box.h).toBeGreaterThan(30);
    const topRow = texts(detectFields(cellPage(), [word('$', 43, 83, 5, 9)], 1, {}));
    expect(topRow.every(f => f.box.h >= 13 || f.box.y < 100)).toBe(true);
  });

  it('does not treat a rule under printed text as an entry line', () => {
    const words = [label, word('Printed note on the line', 60, 108, 100)];
    const on = texts(detectFields(cellPage([h(118, 48, 202)]), words, 1, {}));
    expect(on.every(f => f.box.y + f.box.h < 119 || f.box.h > 20 || f.box.y > 100)).toBe(true);
    // the field must not cover the printed words
    expect(on.some(f => f.box.y < 117 && f.box.y + f.box.h > 108 && f.box.h <= 13)).toBe(false);
  });

  it('adds no second field from the cell\'s own bottom wall', () => {
    const on = texts(detectFields(cellPage([h(120, 48, 202)]), [label], 1, {}));
    expect(on.length).toBe(1);
  });
});
