import { describe, expect, it } from 'vitest';
import type { Word } from '../../doc/model';
import { parseLeaderRows } from '../leaders';
import { findPairTables } from '../pairs';
import { findNumberRowTables } from '../stubRows';
import { normalizeText, normalizeWords } from '../normalizeWords';
import { findTables } from '../finder';
import { describeCell } from '../cells';
import { wordsFromRows } from './testWords';

const dims = { page: 1, pageWidth: 500, pageHeight: 700 };

function junk(x: number, y: number): Word {
  return { text: 'eee', box: { x, y, w: 12, h: 2 }, confidence: 0, baseline: y + 2, source: 'ocr' };
}

describe('leader listings on a single-column page', () => {
  it('keeps the numbers of a page whose gap between labels and numbers looks like a gutter', () => {
    const labels = ['Whole number schools', 'High schools', 'Number of buildings', 'Number of sittings', 'Total value', 'Male teachers', 'Female teachers', 'White pupils'];
    const rows = labels.map((l, i) => [[l, 100] as [string, number], [`${(i + 1) * 111},0${i}`.replace(',0', ','), 380] as [string, number]]);
    const words = wordsFromRows(rows, { y0: 80, source: 'ocr' });
    // leader junk: tiny low-confidence words between label and number, and a line offset like OCR boxes give
    labels.forEach((_, i) => words.push(junk(300, 80 + i * 12 + 4)));
    const p = parseLeaderRows([{ pageNumber: 1, width: 500, height: 700, words }]);
    expect(p.rows).toHaveLength(8);
    expect(p.rows.every(r => r.values.length === 1)).toBe(true);
    expect(p.rows[0].label).toBe('Whole number schools');
  });

  it('joins a wrapped label tail, ditto marks and dollars-with-cents', () => {
    const rows: Array<Array<[string, number]>> = [
      [['Expenditures for school', 100], ['991,297', 380]],
      [['purposes', 140]],
      [['"', 110], ['for buildings', 125], ['74,801', 380]],
      [['Average wages', 100], ['$28', 370], ['20', 395]],
      [['Number of boys', 100], ['1,344', 380]],
    ];
    const words = wordsFromRows(rows, { y0: 80, source: 'ocr' });
    const p = parseLeaderRows([{ pageNumber: 1, width: 500, height: 700, words }]);
    expect(p.rows[0]).toMatchObject({ label: 'Expenditures for school purposes' });
    expect(p.rows[1].label.startsWith('"')).toBe(true);
    expect(p.rows[2].values.map(v => v.text)).toEqual(['$28 20']);
  });
});

describe('label to value lists (pairs)', () => {
  it('reads a contents list with page numbers at the right', () => {
    const rows: Array<Array<[string, number]>> = ['Grain sorghums', 'Basis of determinations', 'Percentages', 'Other grains', 'Heat damaged kernels'].map((l, i) => [[l, 40], [String(i + 1), 360]]);
    const t = findPairTables(wordsFromRows(rows, { y0: 100 }), dims);
    expect(t).toHaveLength(1);
    expect(t[0].rows.map(r => r.map(c => c.text))).toEqual([['Grain sorghums', '1'], ['Basis of determinations', '2'], ['Percentages', '3'], ['Other grains', '4'], ['Heat damaged kernels', '5']]);
  });

  it('stacks a month grid printed as three side-by-side panels', () => {
    const m1 = ['January', 'February', 'March', 'April'], m2 = ['May', 'June', 'July', 'August'], m3 = ['September', 'October', 'November', 'December'];
    const rows: Array<Array<[string, number]>> = m1.map((_, i) => [[m1[i], 40], ['6' + i, 100], [m2[i], 220], ['61', 270], [m3[i], 380], ['62', 440]]);
    const t = findPairTables(wordsFromRows(rows, { y0: 100 }), dims);
    expect(t).toHaveLength(1);
    expect(t[0].rows).toHaveLength(12);
    expect(t[0].rows[0].map(c => c.text)).toEqual(['January', '60']);
    expect(t[0].rows[4].map(c => c.text)).toEqual(['May', '61']);
    expect(t[0].rows[11].map(c => c.text)).toEqual(['December', '62']);
  });

  it('takes "Month day" dates as values and joins a label head ending in "to"', () => {
    const rows: Array<Array<[string, number]>> = [
      [['Testing day', 90], ['April 20', 300]],
      [['Cow comes into milk', 90], ['March 28', 290]],
      [['Number of days back from centering day to', 90]],
      [['March 28', 250], ['23', 330]],
      [['Total number of days', 90], ['53', 330]],
    ];
    const t = findPairTables(wordsFromRows(rows, { y0: 100 }), dims);
    expect(t).toHaveLength(1);
    expect(t[0].rows.map(r => r.map(c => c.text))).toEqual([
      ['Testing day', 'April 20'], ['Cow comes into milk', 'March 28'], ['Number of days back from centering day to March 28', '23'], ['Total number of days', '53'],
    ]);
  });

  it('does not turn justified prose into a table', () => {
    const prose = ['The following supplements the discussion on page 29 of the manual and', 'calculating records based on the bi-monthly tests as shown in Table 4 on', 'page 12 and the dates covered by the testing period are determined as 3'];
    const rows = prose.map(l => [[l, 40] as [string, number]]);
    expect(findPairTables(wordsFromRows(rows, { y0: 100 }), dims)).toHaveLength(0);
  });
});

describe('number-row (stub) tables', () => {
  it('reads rows of 8 values with wrapped labels and item numbers', () => {
    const rows: Array<Array<[string, number]>> = [
      [['1 Shall be cool and of natural odor', 30]],
      [['color', 60], ['55', 230], ['14', 265], ['2', 300], ['0.2', 330], ['3', 360], ['1', 390], ['3', 420], ['0.5', 450]],
      [['2 Shall be cool and may be slightly', 30]],
      [['discolored', 60], ['53', 230], ['15', 265], ['5', 300], ['5', 330], ['5', 360], ['3', 390], ['6', 420], ['1.0', 450]],
      [['3 Shall be cool and may be musty', 30]],
      [['sour', 60], ['51', 230], ['16', 265], ['10', 300], ['1.0', 330], ['7', 360], ['5', 390], ['10', 420], ['2.0', 450]],
    ];
    const t = findNumberRowTables(wordsFromRows(rows, { y0: 100, h: 8, pitch: 9 }), { page: 1, pageWidth: 520, pageHeight: 700 });
    expect(t).toHaveLength(1);
    expect(t[0].columnCount).toBe(10);
    expect(t[0].rows.map(r => r[0].text)).toEqual(['1', '2', '3']);
    expect(t[0].rows[1].slice(2).map(c => c.text)).toEqual(['53', '15', '5', '5', '5', '3', '6', '1.0']);
    expect(t[0].rows[0][1].text).toContain('Shall be cool and of natural odor color');
  });
});

describe('text-layer normalisation', () => {
  it('maps math letters, asterisk operator and fraction slash', () => {
    expect(normalizeText('𝑃𝑎')).toBe('Pa');
    expect(normalizeText('1.83 ∗ 10')).toBe('1.83 * 10');
    expect(normalizeText('lb ⁄ ft')).toBe('lb / ft');
  });

  it('glues raised digits to numbers and units', () => {
    const w = (text: string, x: number, y: number, ww: number, h: number): Word => ({ text, box: { x, y, w: ww, h }, confidence: 100, baseline: y + h, source: 'textLayer' });
    const out = normalizeWords([w('10', 100, 100, 9, 10), w('5', 109, 98, 4, 7), w('𝑘𝑔/𝑚', 130, 100, 27, 10), w('3', 157, 98, 4, 7), w('results', 200, 100, 35, 10), w('2', 235, 98, 4, 7)]);
    expect(out.map(x => x.text)).toEqual(['10⁵', 'kg/m³', 'results', '2']);
  });

  it('keeps exponents as printed in cells and still reads their value', () => {
    expect(describeCell('1.83 * 10⁵ Pa * s').text).toBe('1.83 * 10⁵ Pa * s');
    expect(describeCell('1.39 * 10⁵')).toMatchObject({ kind: 'number', value: 139000 });
    expect(describeCell('3.7* 10⁻⁷ lbf * s/ft²').kind).toBe('quantity');
  });
});

describe('table finder', () => {
  it('does not pull an equation under a table into it', () => {
    const rows: Array<Array<[string, number]>> = [
      [['Pressure', 80], ['101000 Pa', 200]],
      [['Temperature', 80], ['296.56 K', 200]],
      [['Humidity', 80], ['54.2 %', 200]],
      [['Air Density', 80], ['1.18 kg/m3', 200]],
      [['Freestream Velocity', 80], ['34 m/s', 200]],
    ];
    const words = wordsFromRows(rows, { y0: 100, h: 10, pitch: 12 });
    // an equation two lines below the table: a lone fraction line, then "Re = ( ) (15)"
    words.push(...wordsFromRows([[['ρ V c', 120]], [['Re = (', 80], [')', 190], ['(15)', 260]]], { y0: 100 + 5 * 12 + 22, pitch: 12 }));
    const t = findTables(words, { page: 1, pageWidth: 500, pageHeight: 700 });
    expect(t).toHaveLength(1);
    expect(t[0].rows).toHaveLength(5);
  });
});
