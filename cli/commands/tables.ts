import { buildTablesRecord } from '../../src/engine/data/builders';
import { extractTables } from '../../src/engine/tables/extract';
import { COMMON_OPTIONS, makeWp3Command } from './wp3-shared';

const USAGE = `pdfmanager tables <pdf> [--pages 1-3] [--source auto|text|ocr] [--out-dir dir]

Finds tables (ruled or borderless, with multi-row headers) and writes them as
JSON and one CSV per table. Cells keep signs, exponents, fractions and units
as printed; each cell also carries a kind and, where it has one, a numeric
value and unit. Tables continued across pages are joined. Tables that are
pictures inside born-digital pages are read by OCR of the picture only.
Scans are read by OCR, never from their hidden text layer.

Outputs: <stem>.tables.json (schema: pdfmanager.tables) and, with --out-dir,
<stem>.table-<n>.csv for each table.
${COMMON_OPTIONS}
  --no-image-tables  do not OCR pictures that carry a "Table N" caption
  --newspaper-columns  broadsheet scans: find the printed columns (rules and gutters) and look for tables inside each one (off by default: built on one page, not yet checked on others)
  --records  parse list-style blocks (shipping arrivals, vessels in port, notices: entries split at full stops, fields at commas, typed) into record tables; finds the printed columns for reading but only --newspaper-columns changes the ordinary table search (off by default: built on one page, not yet checked on others)`;

export default makeWp3Command({
  name: 'tables',
  booleanFlags: ['image-tables', 'newspaper-columns', 'records'],
  summary: 'Find tables and write JSON + CSV (cells keep signs, exponents, units)',
  usage: USAGE,
  recordType: 'pdfmanager.tables',
  defaults: { leaders: 'strip' },
  async build({ doc, pages, wordOptions, ctx }) {
    const result = await extractTables(doc, { ...wordOptions, pages, imageTables: ctx.args.flags['image-tables'] !== false, newspaperColumns: ctx.args.flags['newspaper-columns'] === true, records: ctx.args.flags.records === true });
    const r = buildTablesRecord(result);
    return { json: r.json, files: r.files, stats: r.stats };
  },
});
