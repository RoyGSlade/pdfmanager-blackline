import { buildListingRecord } from '../../src/engine/data/builders';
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
    const r = buildListingRecord(input);
    return { json: r.json, files: r.files, stats: r.stats };
  },
});
