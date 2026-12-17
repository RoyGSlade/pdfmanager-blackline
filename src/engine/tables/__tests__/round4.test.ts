import { describe, expect, it } from 'vitest';
import { parseCatalogEntries, parsePageRefs } from '../indexEntries';
import { parseLeaderRows } from '../leaders';
import { figureKey, isFigureWord, voteFigure } from '../numberReread';
import type { Word } from '../../doc/model';
import { wordsFromRows } from './testWords';

describe('second reading of figures', () => {
  it('reads look-alike letters as digits and rejects words', () => {
    expect(figureKey('1s')).toBe('15');
    expect(figureKey('163')).toBe('163');
    expect(figureKey('44,352,698')).toBe('44,352,698');
    expect(figureKey('Rome')).toBeUndefined();
    expect(figureKey('L252')).toBe('252');
  });

  it('picks only number-shaped words for a second look', () => {
    const w = (text: string): Word => ({ text, box: { x: 0, y: 0, w: 10, h: 5 }, confidence: 60, baseline: 5, source: 'ocr' });
    expect(isFigureWord(w('‘368'))).toBe(true);
    expect(isFigureWord(w('Priestly'))).toBe(false);
    expect(isFigureWord(w('.'))).toBe(false);
  });

  it('lets cut-out readings overturn an unsure page reading but not a sure one on thin evidence', () => {
    const cut = [{ key: '163', conf: 65, weight: 1 }, { key: '163', conf: 40, weight: 0.6 }, { key: '163', conf: 70, weight: 1 }, { key: '368', conf: 30, weight: 0.6 }];
    expect(voteFigure({ key: '368', conf: 55 }, cut)).toBe('163');
    expect(voteFigure({ key: '291', conf: 96 }, [{ key: '201', conf: 50, weight: 1 }, { key: '291', conf: 60, weight: 0.6 }])).toBe('291');
  });
});

describe('page references that were repaired', () => {
  it('carry the repaired digits as their text and keep the original in raw', () => {
    expect(parsePageRefs('1s')?.[0]).toMatchObject({ text: '15', raw: '1s', from: 15, repaired: true });
    expect(parsePageRefs('144, 21-2S')?.map(r => r.text)).toEqual(['144', '21-25']);
    expect(parsePageRefs('144')?.[0].raw).toBeUndefined();
  });
});

describe('catalog numbers', () => {
  it('reads an italic 1 that OCR returned as r after the Number keyword', () => {
    const rows: Array<Array<[string, number]>> = [
      [['Jacques Boquay, Paris, 1732', 60]],
      [['Number', 70], ['43rr.', 110], ['Medium high model. Red brown varnish.', 140]],
      [['grain spruce; back, plain maple.', 60]],
      [['Price: $450', 60]],
    ];
    const e = parseCatalogEntries([{ pageNumber: 3, width: 400, height: 600, words: wordsFromRows(rows, { y0: 40, pitch: 14, source: 'ocr' }) }]);
    expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({ number: '4311', price: '$450' });
  });
});

describe('ditto marks in listings', () => {
  it('keeps a mark that OCR glued to a stray 6, and marks left and right of a label', () => {
    const rows: Array<Array<[string, number]>> = [
      [['Expenditures for schools', 100], ['991,297', 380]],
      [['“6', 110], ['for buildings', 125], ['74,801', 380]],
      [['Wool', 100], ['"', 170], ['"', 180], ['1,344', 380]],
      [['Lumber, board measure, (ft.)', 100], ['5,000', 380]],
    ];
    const p = parseLeaderRows([{ pageNumber: 1, width: 500, height: 700, words: wordsFromRows(rows, { y0: 80, source: 'ocr' }) }]);
    expect(p.rows[1].label).toBe('" for buildings');
    expect(p.rows[3].label).toBe('Lumber, board measure, (ft.)');
  });
});

describe('newspaper column gutters', () => {
  it('looks for tables inside each printed column', async () => {
    const { findTables } = await import('../finder');
    // two prose-less columns side by side; a table sits in the right one only
    const left = wordsFromRows(Array.from({ length: 12 }, () => [['one two three four five six', 10] as [string, number]]), { y0: 100 });
    const right = wordsFromRows([
      [['Name', 220], ['Date', 300], ['Qty', 340]],
      [['Alpha', 220], ['Feb. 1', 300], ['12', 340]],
      [['Beta', 220], ['Feb. 3', 300], ['40', 340]],
      [['Gamma', 220], ['Feb. 6', 300], ['7', 340]],
    ], { y0: 100 });
    const t = findTables([...left, ...right], { page: 1, pageWidth: 400, pageHeight: 900, gutters: [200] });
    expect(t.length).toBe(1);
    expect(t[0].box.x).toBeGreaterThanOrEqual(200);
    expect(t[0].rows.map(r => r[0].text)).toEqual(expect.arrayContaining(['Alpha', 'Beta', 'Gamma']));
  });
});
