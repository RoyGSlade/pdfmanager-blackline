import { describe, expect, it } from 'vitest';
import { findTables, fixHeaderGlyphs } from '../finder';
import { wordsFromRows } from './testWords';

// columns at x = 70, 130, 190, 250, 310, 370 (each cell ~30 pt wide)
const names: Array<[string, number]> = [['Item', 70], ['Twist', 130], ['Size', 190], ['dX', 250], ['dY', 310], ['dZ', 370]];
const data = (n: number): Array<Array<[string, number]>> => Array.from({ length: n }, (_, i) => [[`Row ${i + 1}`, 70], ['1.25', 130], ['5.45', 190], [`${i}.30`, 250], ['0', 310], ['2.50', 370]]);
const dims = { page: 1, pageWidth: 500, pageHeight: 600 };

describe('group (spanning) headers', () => {
  it('keeps a centred label over three columns as its own header row and joins it per column', () => {
    const words = wordsFromRows([[['Offset Position', 280]], names, ...data(5)], { y0: 100, pitch: 12 });
    const t = findTables(words, dims)[0];
    expect(t.headerRows).toHaveLength(2);
    expect(t.headerRows[0]).toEqual(['', '', '', 'Offset Position', 'Offset Position', 'Offset Position']);
    expect(t.header.slice(0, 3)).toEqual(['Item', 'Twist', 'Size']);
    expect(t.header.slice(3)).toEqual(['Offset Position dX', 'Offset Position dY', 'Offset Position dZ']);
    expect(t.rows).toHaveLength(5);
  });

  it('assigns a label over two columns to those two only', () => {
    const words = wordsFromRows([[['Combined Totals', 132]], names, ...data(5)], { y0: 100, pitch: 12 });
    const t = findTables(words, dims)[0];
    expect(t.headerRows[0].map(Boolean)).toEqual([false, true, true, false, false, false]);
  });

  it('does not take a one-column label, a wrapped caption line, a sentence or a table-wide title as a group', () => {
    const rows = (label: string, x: number) => findTables(wordsFromRows([[[label, x]], names, ...data(5)], { y0: 100, pitch: 12 }), dims)[0];
    expect(rows('Weight', 124).headerRows).toHaveLength(1);
    expect(rows('Results are listed below.', 70).headerRows).toHaveLength(1);
    expect(rows('Blade Geometry Overview Of Everything We Measured Here', 70).headerRows).toHaveLength(1);
    const cap = wordsFromRows([[['Table 2: Offsets at various', 70]], [['Radial Stations', 190]], names, ...data(5)], { y0: 100, pitch: 12 });
    const t = findTables(cap, dims)[0];
    expect(t.headerRows).toHaveLength(1);
    expect(t.title).toContain('Table 2');
  });

  it('does not take a label that sits far above the table', () => {
    const words = [...wordsFromRows([[['Offset Position', 280]]], { y0: 60 }), ...wordsFromRows([names, ...data(5)], { y0: 100, pitch: 12 })];
    expect(findTables(words, dims)[0].headerRows).toHaveLength(1);
  });
});

describe('header glyph repair', () => {
  it('reads a lone cent sign or one after a decimal as the letter c, unless the table has money', () => {
    expect(fixHeaderGlyphs('¢ (in)')).toBe('c (in)');
    expect(fixHeaderGlyphs('0.25¢ Position')).toBe('0.25c Position');
    expect(fixHeaderGlyphs('Price (¢)')).toBe('Price (¢)');
    expect(fixHeaderGlyphs('25¢')).toBe('25¢');
  });
  it('keeps the cent sign in a table that talks about money', () => {
    const rows: Array<Array<[string, number]>> = [[['Item', 70], ['Price', 130], ['¢', 190]], ...Array.from({ length: 4 }, (_, i) => [[`Row ${i}`, 70], [`${i + 1}.5`, 130], ['3', 190]] as Array<[string, number]>)];
    const t = findTables(wordsFromRows(rows, { y0: 100 }), dims)[0];
    expect(t.header[2]).toBe('¢');
  });
  it('turns it into c when there is no money', () => {
    const rows: Array<Array<[string, number]>> = [[['Span', 70], ['Rate', 130], ['¢', 190]], ...Array.from({ length: 4 }, (_, i) => [[`Row ${i}`, 70], [`${i + 1}.5`, 130], ['3', 190]] as Array<[string, number]>)];
    expect(findTables(wordsFromRows(rows, { y0: 100 }), dims)[0].header[2]).toBe('c');
  });
});
