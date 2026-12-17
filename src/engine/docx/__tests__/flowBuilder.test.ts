import { describe, expect, it } from 'vitest';
import { lineWords, makePage, word } from '../../outline/__tests__/fixtures';
import type { Word } from '../../doc/model';
import { buildFlow } from '../flowBuilder';
import { runsText, type FlowBlock } from '../flow';

const para = (prefix: string, n: number, x: number, y: number, h = 11, pitch = 15, tail = 'alpha beta gamma delta epsilon zeta eta theta'): Word[] =>
  Array.from({ length: n }, (_, i) => lineWords(`${prefix}${i + 1} ${tail}`, x, y + i * pitch, h)).flat();
const SHORT = 'alpha beta gamma delta';

const texts = (blocks: FlowBlock[], kind: string) => blocks.filter(b => b.kind === kind).map(b => ('runs' in b && b.runs ? runsText(b.runs) : ''));

describe('flow builder', () => {
  it('reads two columns left then right, splitting paragraphs at gaps and joining hyphenated words', () => {
    const left = [...para('L', 6, 72, 100, 11, 15, SHORT), ...lineWords('ending with a con-', 72, 190), ...lineWords('tinued word here', 72, 205)];
    const leftTwo = [...para('M', 6, 72, 240, 11, 15, SHORT)];
    const right = para('R', 8, 330, 100, 11, 15, SHORT);
    // pad so the page has enough lines for gutter detection
    const more = para('N', 6, 330, 240, 11, 15, SHORT);
    const page = makePage(1, [...left, ...leftTwo, ...right, ...more]);
    const flow = buildFlow([page], { headings: [] });
    const paragraphs = texts(flow.blocks, 'paragraph');
    const joined = paragraphs.join('\n');
    expect(joined.indexOf('L1 ')).toBeLessThan(joined.indexOf('R1 '));
    expect(joined.indexOf('M1 ')).toBeLessThan(joined.indexOf('R1 '));
    expect(joined).toContain('continued word here');
    expect(joined).not.toContain('con-');
    expect(paragraphs.length).toBeGreaterThanOrEqual(3);
  });

  it('puts detected headings in as heading blocks, with the heading line text', () => {
    const page = makePage(1, [...lineWords('CHAPTER I', 200, 100, 20), ...para('A', 5, 72, 160)]);
    const flow = buildFlow([page], { headings: [{ page: 1, text: 'CHAPTER I', level: 1, box: { x: 200, y: 100, w: 90, h: 20 }, confidence: 1, signals: [] }] });
    expect(flow.blocks[0]).toMatchObject({ kind: 'heading', level: 1 });
    expect(texts(flow.blocks, 'paragraph').join(' ')).not.toContain('CHAPTER');
  });

  it('turns an indented block into a quote', () => {
    const words = [...para('P', 4, 72, 100), ...para('Q', 3, 120, 175, 11, 15, 'alpha beta gamma delta'), ...para('S', 4, 72, 235)];
    const page = makePage(1, words);
    const flow = buildFlow([page], { headings: [] });
    expect(flow.blocks.map(b => b.kind)).toContain('quote');
    expect(texts(flow.blocks, 'quote')[0]).toContain('Q1');
  });

  it('links a footnote to its marker and keeps it out of the body', () => {
    const body = para('B', 8, 72, 100);
    const withMark = body.map(w => (w.text === 'B2' ? { ...w, text: 'B21' } : w)); // "B2" + footnote mark 1
    const note = lineWords('1 The footnote text goes here', 72, 690, 8);
    const page = makePage(1, [...withMark, ...note]);
    const flow = buildFlow([page], { headings: [] });
    expect(flow.footnotes).toHaveLength(1);
    expect(runsText(flow.footnotes[0].runs)).toContain('The footnote text goes here');
    const refs = flow.blocks.flatMap(b => ('runs' in b && b.runs ? b.runs : [])).filter(r => r.noteId === 1);
    expect(refs).toHaveLength(1);
    expect(texts(flow.blocks, 'paragraph').join(' ')).not.toContain('footnote text');
  });

  it('keeps a display equation as Unicode with sub and superscripts and a LaTeX copy', () => {
    const eq = [
      word('y', 200, 300, 11), word('=', 212, 300, 11), word('α', 224, 300, 11),
      word('x', 240, 300, 11), word('2', 247, 300, 8, { baselineShift: -4 }), // superscript: raised baseline
      word('+', 262, 300, 11), word('β', 274, 300, 11), word('1', 284, 305, 8, { baselineShift: 3 }), // subscript
      word('(3)', 500, 300, 11),
    ];
    const page = makePage(1, [...para('B', 5, 72, 100), ...eq, ...para('C', 5, 72, 340)]);
    const flow = buildFlow([page], { headings: [] });
    const equation = flow.blocks.find(b => b.kind === 'equation');
    expect(equation).toBeTruthy();
    if (equation?.kind !== 'equation') throw new Error('no equation');
    expect(equation.number).toBe(3);
    expect(equation.runs).toBeTruthy();
    const text = runsText(equation.runs!);
    expect(text).toContain('α');
    expect(text).toContain('β');
    // a superscript with a Unicode form is written as that character, so the text keeps it when copied or searched
    expect(text).toContain('x²');
    expect(equation.runs!.some(r => r.sub && r.text.includes('1'))).toBe(true);
    expect(equation.latex).toContain('\\alpha');
    expect(equation.latex).toContain('^{2}');
    expect(equation.latex).toContain('_{1}');
  });

  it('sends a stacked fraction to the picture fallback with a placeholder number', () => {
    const stacked = [
      ...lineWords('a b', 220, 290, 11), // numerator
      ...lineWords('= c', 150, 306, 11), // main row
      ...lineWords('d e', 220, 322, 11), // denominator
      word('(7)', 500, 306, 11),
    ];
    const page = makePage(1, [...para('B', 5, 72, 100), ...stacked, ...para('C', 5, 72, 360)]);
    const flow = buildFlow([page], { headings: [] });
    const equation = flow.blocks.find(b => b.kind === 'equation');
    expect(equation?.kind).toBe('equation');
    if (equation?.kind === 'equation') {
      expect(equation.runs).toBeUndefined();
      expect(equation.number).toBe(7);
      expect(equation.box.h).toBeGreaterThan(30);
      // the text is kept beside the picture so symbols stay searchable
      expect(runsText(equation.fallbackText ?? [])).toContain('a b');
    }
  });

  it('finds a table of three or more columns and keeps its cells', () => {
    const rows = [['Name', 'Count', 'Total'], ['Ann', '4', '9'], ['Bob', '5', '12'], ['Cy', '6', '15']];
    const words = rows.flatMap((r, i) => r.flatMap((cell, c) => lineWords(cell, 100 + c * 120, 300 + i * 16)));
    const page = makePage(1, [...para('B', 5, 72, 100), ...words]);
    const flow = buildFlow([page], { headings: [] });
    const table = flow.blocks.find(b => b.kind === 'table');
    expect(table?.kind).toBe('table');
    if (table?.kind === 'table') {
      expect(table.rows[0]).toEqual(['Name', 'Count', 'Total']);
      expect(table.rows).toHaveLength(4);
    }
  });

  it('marks a figure caption as a caption block', () => {
    const page = makePage(1, [...para('B', 4, 72, 100), ...lineWords('Figure 2. The test rig in use', 72, 200), ...para('C', 4, 72, 240)]);
    const flow = buildFlow([page], { headings: [] });
    expect(flow.blocks.some(b => b.kind === 'caption' && b.label === 'Figure')).toBe(true);
  });

  it('sets brackets, commas and ellipses the way a typesetter would, and joins accents to their letters', () => {
    // "y = [ y1 , y2 ,..., yN ]" as the text layer splits it; ĉ is "c" with a separate hat glyph above.
    const w = (t: string, x: number, y = 300, h = 11, shift = 0) => word(t, x, y, h, { w: Math.max(3, t.length * 5), baselineShift: shift });
    const words = [
      ...para('B', 3, 72, 100),
      w('y', 100), w('=', 110), w('[', 120), w('y', 126), w('1', 132, 304, 7, 3), w(',', 138), w('y', 144), w('2', 150, 304, 7, 3), w(',...,', 156), w('y', 175), w('N', 181, 304, 7, 3), w(']', 190),
      w('=', 197), w('c', 207), w('ˆ', 208, 297, 11),
    ];
    const flow = buildFlow([makePage(1, words)], { headings: [] });
    const text = flow.blocks.map(b => ('runs' in b && b.runs ? runsText(b.runs) : '')).join('\n');
    expect(text).toContain('[y1, y2, ..., yN]');
    expect(text).toContain('ĉ');
  });

  it('writes the summation sign as a capital sigma and reads "x10" after a number as a times sign in scans', () => {
    const digital = buildFlow([makePage(1, [...para('B', 3, 72, 100), ...lineWords('a = ∑ b', 72, 200)])], { headings: [] });
    expect(JSON.stringify(digital.blocks)).toContain('Σ');
    const scanPage = { ...makePage(1, [...para('B', 4, 72, 100), ...lineWords('flux 3 x10 W per area', 72, 200)]), kind: 'scan' as const };
    const flow = buildFlow([scanPage], { headings: [] });
    expect(JSON.stringify(flow.blocks)).toContain('3 ×10');
  });

  it('puts a symbol and its meaning back on one line in a nomenclature list', () => {
    const rows = [['b', 'wing span, ft'], ['V', 'airspeed, ft per second'], ['α', 'angle of attack, rad'], ['β', 'sideslip angle, rad']];
    const words = rows.flatMap((r, i) => [...lineWords(r[0], 72, 300 + i * 16), ...lineWords(r[1], 150, 300 + i * 16)]);
    const flow = buildFlow([makePage(1, [...para('B', 5, 72, 100), ...words])], { headings: [] });
    const paras = texts(flow.blocks, 'paragraph');
    expect(paras).toContain('b wing span, ft');
    expect(paras).toContain('β sideslip angle, rad');
  });
});
