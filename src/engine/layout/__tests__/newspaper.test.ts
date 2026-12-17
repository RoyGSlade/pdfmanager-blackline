import { describe, expect, it } from 'vitest';
import { createGray } from '../../imaging/gray';
import { detectNewspaperColumns, fitLattice } from '../newspaper';
import { layoutPage } from '../page';
import { makeColumn } from './fixtures';

const hash = (x: number, y: number) => Math.abs(Math.imul(x, 2654435761) ^ Math.imul(y, 40503)) >>> 5;

/** A synthetic broadsheet bitmap: 72 dpi, text-like ink in columns, thin rules in the gutters, a full-width headline band. */
function broadsheet(width: number, height: number, gutters: number[], opts: { rules?: boolean; skipRule?: number } = {}) {
  const g = createGray(width, height, 72);
  const edges = [14, ...gutters, width - 14];
  for (let c = 0; c + 1 < edges.length; c++) {
    for (let y = 120; y < height - 60; y += 9) {
      if (y > 300 && y < 360) continue; // a headline band breaks the rules (below)
      for (let x = edges[c] + 5; x < edges[c + 1] - 5; x++) if (hash(x, y) % 5 < 3) g.data[(y + 2) * width + x] = 0;
      for (let x = edges[c] + 5; x < edges[c + 1] - 5; x++) if (hash(x, y) % 5 < 3) g.data[(y + 3) * width + x] = 0;
    }
  }
  if (opts.rules !== false) {
    for (const x of gutters) {
      if (x === opts.skipRule) continue;
      for (let y = 100; y < height - 40; y++) { if (y > 300 && y < 360) continue; g.data[y * width + Math.round(x)] = 0; }
    }
  }
  // headline band across the page
  for (let y = 305; y < 355; y++) for (let x = 20; x < width - 20; x++) if ((x + y) % 3 === 0) g.data[y * width + x] = 0;
  return g;
}

describe('newspaper column detector', () => {
  const gutters = [190, 365, 540, 715, 890];

  it('finds the equal-width columns from rules broken by a headline band', () => {
    const r = detectNewspaperColumns(broadsheet(1080, 1500, gutters));
    expect(r).toBeDefined();
    expect(r!.gutters.length).toBe(5);
    r!.gutters.forEach((x, i) => expect(Math.abs(x - gutters[i])).toBeLessThan(4));
    expect(Math.abs(r!.period - 175)).toBeLessThan(4);
  });

  it('fills in a rule that is missing from the lattice', () => {
    const r = detectNewspaperColumns(broadsheet(1080, 1500, gutters, { skipRule: 540 }));
    expect(r).toBeDefined();
    expect(r!.gutters.some(x => Math.abs(x - 540) < 3)).toBe(true);
  });

  it('says nothing about a page that is not broadsheet sized or has no regular columns', () => {
    expect(detectNewspaperColumns(broadsheet(612, 792, [150, 300, 450]))).toBeUndefined();
    expect(detectNewspaperColumns(createGray(1080, 1500, 72))).toBeUndefined();
  });

  it('finds white gutters without rules in the bitmap', () => {
    const r = detectNewspaperColumns(broadsheet(1080, 1500, gutters, { rules: false }));
    expect(r).toBeDefined();
    r!.gutters.forEach((x, i) => expect(Math.abs(x - gutters[i])).toBeLessThan(7));
  });

  it('does not take two stray peaks for a newspaper', () => {
    expect(fitLattice([{ x: 100, s: 0.3 }, { x: 420, s: 0.3 }, { x: 905, s: 0.3 }], 1080, 4)).toBeUndefined();
  });

  it('finds white gutters from word boxes alone', () => {
    const words = [190, 365, 540, 715].flatMap((x, i, a) => makeColumn({ x: (a[i - 1] ?? 15) + 5, y: 60, width: x - (a[i - 1] ?? 15) - 14, lines: 150, h: 7 }));
    const last = makeColumn({ x: 720, y: 60, width: 330, lines: 150, h: 7 });
    const r = detectNewspaperColumns(undefined, [...words, ...last], 1080, 1500);
    expect(r).toBeDefined();
    expect(r!.gutters.length).toBeGreaterThanOrEqual(3);
  });
});

describe('column grid in page layout', () => {
  it('joins the pieces of one column and keeps the headline between them apart', () => {
    const gut = [200, 380, 560, 740];
    const words = [15, 200, 380, 560, 740].flatMap((x0, i) => {
      const w = (gut[i] ?? 920) - x0 - 12;
      const top = makeColumn({ x: x0 + 6, y: 80, width: w, lines: 40, h: 7, offset: i * 3 });
      const bottom = makeColumn({ x: x0 + 6, y: 80 + 40 * 9.45 + 60, width: w, lines: 40, h: 7, offset: i * 5 });
      return [...top, ...bottom];
    });
    const base = layoutPage({ pageNumber: 2, width: 1080, height: 1500, words }, { kind: 'newspaper' });
    const grid = layoutPage({ pageNumber: 2, width: 1080, height: 1500, words }, { kind: 'newspaper', columnGrid: true });
    const bodies = (l: typeof base) => l.blocks.filter(b => b.type === 'body');
    expect(bodies(grid).length).toBeLessThanOrEqual(bodies(base).length);
    expect(bodies(grid).length).toBeGreaterThanOrEqual(5);
  });
});
