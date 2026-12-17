import { describe, expect, it } from 'vitest';
import { findTables, mergeContinued } from '../finder';
import { wordsFromRows } from './testWords';

const body = (n: number, y0: number): ReturnType<typeof wordsFromRows> =>
  wordsFromRows(Array.from({ length: n }, () => [['This is ordinary running text that fills the line from edge to edge here', 54] as [string, number]]), { y0, pitch: 12 });

describe('table finder', () => {
  it('finds a borderless table with a two-row header and keeps signs, exponents, fractions, units', () => {
    const rows: Array<Array<[string, number]>> = [
      [['Chord', 200], ['Radial', 260]],
      [['Airfoil', 70], ['Thickness', 120], ['Length', 200], ['Station', 260]],
      [['Airfoil 1', 70], ['15%', 120], ['−2.5', 200], ['1.5E-03', 260]],
      [['Airfoil 2', 70], ['13%', 120], ['2.5', 200], ['3 1/2', 260]],
      [['Airfoil 3', 70], ['11%', 120], ['12.5 lb', 200], ['1,181,245', 260]],
      [['Airfoil 4', 70], ['9%', 120], ['0.5', 200], ['1.0', 260]],
    ];
    const words = [...body(6, 40), ...wordsFromRows([[['Table 1: Test airfoils', 70]]], { y0: 130 }), ...wordsFromRows(rows, { y0: 150 })];
    const tables = findTables(words, { page: 1, pageWidth: 400, pageHeight: 600 });
    expect(tables).toHaveLength(1);
    const t = tables[0];
    expect(t.title).toBe('Table 1: Test airfoils');
    expect(t.columnCount).toBe(4);
    expect(t.header[2]).toBe('Chord Length');
    expect(t.header[3]).toBe('Radial Station');
    expect(t.rows).toHaveLength(4);
    expect(t.rows[0].map(c => c.text)).toEqual(['Airfoil 1', '15%', '-2.5', '1.5E-03']);
    expect(t.rows[0][2].value).toBe(-2.5);
    expect(t.rows[0][3].value).toBeCloseTo(0.0015);
    expect(t.rows[1][3].kind).toBe('fraction');
    expect(t.rows[2][2]).toMatchObject({ kind: 'quantity', unit: 'lb', value: 12.5 });
    expect(t.rows[2][3].value).toBe(1181245);
  });

  it('does not report running text as a table', () => {
    expect(findTables(body(20, 60), { page: 1, pageWidth: 400, pageHeight: 600 })).toEqual([]);
  });

  it('does not read a two-column page as one table', () => {
    const left = Array.from({ length: 12 }, (_, i) => [['The solver first finds the pressure over panels', 54], ['x' + i, 54]].slice(0, 1) as Array<[string, number]>);
    const right = Array.from({ length: 12 }, () => [['apply the equations and the velocity field values', 320] as [string, number]]);
    const words = [...wordsFromRows(left, { y0: 60 }), ...wordsFromRows(right, { y0: 60 })];
    expect(findTables(words, { page: 1, pageWidth: 612, pageHeight: 792 })).toEqual([]);
  });

  it('finds a table in one column of a two-column page', () => {
    const rows: Array<Array<[string, number]>> = [
      [['Item', 54], ['Value', 200]],
      [['Rotor refinement', 54], ['11', 210]],
      [['Time steps', 54], ['3000', 210]],
      [['Cutout radius', 54], ['0.389', 210]],
      [['Number of blades', 54], ['3', 210]],
    ];
    const prose = (x: number, n: number, y0: number) => wordsFromRows(Array.from({ length: n }, () => [['the quick brown fox jumps over the lazy dog again', x] as [string, number]]), { y0, pitch: 12 });
    const words = [...prose(54, 10, 60), ...wordsFromRows(rows, { y0: 190 }), ...prose(54, 10, 260), ...prose(330, 30, 60)];
    const tables = findTables(words, { page: 1, pageWidth: 612, pageHeight: 792 });
    expect(tables).toHaveLength(1);
    expect(tables[0].rows.map(r => r[1].text)).toEqual(['11', '3000', '0.389', '3']);
  });

  it('joins a table continued on the next page and drops the repeated header', () => {
    const header: Array<[string, number]> = [['Name', 60], ['Count', 200], ['Share', 280]];
    const mk = (n: number, start: number): Array<Array<[string, number]>> => Array.from({ length: n }, (_, i) => [['Item ' + (start + i), 60], [String(100 + start + i), 210], ['0.' + (10 + start + i), 280]] as Array<[string, number]>);
    const p1 = findTables(wordsFromRows([header, ...mk(5, 0)], { y0: 600 }), { page: 1, pageWidth: 400, pageHeight: 700 });
    const p2 = findTables(wordsFromRows([header, ...mk(5, 5)], { y0: 50 }), { page: 2, pageWidth: 400, pageHeight: 700 });
    expect(p1).toHaveLength(1);
    expect(p2).toHaveLength(1);
    const merged = mergeContinued([...p1, ...p2], { 1: 700, 2: 700 });
    expect(merged).toHaveLength(1);
    expect(merged[0].pages).toEqual([1, 2]);
    expect(merged[0].continued).toBe(true);
    expect(merged[0].rows).toHaveLength(10);
  });

  it('repairs a digit slip inside a numeric column', () => {
    const rows: Array<Array<[string, number]>> = [
      [['Town', 60], ['Count', 220]],
      [['Alpha', 60], ['1,419', 220]],
      [['Beta', 60], ['8,O47', 220]],
      [['Gamma', 60], ['1,216', 220]],
      [['Delta', 60], ['343', 220]],
    ];
    const t = findTables(wordsFromRows(rows, { y0: 100 }), { page: 1, pageWidth: 400, pageHeight: 600 })[0];
    expect(t.rows[1][1]).toMatchObject({ text: '8,047', raw: '8,O47', value: 8047 });
  });
});

describe('ruled tables', () => {
  it('assigns words to cells from ruling lines, even with tight text', async () => {
    const { findRuledTables } = await import('../ruled');
    const hs = [100, 120, 140, 160, 180].map(y => ({ at: y, from: 50, to: 350 }));
    const vs = [50, 150, 250, 350].map(x => ({ at: x, from: 100, to: 180 }));
    const cell = (text: string, col: number, row: number) => wordsFromRows([[[text, 50 + col * 100 + 6]]], { y0: 100 + row * 20 + 4 });
    const words = [
      ...cell('Item', 0, 0), ...cell('Count', 1, 0), ...cell('Share', 2, 0),
      ...cell('Corn', 0, 1), ...cell('1,419', 1, 1), ...cell('0.25', 2, 1),
      ...cell('Wheat', 0, 2), ...cell('8,O47', 1, 2), ...cell('0.5', 2, 2),
      ...cell('Rye', 0, 3), ...cell('343', 1, 3), ...cell('1.0', 2, 3),
    ];
    const t = findRuledTables(words, { horizontal: hs, vertical: vs }, { page: 1, pageWidth: 400, pageHeight: 300 });
    expect(t).toHaveLength(1);
    expect(t[0].ruled).toBe(true);
    expect(t[0].header).toEqual(['Item', 'Count', 'Share']);
    expect(t[0].rows.map(r => r.map(c => c.text))).toEqual([['Corn', '1,419', '0.25'], ['Wheat', '8,047', '0.5'], ['Rye', '343', '1.0']]);
    expect(t[0].rows[1][1].raw).toBe('8,O47');
  });
});
