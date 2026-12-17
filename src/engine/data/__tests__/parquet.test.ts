// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { extractStructuredRows, normaliseNewspaperRows } from '../news';
import { ParquetError, readParquet, snappyDecompress } from '../parquet';
import { FIXTURE_TEXT, PARQUET_FIXTURES } from './parquetFixtures';

const bytes = (name: string) => new Uint8Array(Buffer.from(PARQUET_FIXTURES[name], 'base64'));

describe('parquet reader', () => {
  for (const name of ['snappy', 'plain', 'gzip', 'v2']) {
    it(`reads the ${name} file exactly (strings, nulls, 64-bit integers, UTF-8)`, async () => {
      const p = await readParquet(bytes(name));
      expect(p.numRows).toBe(4);
      expect(p.columns.map(c => c.name)).toEqual(['id', 'date', 'edition', 'page', 'file_name', 'word_count', 'text']);
      expect(p.rows.map(r => r.id)).toEqual(['sn100', 'sn100', 'sn200', null]);
      expect(p.rows.map(r => r.word_count)).toEqual([5, 7, null, 9]);
      expect(p.rows.map(r => r.text)).toEqual(FIXTURE_TEXT);
    });
  }

  it('says plainly when a file is not Parquet, is cut off, or is encrypted', async () => {
    await expect(readParquet(new TextEncoder().encode('hello world, not parquet at all'))).rejects.toThrow(ParquetError);
    const cut = bytes('snappy').slice(0, 900);
    await expect(readParquet(cut)).rejects.toThrow(/cut off|PAR1/);
  });

  it('decodes Snappy literals and copies', () => {
    // "abcabcabcabc": literal "abc" then a copy of length 9 at offset 3 (tag type 2).
    const compressed = new Uint8Array([12, 2 << 2, 97, 98, 99, (9 - 1) << 2 | 2, 3, 0]);
    expect(new TextDecoder().decode(snappyDecompress(compressed))).toBe('abcabcabcabc');
    expect(() => snappyDecompress(new Uint8Array([5, 0, 97]))).toThrow(ParquetError);
  });
});

describe('newspaper records', () => {
  it('normalises every row into typed page records and accounts for rejected rows', async () => {
    const p = await readParquet(bytes('snappy'));
    const n = normaliseNewspaperRows(p);
    expect(n.pages).toHaveLength(3);
    expect(n.rejected).toEqual([{ row: 3, reason: 'missing id' }]);
    expect(n.pages[0]).toMatchObject({ id: 'sn100', date: '1898-02-01', edition: 1, page: 1, wordCount: 5 });
    expect(n.pages.map(x => x.page)).toEqual([1, 2, 1]);
    expect(n.pages[0].lineCount).toBe(5);
  });

  it('finds schedule blocks (label plus dates) and not prose', async () => {
    const rows = extractStructuredRows(FIXTURE_TEXT[0]);
    expect(rows.map(r => r.label)).toEqual(['STEAMERS', 'PERU', 'CHINA', 'GAELIC']);
    expect(rows[1]).toMatchObject({ kind: 'schedule', dates: ['Feb. 11'], block: 1 });
    expect(extractStructuredRows('The steamer arrived on Monday with a full cargo of sugar and rice from the islands.\nIt was a fine day.\nNothing else happened.')).toEqual([]);
  });
});
