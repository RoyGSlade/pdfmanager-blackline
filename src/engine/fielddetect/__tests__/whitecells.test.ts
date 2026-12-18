import { describe, expect, it } from 'vitest';
import { detectFields } from '../detect';
import type { PageVectors, Rect } from '../vector';
import type { Word } from '../../doc/model';

const word = (text: string, x: number, y: number, w: number, h = 8): Word => ({ text, box: { x, y, w, h }, confidence: 1, source: 'textLayer' } as unknown as Word);
const rect = (x: number, y: number, w: number, h: number, fill?: { r: number; g: number; b: number }): Rect => ({ x, y, w, h, stroked: false, fill, lineWidth: 0, inXObject: false });
const TINT = { r: 220, g: 255, b: 251 };
const WHITE = { r: 255, g: 255, b: 255 };

/** A tinted page with white label-and-entry rows and no ruled lines at all. */
function tintedPage(): PageVectors {
  return {
    width: 612, height: 792, rules: [], images: 0,
    rects: [rect(40, 40, 520, 300, TINT)],
    whites: [rect(50, 100, 300, 12, WHITE), rect(50, 130, 120, 12, WHITE), rect(170, 130, 180, 12, WHITE)],
  };
}

describe('white boxes on a tinted page', () => {
  it('makes slots from white boxes that the rules do not enclose', () => {
    const words = [word('First', 52, 102, 25), word('name', 80, 102, 25), word('Name', 52, 132, 25)];
    const on = detectFields(tintedPage(), words, 1, { whiteCells: true });
    expect(on.filter(f => f.kind === 'text').length).toBeGreaterThanOrEqual(2);
    const off = detectFields(tintedPage(), words, 1, { whiteCells: false });
    expect(off.length).toBe(0);
  });

  it('ignores white boxes that are not on a tint', () => {
    const vec = tintedPage();
    vec.rects = [];
    expect(detectFields(vec, [word('Name', 52, 132, 25)], 1).length).toBe(0);
  });

  it('ignores a white box covered by a grey cell', () => {
    const vec = tintedPage();
    vec.rects.push(rect(50, 100, 300, 12, { r: 192, g: 192, b: 192 }));
    const found = detectFields(vec, [], 1, {}).filter(f => f.box.y < 115);
    expect(found.length).toBe(0);
  });

  it('uses an inner white entry box rather than its label cell', () => {
    const vec = tintedPage();
    vec.whites = [rect(50, 100, 300, 24, WHITE), rect(250, 106, 90, 12, WHITE)];
    const found = detectFields(vec, [word('enter it here', 60, 108, 80)], 1, {});
    expect(found.length).toBe(1);
    expect(found[0].box.x).toBeGreaterThan(245);
  });
});

describe('date placeholders', () => {
  it('makes one slot for each MM, DD and YYYY placeholder', () => {
    const vec: PageVectors = { width: 612, height: 792, rules: [], rects: [], whites: [], images: 0 };
    const words = [word('MM', 100, 100, 14), word('/', 118, 100, 4), word('DD', 126, 100, 14), word('/', 144, 100, 4), word('YYYY', 150, 100, 22)];
    const found = detectFields(vec, words, 1, {});
    expect(found.length).toBe(3);
    expect(detectFields(vec, words, 1, { datePlaceholders: false }).length).toBe(0);
  });
});
