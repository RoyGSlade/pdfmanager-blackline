import { buildFormSchemaRecord } from '../../src/engine/data/builders';
import { getPageWords } from '../../src/engine/tables/pageWords';
import { COMMON_OPTIONS, makeWp3Command } from './wp3-shared';

const USAGE = `pdfmanager form-schema <pdf> [--pages 1-2] [--out-dir dir]

Reads the numbered lines of a form (IRS 1040 schedules: 1, 2a, 2b, 8z ...) into
line-number to label pairs with part headings, the right-hand box number, and
whether the line has an entry box.

Outputs: <stem>.form-schema.json (schema: pdfmanager.form-schema) and, with
--out-dir, <stem>.form-schema.csv.
${COMMON_OPTIONS}`;

export default makeWp3Command({
  name: 'form-schema',
  summary: 'Read a form into line number to label pairs (IRS 1040 schedules)',
  usage: USAGE,
  recordType: 'pdfmanager.form-schema',
  async build({ doc, pages, wordOptions }) {
    const input = [];
    for (const p of pages) {
      const pw = await getPageWords(doc, p, wordOptions);
      input.push({ pageNumber: p, width: pw.width, height: pw.height, words: pw.words });
    }
    const r = buildFormSchemaRecord(input);
    return { json: r.json, files: r.files, stats: r.stats };
  },
});
