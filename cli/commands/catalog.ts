import { buildCatalogRecord } from '../../src/engine/data/builders';
import { getPageWords } from '../../src/engine/tables/pageWords';
import { COMMON_OPTIONS, makeWp3Command } from './wp3-shared';

const USAGE = `pdfmanager catalog <pdf> [--pages 10-12] [--out-dir dir]

Reads numbered catalog items from a dealer's or library catalog ("Number 4207.
... Price: $350"): heading, catalog number, description, price and the page
number printed on the page.

Outputs: <stem>.catalog.json (schema: pdfmanager.catalog) and, with --out-dir,
<stem>.catalog.csv.
${COMMON_OPTIONS}`;

export default makeWp3Command({
  name: 'catalog',
  summary: 'Read numbered catalog entries (heading, number, description, price, page)',
  usage: USAGE,
  recordType: 'pdfmanager.catalog',
  defaults: { psm: 4, leaders: 'strip', reread: true },
  async build({ doc, pages, wordOptions }) {
    const input = [];
    for (const p of pages) {
      const pw = await getPageWords(doc, p, wordOptions);
      input.push({ pageNumber: p, width: pw.width, height: pw.height, words: pw.words });
    }
    const r = buildCatalogRecord(input);
    return { json: r.json, files: r.files, stats: r.stats };
  },
});
