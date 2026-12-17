import { extractReportMetadata } from '../../src/engine/data/reportMeta';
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
    const m = extractReportMetadata(input);
    const entry = (e: { id: string; title: string; page?: number; from: 'list' | 'caption' }) => ({ id: e.id, title: e.title, ...(e.page !== undefined ? { page: e.page } : {}), from: e.from });
    return {
      json: {
        title: m.title,
        authors: m.authors,
        reportNumber: m.reportNumber,
        reportId: m.reportId,
        date: m.date,
        dateText: m.dateText,
        abstract: m.abstract,
        figures: m.figures.map(entry),
        tables: m.tables.map(entry),
        notes: m.notes,
      },
      stats: { title: m.title.length, authors: m.authors.length, abstractChars: m.abstract.length },
    };
  },
});
