import { describe, expect, it } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { nodePlatform } from '../../platform/node';
import { makeFillable, nameFields } from '../fillable';
import { glyphW } from '../../ocr/textLayer';
import { detectFields } from '../detect';
import { findTypedCheckboxes, splitUnderscoreRuns } from '../typed';
import type { PageVectors } from '../vector';
import type { Word } from '../../doc/model';

const word = (text: string, x: number, y: number, w: number, hh = 9, extra: Partial<Word> = {}): Word => ({ text, box: { x, y, w, h: hh }, confidence: 100, baseline: y + hh, source: 'textLayer', ...extra } as Word);
const page = (): PageVectors => ({ width: 612, height: 792, rules: [], rects: [], whites: [], images: 0 });
const run = (words: Word[]) => detectFields(page(), words, 1, { notFormGuard: false });

describe('typed fields', () => {
  it('splits an underscore run glued to its label', () => {
    const parts = splitUnderscoreRuns([word('Address:__________', 50, 100, 90)]);
    expect(parts.map(p => p.text)).toEqual(['Address:', '__________']);
    expect(parts[1].box.x).toBeGreaterThan(80);
  });

  it('a typed underscore line is one field, stacked lines are one multi-line field', () => {
    const one = run([word('Name:', 50, 100, 30), word('________________', 85, 100, 160)]).filter(f => f.kind === 'text');
    expect(one).toHaveLength(1);
    const lines = [0, 1, 2].map(i => word('________________________', 50, 200 + i * 18, 300));
    const stack = run([word('Comments:', 50, 180, 50), ...lines]).filter(f => f.kind === 'text');
    expect(stack).toHaveLength(3);
    expect(new Set(stack.map(f => f.group)).size).toBe(1);
    nameFields(stack);
    expect(stack.map(f => f.name)).toEqual(['Comments 1', 'Comments 2', 'Comments 3']);
  });

  it('"[ ]", "( )" and "[_]" become check boxes; bracketed prose does not', () => {
    const words = [word('[', 50, 100, 3), word(']', 55, 100, 3), word('Yes', 62, 100, 18), word('( )', 100, 100, 8), word('[_]', 130, 100, 9), word('[like', 160, 100, 24), word('this]', 186, 100, 24)];
    const f = run(words).filter(x => x.kind === 'checkbox');
    expect(f).toHaveLength(3);
    expect(f.every(x => x.box.w > 6 && x.box.h > 8)).toBe(true);
  });

  it('a symbol-font square typed as "q" is a check box, a plain "q" is not', () => {
    expect(findTypedCheckboxes([word('q', 50, 100, 8, 9, { symbolFont: 'ZapfDingbats' })]).boxes).toHaveLength(1);
    // The Symbol font's q, o, p, r are Greek letters (theta, omicron, pi, rho), not boxes.
    expect(findTypedCheckboxes([word('q', 50, 100, 8, 9, { symbolFont: 'Symbol' })]).boxes).toHaveLength(0);
    expect(findTypedCheckboxes([word('q', 50, 100, 8)]).boxes).toHaveLength(0);
  });

  it('a typed date "____ / ____ / ________" is one field', () => {
    const f = run([word('Date:', 50, 100, 28), word('____', 80, 100, 21), word('/', 104, 100, 3), word('____', 110, 100, 21), word('/', 134, 100, 3), word('________', 140, 100, 42)]).filter(x => x.kind === 'text');
    expect(f).toHaveLength(1);
    expect(f[0].box.w).toBeGreaterThan(95);
  });

  it('a typed box inside a ruled cell is the field, not the whole cell', () => {
    const vec: PageVectors = { width: 612, height: 792, rects: [], whites: [], images: 0, rules: [
      { dir: 'h', at: 90, from: 50, to: 350, width: 0.6 }, { dir: 'h', at: 140, from: 50, to: 350, width: 0.6 },
      { dir: 'v', at: 50, from: 90, to: 140, width: 0.6 }, { dir: 'v', at: 350, from: 90, to: 140, width: 0.6 }] };
    const f = detectFields(vec, [word('[', 60, 110, 3), word(']', 65, 110, 3), word('Yes', 72, 110, 18)], 1, { notFormGuard: false });
    expect(f.filter(x => x.kind === 'checkbox')).toHaveLength(1);
    expect(f.filter(x => x.kind === 'text' && x.box.w > 100)).toHaveLength(0);
  });

  it("places an inline token and an underscore run with the PDF's own font widths, not Helvetica's", async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.TimesRoman);
    const page = doc.addPage([612, 792]);
    const size = 9.5;
    // The text is shown unkerned, so the advance is the plain sum of the glyph widths.
    const adv = (t: string) => [...t].reduce((a, c) => a + font.widthOfTextAtSize(c, size), 0);
    const lead = 'asess seasonal erase assess cease easeness seeress? ';
    const lead2 = 'Wide Mmmm WWWW MMMM label: ';
    page.drawText(lead + '[ ] 1234567890 1234567890 [ ] No', { x: 50, y: 700, size, font });
    page.drawText(lead2 + '________________', { x: 50, y: 650, size, font });
    const { fields } = await makeFillable(nodePlatform, await doc.save(), { ocr: 'off' });
    const wantTick = 50 + adv(lead) - 1.5;
    const tick = fields.filter(f => f.kind === 'checkbox').sort((a, b) => a.box.x - b.box.x)[0];
    expect(Math.abs(tick.box.x - wantTick)).toBeLessThan(1);
    // Helvetica proportions would have put the token well away from there.
    const helv = (t: string) => [...t].reduce((a, c) => a + glyphW(c), 0);
    const total = adv(lead + '[ ] 1234567890 1234567890 [ ] No');
    const helvX = 50 + total * helv(lead) / helv(lead + '[ ] 1234567890 1234567890 [ ] No') - 1.5;
    expect(Math.abs(helvX - wantTick)).toBeGreaterThan(5);
    const wantRun = 50 + adv(lead2);
    const line = fields.filter(f => f.kind === 'text').find(f => f.box.y > 120 && f.box.y < 150);
    expect(line).toBeDefined();
    expect(Math.abs(line!.box.x - wantRun)).toBeLessThan(1.5);
  });

  it('parenthesised prose and equation numbers are not check boxes', () => {
    const cases: Word[][] = [
      [word('(', 50, 100, 3), word('c', 54, 100, 4), word('_', 58, 100, 4), word('m', 62, 100, 6), word(')', 69, 100, 3)],
      [word('(c_m)', 50, 100, 20)],
      [word('(32)', 50, 100, 16)],
      [word('(', 50, 100, 3), word('32', 54, 100, 9), word(')', 64, 100, 3)],
      [word('[1]', 50, 100, 10)],
      [word('(', 50, 100, 3), word('a', 54, 100, 4), word(')', 59, 100, 3)],
      [word('[', 50, 100, 3), word('see', 54, 100, 14), word(']', 69, 100, 3)],
    ];
    for (const words of cases) expect(findTypedCheckboxes(words).boxes, words.map(w => w.text).join(' ')).toHaveLength(0);
    expect(findTypedCheckboxes([word('(', 50, 100, 3), word(')', 56, 100, 3)]).boxes).toHaveLength(1);
    expect(findTypedCheckboxes([word('[', 50, 100, 3), word('_', 54, 100, 4), word(']', 59, 100, 3)]).boxes).toHaveLength(1);
  });

  it('evenly spaced full-width answer lines: one field each (grouped) by default, one tall field with eachAnswerLine off', () => {
    const lines = [0, 1, 2].map(i => word('_'.repeat(90), 60, 200 + i * 18, 450));
    const words = [word('Please', 60, 180, 30), word('describe', 95, 180, 40), word('the', 140, 180, 20), word('damage', 165, 180, 40), word('in', 210, 180, 10), word('full:', 225, 180, 25), ...lines];
    const union = detectFields(page(), words, 1, { notFormGuard: false, eachAnswerLine: false }).filter(f => f.kind === 'text');
    expect(union).toHaveLength(1);
    const each = run(words).filter(f => f.kind === 'text');
    expect(each).toHaveLength(3);
    expect(each.every(f => f.box.h < 20)).toBe(true);
    expect(new Set(each.map(f => f.group)).size).toBe(1);
    expect(each.map(f => f.line)).toEqual([1, 2, 3]);
  });

  it('a cell that holds only typed tick boxes and their labels has no text slot left over', () => {
    const vec: PageVectors = { width: 612, height: 792, rects: [], whites: [], images: 0, rules: [
      { dir: 'h', at: 90, from: 50, to: 550, width: 0.6 }, { dir: 'h', at: 114, from: 50, to: 550, width: 0.6 },
      { dir: 'v', at: 50, from: 90, to: 114, width: 0.6 }, { dir: 'v', at: 550, from: 90, to: 114, width: 0.6 }] };
    const f = detectFields(vec, [word('May', 60, 98, 20), word('we', 84, 98, 12), word('contact?', 100, 98, 36), word('[', 140, 98, 3), word(']', 144, 98, 3), word('Yes', 152, 98, 16)], 1, { notFormGuard: false });
    expect(f.filter(x => x.kind === 'text')).toHaveLength(0);
    expect(f.filter(x => x.kind === 'checkbox')).toHaveLength(1);
  });

  it('a ruled piece and a typed underscore tail on one baseline are one field; two drawn pieces stay two', () => {
    const rule = (at: number, from: number, to: number) => ({ dir: 'h' as const, at, from, to, width: 0.6 });
    const label = [word('Employer', 54, 100, 40)];
    const joined = detectFields({ ...page(), rules: [rule(109, 100, 380)] }, [...label, word('__________________', 385, 100, 110)], 1, { notFormGuard: false }).filter(f => f.kind === 'text');
    expect(joined).toHaveLength(1);
    expect(joined[0].box.x).toBeLessThan(105);
    expect(joined[0].box.x + joined[0].box.w).toBeGreaterThan(490);
    const two = detectFields({ ...page(), rules: [rule(109, 100, 250), rule(109, 258, 400)] }, label, 1, { notFormGuard: false }).filter(f => f.kind === 'text');
    expect(two).toHaveLength(2);
    // printed text on the baseline between the pieces keeps them apart
    const split = detectFields({ ...page(), rules: [rule(109, 100, 250)] }, [...label, word('Phone:', 256, 100, 30), word('__________________', 290, 100, 110)], 1, { notFormGuard: false }).filter(f => f.kind === 'text');
    expect(split).toHaveLength(2);
  });

  it('an equation number whose digits are missing (a bracket pair alone at the right end of a row) is not a check box', () => {
    const eq = [word('lift', 60, 100, 20), word('(', 530, 100, 3), word(')', 543, 100, 3)];
    expect(findTypedCheckboxes(eq, 612).boxes).toHaveLength(0);
    const choice = [word('(', 530, 100, 3), word(')', 534, 100, 3), word('Yes', 540, 100, 16)];
    expect(findTypedCheckboxes(choice, 612).boxes).toHaveLength(1);
    const left = [word('(', 60, 100, 3), word(')', 64, 100, 3)];
    expect(findTypedCheckboxes(left, 612).boxes).toHaveLength(1);
  });
});
