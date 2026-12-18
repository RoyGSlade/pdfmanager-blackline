import { describe, expect, it } from 'vitest';
import { lineWords, makePage, word } from '../../outline/__tests__/fixtures';
import type { Word } from '../../doc/model';
import { buildFlow, repairUnitExponent } from '../flowBuilder';
import { runsText, type FlowBlock } from '../flow';
import { toLatex } from '../math';
import { attachAccents } from '../mathLayout';

const para = (prefix: string, n: number, x: number, y: number): Word[] =>
  Array.from({ length: n }, (_, i) => lineWords(`${prefix}${i + 1} alpha beta gamma delta epsilon zeta eta theta`, x, y + i * 15, 11)).flat();

/** One glyph of an equation: advance width w, sitting on baseline `base`, font size h. */
const g = (text: string, x: number, base: number, h = 10, w = 5): Word => ({ text, box: { x, y: base - h * 0.8, w, h }, confidence: 100, baseline: base, source: 'textLayer' });

const eqText = (blocks: FlowBlock[]): string[] => blocks.flatMap(b => (b.kind === 'equation' ? [runsText(b.runs ?? b.fallbackText ?? [])] : []));
const equations = (words: Word[]) => buildFlow([makePage(1, [...para('B', 4, 72, 100), ...words, ...para('C', 4, 72, 360)])], { headings: [] });

describe('equation layout from glyph geometry', () => {
  it('sets a space where the typeset gap is a space and none where glyphs touch ("PᵀP" against "Pᵀ y")', () => {
    // P T P with the superscript close, then P T and a clear gap before y
    const words = [g('P', 150, 300, 10, 6), g('T', 156.5, 296.5, 9, 5), g('P', 163.2, 300, 10, 6), g('=', 175, 300, 10, 5.5), g('P', 186, 300, 10, 6), g('T', 192.5, 296.5, 9, 5), g('y', 200, 300, 10, 4.4), g('(1)', 400, 300, 10, 11)];
    const [text] = eqText(equations(words).blocks);
    expect(text).toBe('PᵀP = Pᵀ y');
  });

  it('sets no space after a bracket with a superscript unless asked (the rule is off by default, review round 5b)', () => {
    // [ P ] ⁻¹ P, with the second P touching the superscript
    const words = [g('[', 150, 300, 10, 3), g('P', 153.5, 300, 10, 6), g(']', 160, 300, 10, 3), g('−1', 163.5, 296.5, 9, 7), g('P', 171, 300, 10, 6), g('(9)', 400, 300, 10, 11)];
    const page = makePage(1, [...para('B', 4, 72, 100), ...words, ...para('C', 4, 72, 360)]);
    expect(eqText(buildFlow([page], { headings: [] }).blocks)[0]).toBe('[P]⁻¹P');
    expect(eqText(buildFlow([page], { headings: [], bracketScriptSpace: true }).blocks)[0]).toBe('[P]⁻¹ P');
  });

  it('puts a space before a comma only when the page leaves a real gap', () => {
    const words = [g('0', 150, 300), g(',', 170, 300, 10, 2.5), g('i', 182, 300, 10, 3), g(',', 186, 300, 10, 2.5), g('j', 192, 300, 10, 3), g('=', 200, 300, 10, 5.5), g('1', 209, 300), g('(2)', 400, 300, 10, 11)];
    const [text] = eqText(equations(words).blocks);
    expect(text).toBe('0 , i, j = 1');
  });

  it('writes a subscript before a superscript on the same base', () => {
    // the T is first in x order but the j is a subscript: the reading is pⱼᵀ
    const words = [g('p', 150, 300, 10, 5), g('T', 155.5, 296.6, 9, 5), g('j', 156.2, 304.4, 9, 2.5), g('=', 170, 300, 10, 5.5), g('0', 180, 300), g('(3)', 400, 300, 10, 11)];
    const blocks = equations(words).blocks;
    expect(eqText(blocks)[0]).toBe('pjᵀ = 0');
  });

  it('keeps a stacked fraction in reading order as numerator/denominator and leaves the equation number out of it', () => {
    const words = [
      g('x', 150, 300, 10, 5), g('=', 158, 300, 10, 5.5),
      g('a', 170, 293.7, 10, 5), g('+', 176, 293.7, 10, 5.5), g('b', 183, 293.7, 10, 5),
      g('c', 172, 307.7, 10, 5), g('d', 180, 307.7, 10, 5),
      g('+', 195, 300, 10, 5.5), g('y', 205, 300, 10, 4.4), g('(4)', 400, 300, 10, 11),
    ];
    const flow = equations(words);
    const eq = flow.blocks.find(b => b.kind === 'equation');
    expect(eq?.kind).toBe('equation');
    if (eq?.kind !== 'equation') return;
    expect(eq.number).toBe(4);
    const text = runsText(eq.fallbackText ?? eq.runs ?? []);
    expect(text).toBe('x = (a + b)/(c d) + y');
    expect(text).not.toContain('(4)');
    // nothing of the equation leaks into a paragraph
    expect(flow.blocks.filter(b => b.kind === 'paragraph').map(b => runsText((b as { runs: { text: string }[] }).runs)).join(' ')).not.toContain('(c d)');
  });

  it('writes limits above and below a big operator as Σ(j=1 to n)', () => {
    const words = [
      g('J', 150, 300, 10, 5), g('=', 158, 300, 10, 5.5),
      g('Σ', 170, 303, 14, 10),
      g('n', 173, 290, 9, 4.5),
      g('j', 171, 316, 9, 2.5), g('=', 174, 316, 9, 4.9), g('1', 179, 316, 9, 4.5),
      g('y', 186, 300, 10, 4.4), g('(5)', 400, 300, 10, 11),
    ];
    const [text] = eqText(equations(words).blocks);
    expect(text).toBe('J = Σ(j=1 to n) y');
  });

  it('attaches a hat that sits on its own text row to the letter under it, even in running prose', () => {
    // "where J is the cost" with the hat glyph a row above J: no stray hat line, J becomes Ĵ
    const prose = lineWords('where J is the cost calculated from the data', 72, 300, 10);
    const jx = prose[1].box.x;
    const hat = g('ˆ', jx + 0.5, 308 - 3, 10, 3.3);
    hat.box.y = 300 - 3.1; // above the letter's box
    const page = makePage(1, [...para('B', 4, 72, 100), ...prose, hat, ...para('C', 4, 72, 360)]);
    const fixed = attachAccents(page);
    expect(fixed.words.find(w => w.text === 'Ĵ')).toBeTruthy();
    expect(fixed.words.some(w => w.text === 'ˆ')).toBe(false);
    const flow = buildFlow([page], { headings: [] });
    const text = flow.blocks.map(b => ('runs' in b && b.runs ? runsText(b.runs) : '')).join('\n');
    expect(text).toContain('where Ĵ is the cost');
    expect(text).not.toMatch(/^ˆ$/m);
  });

  it('keeps an equation that a tall bracket merged with the other column out of that column\'s paragraph', () => {
    const left = Array.from({ length: 8 }, (_, i) => lineWords(`L${i + 1} alpha beta gamma delta`, 72, 100 + i * 15)).flat();
    const right = Array.from({ length: 14 }, (_, i) => lineWords(`R${i + 1} alpha beta gamma delta`, 330, 100 + i * 15)).flat();
    // left-column equation: a tall bracket (h 26) makes the line splitter allow a 32 pt gap, so the tag and the right column's text join it
    const eq = [g('y', 190, 320, 10, 5), g('=', 199, 320, 10, 5.5), word('[', 210, 306, 26, { w: 4 }), g('P', 216, 320, 10, 6), g('x', 224, 320, 10, 5), g('z', 231, 320, 10, 5), word(']', 239, 306, 26, { w: 4 }), g('(6)', 262, 320, 10, 11)];
    const right2 = lineWords('R15 alpha beta gamma delta', 304, 316, 10);
    const flow = buildFlow([makePage(1, [...left, ...right, ...eq, ...right2])], { headings: [] });
    const eqBlock = flow.blocks.find(b => b.kind === 'equation');
    expect(eqBlock?.kind === 'equation' && eqBlock.number).toBe(6);
    const paras = flow.blocks.filter(b => b.kind === 'paragraph').map(b => runsText((b as { runs: { text: string }[] }).runs));
    expect(eqText(flow.blocks).join(' ')).not.toContain('R15');
    expect(paras.some(t => t.includes('R15'))).toBe(true);
    expect(paras.some(t => t.includes('R15') && t.includes('(6)'))).toBe(false);
    expect(paras.some(t => t.includes('R15') && /[=\[]/.test(t))).toBe(false);
  });
});

describe('Markdown / LaTeX of accents', () => {
  it('writes a letter with a combining mark as a LaTeX accent command, and keeps ≠', () => {
    expect(toLatex('ĉ')).toBe('\\hat{c}');
    expect(toLatex('ȳ')).toBe('\\bar{y}');
    expect(toLatex('i ≠ j')).toBe('i \\ne j');
  });
});

describe('scan unit exponents (opt-in)', () => {
  it('writes a dropped exponent back only when asked', () => {
    expect(repairUnitExponent('m3/s', '0.008')).toBe('m³/s');
    expect(repairUnitExponent('m3/s', 'flow')).toBe('m3/s');
    expect(repairUnitExponent('m™3/s', '0.04')).toBe('m^3/s');
    const scan = { ...makePage(1, [...para('B', 4, 72, 100), ...lineWords('flow 0.008 m3/s here', 72, 200)]), kind: 'scan' as const };
    const text = (flow: ReturnType<typeof buildFlow>) => flow.blocks.map(b => ('runs' in b && b.runs ? runsText(b.runs) : '')).join('\n');
    expect(text(buildFlow([scan], { headings: [] }))).toContain('m3/s');
    expect(text(buildFlow([scan], { headings: [], repairScanUnits: true }))).toContain('m³/s');
  });
});
