import { describe, expect, it } from 'vitest';
import { detectFields } from '../detect';
import { notFormVerdict, proseProfile } from '../notform';
import type { PageVectors, Rule } from '../vector';
import type { Word } from '../../doc/model';

const word = (text: string, x: number, y: number, w: number, hh = 9): Word => ({ text, box: { x, y, w, h: hh }, confidence: 1, source: 'textLayer' } as unknown as Word);
const h = (at: number, from: number, to: number): Rule => ({ dir: 'h', at, from, to, width: 0.6 });
const v = (at: number, from: number, to: number): Rule => ({ dir: 'v', at, from, to, width: 0.6 });
const page = (rules: Rule[]): PageVectors => ({ width: 612, height: 792, rules, rects: [], whites: [], images: 0 });
const detect = (vec: PageVectors, words: Word[], guard = true) => detectFields(vec, words, 1, { notFormGuard: guard });

const SENTENCE = 'the measured pressure coefficients were compared with the predicted values from the panel method for each configuration'.split(' ');
/** Lines of running prose in one column: n lines of 10 ordinary words from x0, 11 pt apart, starting at y0. */
function prose(n: number, x0: number, y0: number): Word[] {
  const out: Word[] = [];
  for (let i = 0; i < n; i++) SENTENCE.slice(0, 10).forEach((t, j) => out.push(word(t, x0 + j * 28, y0 + i * 11, 24)));
  return out;
}
/** A plot frame: a grid of equal empty cells with numeric tick labels beside it. */
function plotFrame(x: number, y: number, rows: number, cols: number): { rules: Rule[]; words: Word[] } {
  const rules: Rule[] = [], words: Word[] = [];
  for (let i = 0; i <= rows; i++) rules.push(h(y + i * 30, x, x + cols * 40));
  for (let j = 0; j <= cols; j++) rules.push(v(x + j * 40, y, y + rows * 30));
  for (let i = 0; i < rows; i++) words.push(word(String(i * 5 - 10), x - 22, y + i * 30 + 11, 18, 8));
  return { rules, words };
}

describe('not-a-form guard', () => {
  it('suppresses the false slots of a research-paper page (prose, a plot frame with tick labels)', () => {
    const f = plotFrame(330, 400, 5, 6);
    const words = [...prose(24, 50, 60), ...prose(12, 330, 60), ...f.words, word('Figure', 330, 600, 30), word('1', 362, 600, 6), word('Time', 380, 600, 24), word('history', 408, 600, 36)];
    const without = detect(page(f.rules), words, false);
    expect(without.length).toBeGreaterThanOrEqual(10); // the plot frame is read as empty cells
    expect(detect(page(f.rules), words, true).length).toBe(0);
  });

  it('suppresses a grid of numbers (a data table with no captions)', () => {
    const f = plotFrame(100, 200, 8, 5);
    expect(detect(page(f.rules), f.words, false).length).toBeGreaterThanOrEqual(8);
    expect(detect(page(f.rules), f.words, true).length).toBe(0);
  });

  it('keeps underline-only pages (labelled write-on lines)', () => {
    const rules: Rule[] = [], words: Word[] = [];
    for (let i = 0; i < 6; i++) { rules.push(h(140 + i * 36, 140, 560)); words.push(word('Name:', 50, 131 + i * 36, 30)); }
    expect(detect(page(rules), words, true).length).toBe(detect(page(rules), words, false).length);
    expect(detect(page(rules), words, true).length).toBe(6);
  });

  it('keeps a page that mixes underlines and a captioned table', () => {
    const rules: Rule[] = [h(120, 140, 560), h(156, 140, 560)];
    const words: Word[] = [word('Name:', 50, 111, 30), word('Address:', 50, 147, 40)];
    for (let i = 0; i <= 3; i++) rules.push(h(250 + i * 30, 50, 530));
    for (let j = 0; j <= 4; j++) rules.push(v(50 + j * 120, 250, 340));
    for (let j = 0; j < 4; j++) words.push(word(['First', 'Last', 'Phone', 'Email'][j] + ' name', 54 + j * 120, 253, 60, 8));
    const on = detect(page(rules), words, true), off = detect(page(rules), words, false);
    expect(on.length).toBe(off.length);
    expect(on.length).toBeGreaterThanOrEqual(5);
  });

  it('keeps the few real entry areas of an instruction page', () => {
    const rules = [h(560, 140, 360), h(600, 140, 360)];
    const words = [...prose(30, 50, 60), word('Signature:', 50, 551, 52), word('Date:', 50, 591, 30)];
    const on = detect(page(rules), words, true), off = detect(page(rules), words, false);
    expect(proseProfile(words).proseLines).toBeGreaterThanOrEqual(14);
    expect(on.length).toBe(off.length);
    expect(on.length).toBe(2);
  });

  it('keeps numbered worksheet lines made of numbers and leaders', () => {
    const rules: Rule[] = [], words: Word[] = [];
    ['1a', '1b', '2', '3', '4a', '4b', '5', '6', '7'].forEach((n, i) => { words.push(word(n, 50, 100 + i * 24, 14)); rules.push(h(112 + i * 24, 80, 300)); });
    const on = detect(page(rules), words, true), off = detect(page(rules), words, false);
    expect(on.length).toBe(off.length);
    expect(on.length).toBeGreaterThanOrEqual(8);
  });

  it('drops a slot outside the page and leaves a clean verdict for an empty page', () => {
    const rules = [h(-4, 100, 300)]; // a ruling just above the top edge
    expect(detect(page(rules), [word('Name:', 50, -13, 30)], true).length).toBe(0);
    expect(notFormVerdict([], [])).toBeNull();
  });

  it('a long caption before a fill-in line counts as an entry cue (release form)', () => {
    const rules = [h(560, 330, 540), h(600, 330, 540)];
    const long = 'I hereby release the organisation from all claims arising out of my participation, signed'.split(' ');
    const words = [...prose(20, 50, 60), ...long.map((t, i) => word(t, 50 + i * 3, 551, 3)), ...long.map((t, i) => word(t, 50 + i * 3, 591, 3))];
    const off = detect(page(rules), words, false);
    expect(off.length).toBeGreaterThanOrEqual(1);
    expect(detect(page(rules), words, true).length).toBe(off.length);
  });

  it('is off by default: only slots outside the page are dropped', () => {
    const f = plotFrame(100, 200, 8, 5);
    const byDefault = detectFields(page(f.rules), f.words, 1, {});
    expect(byDefault.length).toBe(detect(page(f.rules), f.words, false).length);
    expect(byDefault.length).toBeGreaterThanOrEqual(8);
  });
});
