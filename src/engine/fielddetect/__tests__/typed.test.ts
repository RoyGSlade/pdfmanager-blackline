import { describe, expect, it } from 'vitest';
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
    expect(stack).toHaveLength(1);
    expect(stack[0].multiline).toBe(true);
    expect(stack[0].box.h).toBeGreaterThan(50);
  });

  it('"[ ]", "( )" and "[_]" become check boxes; bracketed prose does not', () => {
    const words = [word('[', 50, 100, 3), word(']', 55, 100, 3), word('Yes', 62, 100, 18), word('( )', 100, 100, 8), word('[_]', 130, 100, 9), word('[like', 160, 100, 24), word('this]', 186, 100, 24)];
    const f = run(words).filter(x => x.kind === 'checkbox');
    expect(f).toHaveLength(3);
    expect(f.every(x => Math.abs(x.box.w - x.box.h) < 1)).toBe(true);
  });

  it('a symbol-font square typed as "q" is a check box, a plain "q" is not', () => {
    expect(findTypedCheckboxes([word('q', 50, 100, 8, 9, { symbolFont: 'ZapfDingbats' })]).boxes).toHaveLength(1);
    expect(findTypedCheckboxes([word('q', 50, 100, 8)]).boxes).toHaveLength(0);
  });
});
