import { describe, expect, it } from 'vitest';
import { flattenSubEntries, groupAlphabetically, groupsToMarkdown, sortKey } from '../grouping';
import { parseCatalogEntries, parseIndexPages, parsePageRefs, splitLineRefs, trimBeyondRefColumn } from '../indexEntries';
import { parseLeaderRows } from '../leaders';
import { wordsFromRows } from './testWords';

describe('page references', () => {
  it('parses lists, ranges and OCR slips', () => {
    expect(parsePageRefs('144, 180, 21-25')?.map(r => [r.from, r.to])).toEqual([[144, undefined], [180, undefined], [21, 25]]);
    expect(parsePageRefs('1O5')?.[0]).toMatchObject({ from: 105, repaired: true });
    expect(parsePageRefs('abc')).toBeUndefined();
  });

  it('splits a line into text and page references, removing leaders', () => {
    expect(splitLineRefs('Aerial Flight, Marconi’s Interest in.... 859')).toMatchObject({ text: 'Aerial Flight, Marconi’s Interest in', refs: [{ from: 859 }], leader: true });
    expect(splitLineRefs('Telegraphy 55, 186, 215').refs.map(r => r.from)).toEqual([55, 186, 215]);
    expect(splitLineRefs('Books, New').refs).toEqual([]);
  });
});

describe('index parsing', () => {
  const page = (rows: Array<Array<[string, number]>>, x0 = 0) => ({
    pageNumber: 1,
    width: 400,
    height: 600,
    words: wordsFromRows(rows.map(r => r.map(([t, x]) => [t, x + x0] as [string, number])), { y0: 80, pitch: 12, source: 'ocr' }),
  });

  it('reads entries, hanging-indent continuations and sub-entries in two columns', () => {
    const left: Array<Array<[string, number]>> = [
      [['Aerial Flight, Marconi’s', 40], ['859', 160]],
      [['Bible, The', 40], ['395', 160]],
      [['Weapon Against Rome', 52], ['147', 160]],
      [['Dowd, Alice M. Our Common Wild', 40]],
      [['Flowers of the Wayside', 52], ['319', 160]],
      [['Books, New', 40], ['179', 160]],
    ];
    const right: Array<Array<[string, number]>> = [
      [['Cable’s Old Creole Days', 240], ['398', 360]],
      [['Cabot, Ella Lyman', 240], ['400', 360]],
    ];
    const filler = Array.from({ length: 20 }, (_, i) => [['Name ' + i + ' of an entry', 40], ['7' + i, 160]] as Array<[string, number]>);
    const p = page([...left, ...filler]);
    const q = page(right.concat(filler.map(r => r.map(([t, x]) => [t, x + 200] as [string, number]))));
    p.words.push(...q.words);
    const parsed = parseIndexPages([p]);
    const heads = parsed.entries.map(e => e.heading);
    expect(heads).toContain('Aerial Flight, Marconi’s');
    const bible = parsed.entries.find(e => e.heading === 'Bible, The')!;
    expect(bible.pages[0].from).toBe(395);
    expect(bible.subEntries[0]).toMatchObject({ heading: 'Weapon Against Rome' });
    const dowd = parsed.entries.find(e => e.heading.startsWith('Dowd'))!;
    expect(dowd.heading).toBe('Dowd, Alice M. Our Common Wild Flowers of the Wayside');
    expect(dowd.pages[0].from).toBe(319);
    expect(heads).toContain('Cabot, Ella Lyman');
    expect(heads.indexOf('Cabot, Ella Lyman')).toBeGreaterThan(heads.indexOf('Books, New'));
  });
});

describe('alphabetical grouping', () => {
  const entries = ['The Zebra', 'Apple', 'Béla', 'apple', 'Aardvark', '"Quoted" thing', 'Zoo', '1812 Overture', 'Zoo'].map((heading, i) => ({
    heading,
    pages: [{ text: String(i < 6 ? i + 1 : 9), from: i < 6 ? i + 1 : 9 }],
    subEntries: [],
    sourcePage: 1,
    column: 0,
  }));

  it('builds sorted letter groups, ignoring articles, quotes and accents', () => {
    expect(sortKey('The Zebra')).toBe('zebra');
    expect(sortKey('“Quoted” thing')).toBe('quoted thing');
    const g = groupAlphabetically(entries);
    expect(g.groups.map(x => x.letter)).toEqual(['A', 'B', 'Q', 'Z', '#']);
    expect(g.groups[0].entries.map(e => e.heading)).toEqual(['Aardvark', 'Apple', 'apple']);
    expect(g.report.missingLetters).toEqual(['C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O', 'P', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y']);
    expect(g.report.duplicates.exact).toEqual([{ heading: 'Zoo', count: 2, sourcePages: [1, 1] }]);
    expect(groupsToMarkdown(g)).toContain('## A\n\n- Aardvark, 5');
  });

  it('reports where the source order broke the alphabet and can drop exact duplicates', () => {
    const e = (h: string) => ({ heading: h, pages: [{ text: '1', from: 1 }], subEntries: [], sourcePage: 2, column: 0 });
    const g = groupAlphabetically([e('Alpha'), e('Gamma'), e('Beta'), e('Delta'), e('Delta')], { dedupe: true });
    expect(g.report.outOfOrder).toEqual([{ before: 'Gamma', after: 'Beta', sourcePage: 2 }]);
    expect(g.report.entryCount).toBe(4);
  });

  it('counts a restart (authors, then subjects) as a new run, not as errors', () => {
    const e = (h: string) => ({ heading: h, pages: [], subEntries: [], sourcePage: 1, column: 0 });
    const g = groupAlphabetically([e('Adams'), e('Young'), e('Zed'), e('Ann'), e('Bob')]);
    expect(g.report.runs).toBe(2);
    expect(g.report.outOfOrder).toEqual([]);
  });
});

describe('catalog entries', () => {
  it('reads heading, number, description, price and the printed page label', () => {
    const rows: Array<Array<[string, number]>> = [
      [['28]', 60], ['Rare Old Violins', 120]],
      [['Charles Paris, 1775', 60]],
      [['Number 4207. Extraordinary specimen. Light brown', 70]],
      [['varnish. Top, fine grain spruce.', 60]],
      [['Price: $350', 60]],
    ];
    const e = parseCatalogEntries([{ pageNumber: 5, width: 400, height: 600, words: wordsFromRows(rows, { y0: 40, pitch: 14, source: 'ocr' }) }]);
    expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({ number: '4207', price: '$350', pageLabel: '28', sourcePage: 5, heading: 'Charles Paris, 1775' });
    expect(e[0].description).toContain('Extraordinary specimen');
  });
});

describe('leader rows', () => {
  it('reads name ..... number rows in two columns with numeric values', () => {
    const rows: Array<Array<[string, number]>> = Array.from({ length: 14 }, (_, i) => [
      ['Town' + i + ' name here', 60], ['1,4' + (10 + i), 170],
      ['Other' + i + ' place name', 250], ['9' + (100 + i), 350],
    ] as Array<[string, number]>);
    const p = parseLeaderRows([{ pageNumber: 12, width: 420, height: 600, words: wordsFromRows(rows, { y0: 80, source: 'ocr' }) }]);
    expect(p.stats.numericShare).toBe(1);
    expect(p.rows[0]).toMatchObject({ column: 0, label: 'Town0 name here' });
    expect(p.rows[0].values[0]).toMatchObject({ text: '1,410', value: 1410 });
    expect(p.rows.some(r => r.column === 1 && r.label === 'Other0 place name')).toBe(true);
  });
});

describe('round 3: index scans', () => {
  it('reads page numbers with a quote in front or a look-alike glyph in them', () => {
    expect(splitLineRefs("Booth, Rev. Dr. ....... '368").refs.map(r => r.from)).toEqual([368]);
    expect(splitLineRefs('Benediction, A Priestly ...... 1s').refs.map(r => r.from)).toEqual([15]);
    expect(splitLineRefs('Ministerial Approval ..... 10§').refs.map(r => r.from)).toEqual([105]);
  });

  it('keeps page numbers when the erased leaders leave a gutter-wide gap, and drops junk beyond the number column', () => {
    const rows: Array<Array<[string, number]>> = Array.from({ length: 12 }, (_, i) => [[`Entry number ${i} here`, 20], [String(100 + i), 300]] as Array<[string, number]>);
    rows[3].push(['ec', 360]);
    const words = wordsFromRows(rows, { y0: 80, pitch: 12, source: 'ocr' });
    expect(trimBeyondRefColumn(words).some(w => w.text === 'ec')).toBe(false);
    const parsed = parseIndexPages([{ pageNumber: 1, width: 400, height: 600, words }]);
    expect(parsed.entries).toHaveLength(12);
    expect(parsed.entries.every(e => e.pages.length === 1)).toBe(true);
  });

  it('flattens sub-entries as Parent-Sub copies, using the part before a dash or colon as the parent', () => {
    const e = (heading: string, subs: string[] = []) => ({ heading, pages: [{ text: '5', from: 5 }], subEntries: subs.map(h => e(h)), sourcePage: 1, column: 0 });
    const g = flattenSubEntries(groupAlphabetically([e('Catholics—Bright Days Coming', ['—Christ for']), e('Bible in the Schools, The', ['What It Does']), e('Bradway: "Again"', ['"Taft"'])] as never));
    const heads = g.groups.flatMap(x => x.entries.map(y => y.heading));
    expect(heads).toContain('Catholics—Christ for');
    expect(heads).toContain('Bible in the Schools, The—What It Does');
    expect(heads).toContain('Bradway—"Taft"');
    expect(g.groups[0].entries.find(x => x.parent)?.subEntries).toEqual([]);
  });
});
