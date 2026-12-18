import { buildMetadataRecord } from '../../src/engine/data/builders';
import { getPageWords } from '../../src/engine/tables/pageWords';
import { COMMON_OPTIONS, makeWp3Command } from './wp3-shared';

const USAGE = `pdfmanager metadata <pdf> [--pages 1-5] [--out-dir dir]

Reads bibliographic metadata of a technical report from its first pages:
title, authors, report number and normalised id, date, abstract, and the lists
of figures and tables. Works for born-digital reports (text layer) and scanned
NASA / NACA reports (OCR; the scan's hidden text layer is never used).
Default pages: 1-5. More pages improve the figure and table lists.

Output: <stem>.metadata.json (schema: pdfmanager.metadata).
${COMMON_OPTIONS}`;

export default makeWp3Command({
  name: 'metadata',
  summary: 'Read report metadata: title, authors, report number, date, abstract, figure and table lists',
  usage: USAGE,
  recordType: 'pdfmanager.metadata',
  defaults: { maxPages: 5 },
  async build({ doc, pages, wordOptions }) {
    const input = [];
    for (const p of pages) {
      const pw = await getPageWords(doc, p, { ...wordOptions, deskewMinAngle: 1 });
      input.push({ pageNumber: p, width: pw.width, height: pw.height, words: pw.words });
    }
    const r = buildMetadataRecord(input);
    return { json: r.json, stats: r.stats };
  },
});
