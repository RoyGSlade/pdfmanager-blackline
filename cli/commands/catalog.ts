import { toCsv } from '../../src/engine/data/outputs';
import { parseCatalogEntries } from '../../src/engine/tables/indexEntries';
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
    const entries = parseCatalogEntries(input).map(e => ({
      heading: e.heading,
      number: e.number,
      description: e.description,
      ...(e.price ? { price: e.price } : {}),
      ...(e.pageLabel ? { pageLabel: e.pageLabel } : {}),
      sourcePage: e.sourcePage,
    }));
    return {
      json: { entries },
      files: [{ suffix: 'catalog.csv', text: toCsv(['page', 'page_label', 'number', 'heading', 'price', 'description'], entries.map(e => [e.sourcePage, e.pageLabel ?? '', e.number, e.heading, e.price ?? '', e.description])) }],
      stats: { entries: entries.length },
    };
  },
});
