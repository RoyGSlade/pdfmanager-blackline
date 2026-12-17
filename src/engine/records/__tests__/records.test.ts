import { describe, expect, it } from 'vitest';
import type { Word } from '../../doc/model';
import { groupWordsIntoLines } from '../../doc/model';
import { findRecordTables, isHeadingLine, parseEntry, scoreBlock, splitEntries, splitFields, openerTokens } from '../index';
import { isDateText, isDateHeading, fieldType } from '../fields';

/** One text line per row, left edge x, 8 pt pitch; words 5 pt per character wide. */
function page(lines: string[], x = 40, y0 = 40, pitch = 11): Word[] {
  const words: Word[] = [];
  lines.forEach((text, i) => {
    let cx = x;
    for (const tok of text.split(' ')) {
      const w = tok.length * 5;
      words.push({ text: tok, box: { x: cx, y: y0 + i * pitch, w, h: 9 }, confidence: 100, baseline: y0 + i * pitch + 7, source: 'ocr' });
      cx += w + 4;
    }
  });
  return words;
}

const SHIPPING = [
  'ARRIVALS.',
  'Friday, January 28.',
  'Stmr. Mauna Loa, Simerson, from',
  'Maui and Hawaii ports.',
  'Haw. bk. Mauna Ala, Smith, from',
  'San Francisco.',
  'Saturday, January 29.',
  'Stmr. Kauai, Bruhn, from Kauai',
  'ports.',
  'Stmr. Noeau, Pederson, from La-',
  'haina.',
  'Am. ship Hitchcock, Gates, from',
  'San Francisco.',
  'Sunday, January 30.',
  'Br. S. S. Mogul, Wright, from',
  'Yokohama.',
  'Stmr. Claudine, Cameron, from',
  'Maui ports.',
  'Stmr. James Makee, Tullett, from',
  'Hanamaulu.',
  'Am. schr. Defender, Hellingsen,',
  'from Port Aberdeen, Wash.',
  'Stmr. Iwalani, Gregory, from',
  'Hawaii.',
];

describe('record parser', () => {
  it('turns a shipping list into typed rows with a date from the heading and the role word as header', () => {
    const tables = findRecordTables(page(SHIPPING), { page: 1, pageWidth: 400, pageHeight: 600, columns: [[0, 400]] });
    expect(tables).toHaveLength(1);
    const t = tables[0];
    expect(t.records).toBe(true);
    expect(t.header).toContain('Date');
    expect(t.header).toContain('From');
    expect(t.rows.length).toBe(10);
    const rows = t.rows.map(r => r.map(c => c.text));
    const lahaina = rows.find(r => r.includes('Noeau'));
    expect(lahaina).toEqual(['Saturday, January 29', 'Stmr.', 'Noeau', 'Pederson', 'Lahaina']);
    // abbreviation tail joins the place; hyphenated line break is mended; opener words are the kind
    expect(rows.find(r => r.some(c => c.includes('Defender')))!.slice(-2)).toEqual(['Hellingsen', 'Port Aberdeen, Wash']);
  });

  it('stays quiet on prose, even prose full of commas and dates', () => {
    const prose = [
      'The steamer, after a long and tedious passage from the coast, arrived',
      'on Tuesday, January 28, and the passengers, who had suffered greatly',
      'from the heat, were landed at once. The captain, a man of long',
      'experience, reported that the weather, which had been fine until the',
      'tenth, turned foul. Several of the crew, it is said, were ill, and the',
      'doctor, who came on board at noon, ordered them ashore. The mails,',
      'which were large, were delivered at three, and the cargo, consisting',
      'chiefly of rice, sugar and coal, was discharged by the evening. It is',
      'thought that the ship, if the wind holds, will sail again on Friday,',
      'February 4, for the Sound, with a full cargo, as before. The agents,',
      'Messrs. Brown and Company, say nothing, however, of the damage.',
    ];
    expect(findRecordTables(page(prose), { page: 1, pageWidth: 400, pageHeight: 600, columns: [[0, 400]] })).toEqual([]);
  });

  it('reads a price list with no repeated opener word by its repeated field types', () => {
    const quotes = [
      'Flour, family, $4.50.', 'Butter, creamery, 22c.', 'Eggs, ranch, 18c.', 'Sugar, granulated, 6c.', 'Coffee, Rio, 15c.',
      'Lard, pure, 9c.', 'Rice, Japan, 5c.', 'Tea, Oolong, 40c.', 'Salt, table, 3c.', 'Corn, yellow, 2c.', 'Beans, white, 4c.', 'Oil, olive, $1.10.',
    ];
    const t = findRecordTables(page(quotes), { page: 1, pageWidth: 400, pageHeight: 600, columns: [[0, 400]] });
    expect(t).toHaveLength(1);
    expect(t[0].rows[0].map(c => c.text)).toEqual(['Flour', 'family', '$4.50']);
    expect(t[0].header).toContain('Number');
  });

  it('merges a bare initial that OCR separated with a comma, and an abbreviation tail', () => {
    expect(splitFields('Am. ship W, F. Babcock, Graham, Baltimore, Md., January 4.')).toEqual(['Am. ship W. F. Babcock', 'Graham', 'Baltimore, Md.', 'January 4']);
    expect(splitFields('Haw. sp. Fort George, Morse, Nanaimo, B. C., Jan. 16.')).toEqual(['Haw. sp. Fort George', 'Morse', 'Nanaimo, B. C.', 'Jan. 16']);
  });

  it('splits a line that starts with a recurring opener even when the line before it has no full stop', () => {
    const lines = groupWordsIntoLines(page([
      'Stmr. Kaena, Mosher for Oahu ports', 'Stmr. James Makee, Tullett, for Kapaa', 'Stmr. Noeau, Pederson, for Kauai', 'Stmr. Iwalani, Gregory, for Hilo', 'Stmr. Kinau, Clarke, for Maui ports',
    ]));
    expect(splitEntries(lines)).toHaveLength(5);
  });

  it('reads OCR commas inside the opener words ("Am, bktn, Arago, ...")', () => {
    const openers = new Set(['am', 'bktn']);
    expect(parseEntry('Am, bktn, Arago, Greenleaf, Westport, N. Z., January 4.', openers)).toEqual({ kind: 'Am bktn', fields: ['Arago', 'Greenleaf', 'Westport, N. Z.', 'January 4'] });
  });

  it('recognises dates, headings and openers', () => {
    expect(isDateText('October 23')).toBe(true);
    expect(isDateText('Jan. 12')).toBe(true);
    expect(isDateText('Octoher 23')).toBe(true);
    expect(isDateText('Newcastle')).toBe(false);
    expect(isDateHeading('Sunday, January 30.')).toBe(true);
    expect(isDateHeading('Stmr. Mauna Loa, Simerson, from')).toBe(false);
    expect(fieldType('$4.50')).toBe('number');
    expect(isHeadingLine('VESSELS IN PORT,')).toBe(true);
    expect(isHeadingLine('Maui and Hawaii ports.')).toBe(false);
    const e = splitEntries(groupWordsIntoLines(page(SHIPPING.slice(2, 12))));
    expect([...openerTokens(e)]).toContain('stmr');
  });

  it('rejects a block with too few entries, or with entries of different shapes', () => {
    const few = splitEntries(groupWordsIntoLines(page(SHIPPING.slice(2, 6))));
    expect(scoreBlock(few).accepted).toBe(false);
    const mixed = splitEntries(groupWordsIntoLines(page(['One thing.', 'Another, odd thing, here, and more, still, more.', 'Short.', 'A, b.', 'Last one here, ok.', 'Yet more.'])));
    expect(scoreBlock(mixed).accepted).toBe(false);
  });
});
