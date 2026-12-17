import { toCsv } from '../../src/engine/data/outputs';
import { parseLeaderRows } from '../../src/engine/tables/leaders';
import { getPageWords } from '../../src/engine/tables/pageWords';
import { COMMON_OPTIONS, makeWp3Command } from './wp3-shared';

const USAGE = `pdfmanager listing <pdf> [--pages 10-14] [--out-dir dir]

Reads dotted-leader listings and census tables ("Brooksville ...... 1,419") in
one to three text columns into rows of label plus numeric values. Reports the
share of rows with the usual number of values (column alignment) and the share
of values that read as clean numbers.

Outputs: <stem>.listing.json (schema: pdfmanager.listing) and, with --out-dir,
<stem>.listing.csv (page, column, label, value1..valueN).
${COMMON_OPTIONS}`;

export default makeWp3Command({
  name: 'listing',
  summary: 'Read dotted-leader listings and census tables into label + numbers rows',
  usage: USAGE,
  recordType: 'pdfmanager.listing',
  defaults: { psm: 6, leaders: 'strip' },
  async build({ doc, pages, wordOptions }) {
    const input = [];
    for (const p of pages) {
      const pw = await getPageWords(doc, p, wordOptions);
      input.push({ pageNumber: p, width: pw.width, height: pw.height, words: pw.words });
    }
    const parsed = parseLeaderRows(input);
    const width = Math.max(1, ...parsed.rows.map(r => r.values.length));
    const header = ['page', 'column', 'label', ...Array.from({ length: width }, (_, i) => `value${i + 1}`)];
    const rows = parsed.rows.map(r => [r.page, r.column, r.label, ...Array.from({ length: width }, (_, i) => r.values[i]?.text ?? '')]);
    return {
      json: {
        stats: parsed.stats,
        rows: parsed.rows.map(r => ({
          page: r.page,
          column: r.column,
          label: r.label,
          values: r.values.map(c => ({ text: c.text, kind: c.kind, ...(c.value !== undefined ? { value: c.value } : {}), ...(c.unit ? { unit: c.unit } : {}), ...(c.raw !== undefined ? { raw: c.raw } : {}) })),
          hadLeader: r.hadLeader,
          y: r.y,
        })),
      },
      files: [{ suffix: 'listing.csv', text: toCsv(header, rows) }],
      stats: { rows: parsed.stats.rows, numericShare: parsed.stats.numericShare, alignedShare: parsed.stats.alignedShare },
    };
  },
});
