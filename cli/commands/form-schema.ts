import { buildFormSchema } from '../../src/engine/data/formSchema';
import { toCsv } from '../../src/engine/data/outputs';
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
    const s = buildFormSchema(input);
    const fields = s.fields.map(f => ({ line: f.line, label: f.label, ...(f.part ? { part: f.part } : {}), page: f.page, ...(f.boxRef ? { boxRef: f.boxRef } : {}), hasEntryBox: f.hasEntryBox }));
    return {
      json: { title: s.title, parts: s.parts, fields },
      files: [{ suffix: 'form-schema.csv', text: toCsv(['page', 'part', 'line', 'label', 'box_ref'], fields.map(f => [f.page, f.part ?? '', f.line, f.label, f.boxRef ?? ''])) }],
      stats: { fields: fields.length, parts: s.parts.length },
    };
  },
});
