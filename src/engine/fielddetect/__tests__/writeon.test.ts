import { describe, expect, it } from 'vitest';
import { detectFields, findWriteOnRules } from '../detect';
import type { PageVectors, Rule } from '../vector';
import type { Word } from '../../doc/model';

const word = (text: string, x: number, y: number, w: number, hh = 9): Word => ({ text, box: { x, y, w, h: hh }, confidence: 1, source: 'textLayer' } as unknown as Word);
const h = (at: number, from: number, to: number): Rule => ({ dir: 'h', at, from, to, width: 0.6 });
const v = (at: number, from: number, to: number): Rule => ({ dir: 'v', at, from, to, width: 0.6 });
const page = (rules: Rule[]): PageVectors => ({ width: 612, height: 792, rules, rects: [], whites: [], images: 0 });
// notFormGuard off: these tests are about table edges; the uncaptioned fixture grids would otherwise be (rightly) read as not a form.
const slots = (vec: PageVectors, words: Word[], on = true) => detectFields(vec, words, 1, { writeOnLines: on, notFormGuard: false });

/** n labelled write-on lines, 36 pt apart, from x0 to x1. */
function underlines(n: number, x0: number, x1: number, top = 100): { rules: Rule[]; words: Word[] } {
  const rules: Rule[] = [], words: Word[] = [];
  for (let i = 0; i < n; i++) { rules.push(h(top + 12 + i * 36, x0, x1)); words.push(word('Name:', 50, top + 3 + i * 36, 30)); }
  return { rules, words };
}
/** A grid table: rows x cols of 120 x 24 cells at (50, top). */
function grid(rows: number, cols: number, top: number): Rule[] {
  const r: Rule[] = [];
  for (let i = 0; i <= rows; i++) r.push(h(top + i * 24, 50, 50 + cols * 120));
  for (let j = 0; j <= cols; j++) r.push(v(50 + j * 120, top, top + rows * 24));
  return r;
}

describe('write-on lines are not table edges', () => {
  it('finds every line of an underline-only page', () => {
    const { rules, words } = underlines(5, 140, 560);
    expect(slots(page(rules), words).filter(f => f.kind === 'text').length).toBe(5);
    expect(slots(page(rules), words, false).length).toBe(0); // without the fix the lines are read as table edges and dropped
  });

  it('finds full-width signature lines (caption under the line)', () => {
    const rules = [h(400, 50, 562), h(470, 50, 562)];
    const words = [word('Signature of parent', 50, 403, 90, 8), word('Date', 50, 473, 20, 8)];
    expect(slots(page(rules), words).filter(f => f.kind === 'text').length).toBe(2);
    expect(slots(page(rules), words, false).length).toBe(0);
  });

  it('finds underlines on a page that also holds a table, and keeps the table cells', () => {
    const u = underlines(2, 120, 520); // 400 long: more than 0.8 of the 480 pt table width
    const tableRules = grid(4, 4, 250);
    const withFix = slots(page([...u.rules, ...tableRules]), u.words);
    const without = slots(page([...u.rules, ...tableRules]), u.words, false);
    const lines = (fs: typeof withFix) => fs.filter(f => f.source === 'underline').length;
    expect(lines(withFix)).toBe(2);
    expect(lines(without)).toBe(0);
    const cells = (fs: typeof withFix) => fs.filter(f => f.source === 'cell').length;
    expect(cells(withFix)).toBe(cells(without));
    expect(cells(withFix)).toBeGreaterThanOrEqual(12);
  });

  it('finds underlines on a page with comb boxes, and keeps the comb', () => {
    const u = underlines(4, 140, 560);
    const comb: Rule[] = [h(330, 110, 270), h(350, 110, 270)];
    for (let i = 0; i <= 10; i++) comb.push(v(110 + i * 16, 330, 350));
    const withFix = slots(page([...u.rules, ...comb]), u.words);
    const without = slots(page([...u.rules, ...comb]), u.words, false);
    expect(withFix.filter(f => f.kind === 'comb').length).toBe(1);
    expect(without.filter(f => f.kind === 'comb').length).toBe(1);
    expect(withFix.filter(f => f.source === 'underline').length).toBe(4);
    expect(without.filter(f => f.source === 'underline').length).toBe(0);
  });

  it('finds long dashed (dotted) entry lines and keeps underscore leaders', () => {
    const u = underlines(4, 130, 560);
    const leaders = [word('Occupation:', 50, 300, 50), word('________________________________', 105, 300, 240)];
    const withFix = slots(page(u.rules), [...u.words, ...leaders]);
    const without = slots(page(u.rules), [...u.words, ...leaders], false);
    expect(withFix.length).toBe(5);
    expect(without.length).toBe(1); // only the leader
  });

  it('does not take table edges or heading rules for write-on lines', () => {
    const rules = [...grid(4, 4, 250), h(60, 50, 560)];
    const words = [word('Section heading', 50, 50, 90)];
    expect(findWriteOnRules(page(rules), words).size).toBe(0);
    // a long rule with a vertical touching it is an edge even with a label beside it
    const edge = [h(200, 140, 560), v(300, 150, 200)];
    expect(findWriteOnRules(page(edge), [word('Name:', 50, 191, 30)]).size).toBe(0);
  });
});
