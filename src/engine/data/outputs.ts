/**
 * Output helpers shared by the WP3 commands: stable JSON, CSV, and the
 * JSON Schema of every record type. Schemas follow JSON Schema draft 2020-12
 * and are published by `pdfmanager schema <record-type>`.
 */
import type { Table } from '../tables/finder';
import type { Cell } from '../tables/cells';

/** JSON with stable key order (as built), two-space indent, trailing newline, no times. */
export function toJson(value: unknown): string {
  return JSON.stringify(value, null, 2) + '\n';
}

/** One CSV field: quoted when it holds a comma, quote, CR or LF. */
export function csvField(value: string | number | boolean | null | undefined): string {
  const s = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** CSV text (CRLF-free: LF line ends), one header line then rows. */
export function toCsv(header: readonly string[], rows: ReadonlyArray<ReadonlyArray<string | number | boolean | null | undefined>>): string {
  const lines = [header.map(csvField).join(','), ...rows.map(r => r.map(csvField).join(','))];
  return lines.join('\n') + '\n';
}

/** CSV of one table: header row(s) combined into one line, then the data rows, cell text as read. */
export function tableToCsv(table: Table): string {
  const header = table.header.map((h, i) => h || `col${i + 1}`);
  return toCsv(header, table.rows.map(r => r.map((c: Cell) => c.text)));
}

/** Stable file-name stem from an input path: base name without extension, safe characters only. */
export function fileStem(inputPath: string): string {
  const base = inputPath.split(/[\\/]/).pop() ?? inputPath;
  return base.replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9._-]+/g, '_');
}

// ---------------- JSON Schemas ----------------

type Schema = Record<string, unknown>;

const str: Schema = { type: 'string' };
const int: Schema = { type: 'integer' };
const num: Schema = { type: 'number' };
const bool: Schema = { type: 'boolean' };
const arr = (items: Schema): Schema => ({ type: 'array', items });
const obj = (properties: Record<string, Schema>, required?: string[]): Schema => ({
  type: 'object',
  properties,
  required: required ?? Object.keys(properties),
  additionalProperties: false,
});
const opt = (s: Schema): Schema => s;

const CELL: Schema = obj(
  {
    text: str,
    kind: { enum: ['empty', 'number', 'fraction', 'quantity', 'range', 'list', 'text'] },
    value: num,
    unit: str,
    raw: str,
  },
  ['text', 'kind'],
);

const BOX: Schema = obj({ x: num, y: num, w: num, h: num });
const PAGE_REF: Schema = obj({ text: str, raw: str, from: int, to: int, repaired: bool }, ['text', 'from']);

const header = (recordType: string): Record<string, Schema> => ({
  recordType: { const: recordType },
  schemaVersion: { const: 1 },
  file: str,
});

const TABLE: Schema = obj(
  {
    id: str,
    page: int,
    pages: arr(int),
    box: BOX,
    title: str,
    columnCount: int,
    headerRows: arr(arr(str)),
    header: arr(str),
    rows: arr(arr(CELL)),
    continued: bool,
    numericShare: num,
    ruled: bool,
    records: bool,
  },
  ['id', 'page', 'pages', 'box', 'columnCount', 'headerRows', 'header', 'rows', 'continued', 'numericShare'],
);

const INDEX_ENTRY: Schema = {
  type: 'object',
  properties: {
    heading: str,
    sortKey: str,
    pages: arr(PAGE_REF),
    subEntries: { type: 'array', items: { $ref: '#/$defs/entry' } },
    sourcePage: int,
    parent: str,
  },
  required: ['heading', 'sortKey', 'pages', 'subEntries', 'sourcePage'],
  additionalProperties: false,
};

export const SCHEMAS: Record<string, Schema> = {
  'pdfmanager.tables': {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: 'Tables found in a PDF',
    ...obj({ ...header('pdfmanager.tables'), pageInfo: arr(obj({ page: int, source: { enum: ['textLayer', 'ocr'] }, isScan: bool, words: int, tables: int })), tables: arr(TABLE) }),
  },
  'pdfmanager.index': {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: 'Index entries grouped A to Z with a duplicate and gap report',
    $defs: { entry: INDEX_ENTRY },
    ...obj({
      ...header('pdfmanager.index'),
      stats: obj({ pages: int, entries: int, subEntries: int, withPageRefs: int, refShare: num, repairedRefs: int }),
      groups: arr(obj({ letter: str, entries: arr({ $ref: '#/$defs/entry' }) })),
      report: obj({
        entryCount: int,
        letters: arr(str),
        missingLetters: arr(str),
        duplicates: obj({
          exact: arr(obj({ heading: str, count: int, sourcePages: arr(int) })),
          sameHeading: arr(obj({ heading: str, count: int, pages: arr(str) })),
        }),
        outOfOrder: arr(obj({ before: str, after: str, sourcePage: int })),
        runs: int,
        withoutPageRefs: int,
        pageRefsOutOfRange: int,
      }),
    }),
  },
  'pdfmanager.catalog': {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: 'Numbered catalog entries',
    ...obj({
      ...header('pdfmanager.catalog'),
      entries: arr(obj({ heading: str, number: str, description: str, price: str, pageLabel: str, sourcePage: int }, ['heading', 'number', 'description', 'sourcePage'])),
    }),
  },
  'pdfmanager.listing': {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: 'Leader rows (name ..... numbers) from census tables and listings',
    ...obj({
      ...header('pdfmanager.listing'),
      stats: obj({ rows: int, withValues: int, modalValueCount: int, alignedShare: num, numericShare: num }),
      rows: arr(obj({ page: int, column: int, label: str, values: arr(CELL), hadLeader: bool, y: num })),
    }),
  },
  'pdfmanager.metadata': {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: 'Report metadata',
    ...obj({
      ...header('pdfmanager.metadata'),
      title: str,
      authors: arr(str),
      reportNumber: str,
      reportId: str,
      date: str,
      dateText: str,
      abstract: str,
      figures: arr(obj({ id: str, title: str, page: int, from: { enum: ['list', 'caption'] } }, ['id', 'title', 'from'])),
      tables: arr(obj({ id: str, title: str, page: int, from: { enum: ['list', 'caption'] } }, ['id', 'title', 'from'])),
      notes: arr(str),
    }),
  },
  'pdfmanager.newspaper': {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: 'Newspaper pages from a Parquet shard, with structured rows',
    ...obj({
      ...header('pdfmanager.newspaper'),
      columns: arr(str),
      rowCount: int,
      pages: arr(obj({ id: str, date: str, edition: int, page: int, fileName: str, wordCount: int, textWordCount: int, lineCount: int, text: str })),
      rejected: arr(obj({ row: int, reason: str })),
      structuredRows: arr(obj({ id: str, date: str, page: int, block: int, line: int, kind: { enum: ['schedule', 'quote', 'entry'] }, label: str, dates: arr(str), numbers: arr(num), value: str, raw: str })),
    }),
  },
  'pdfmanager.form-schema': {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: 'Form line numbers and labels',
    ...obj({
      ...header('pdfmanager.form-schema'),
      title: str,
      parts: arr(obj({ part: str, title: str, page: int })),
      fields: arr(obj({ line: str, label: str, part: str, page: int, boxRef: str, hasEntryBox: bool }, ['line', 'label', 'page', 'hasEntryBox'])),
    }),
  },
};

void opt;
