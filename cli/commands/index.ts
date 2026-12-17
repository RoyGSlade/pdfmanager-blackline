import { toCsv } from '../../src/engine/data/outputs';
import { flattenSubEntries, groupAlphabetically, groupsToMarkdown } from '../../src/engine/tables/grouping';
import { parseIndexPages } from '../../src/engine/tables/indexEntries';
import { getPageWords } from '../../src/engine/tables/pageWords';
import { COMMON_OPTIONS, makeWp3Command } from './wp3-shared';

const USAGE = `pdfmanager index <pdf> [--pages 1-9] [--dedupe] [--out-dir dir]

Reads a periodical or book index (entry, sub-entry, page references, dotted
leaders, two or three text columns) and groups the entries into A to Z
sections. The report lists letters with no entries, exact and same-heading
duplicates, and places where the source order broke the alphabet (usually an
OCR slip in the first letters).

Outputs: <stem>.index.json (schema: pdfmanager.index), and with --out-dir also
<stem>.index.md (letter sections) and <stem>.index.csv (one row per entry).
${COMMON_OPTIONS}
  --dedupe     drop exact duplicates (same heading and same page references)`;

export default makeWp3Command({
  name: 'index',
  booleanFlags: ['dedupe'],
  summary: 'Parse an index into entries and group them A-Z with a duplicate and gap report',
  usage: USAGE,
  recordType: 'pdfmanager.index',
  defaults: { psm: 6, leaders: 'strip', reread: true },
  async build({ doc, pages, wordOptions, ctx }) {
    const input = [];
    for (const p of pages) {
      const pw = await getPageWords(doc, p, wordOptions);
      input.push({ pageNumber: p, width: pw.width, height: pw.height, words: pw.words });
    }
    const parsed = parseIndexPages(input);
    const grouped = groupAlphabetically(parsed.entries, { maxPage: undefined, dedupe: ctx.args.flags.dedupe === true });
    const csvRows: Array<Array<string | number>> = [];
    for (const g of grouped.groups) {
      for (const e of g.entries) {
        csvRows.push([g.letter, e.heading, e.pages.map(p => p.text).join('; '), e.sourcePage, 0]);
        for (const s of e.subEntries) csvRows.push([g.letter, s.heading, s.pages.map(p => p.text).join('; '), s.sourcePage, 1]);
      }
    }
    return {
      json: { stats: parsed.stats, groups: flattenSubEntries(grouped).groups, report: grouped.report },
      files: [
        { suffix: 'index.md', text: groupsToMarkdown(grouped) },
        { suffix: 'index.csv', text: toCsv(['letter', 'entry', 'pages', 'source_page', 'level'], csvRows) },
      ],
      stats: { entries: parsed.stats.entries, refShare: parsed.stats.refShare, duplicates: grouped.report.duplicates.exact.length, outOfOrder: grouped.report.outOfOrder.length },
    };
  },
});
