/**
 * The record builders of the data commands (tables, form-schema, metadata, catalog, listing, index, parquet): page words in, JSON record
 * plus side files (CSV, Markdown) out. The command line and the app both call these, so there is one code path. Pure: no files, no
 * environment; the callers read the pages and write the results.
 */
import { extractStructuredRows, normaliseNewspaperRows } from './news';
import { buildFormSchema } from './formSchema';
import { fileStem, tableToCsv, toCsv } from './outputs';
import { extractReportMetadata } from './reportMeta';
import type { ParquetFile } from './parquet';
import { flattenSubEntries, groupAlphabetically, groupsToMarkdown } from '../tables/grouping';
import { parseCatalogEntries, parseIndexPages } from '../tables/indexEntries';
import { parseLeaderRows } from '../tables/leaders';
import type { TableExtraction } from '../tables/extract';

/** Words of one page as the readers return them (same shape the parsers take). */
export type DataPage = Parameters<typeof parseLeaderRows>[0][number];

export interface DataRecord {
  /** The JSON document body (the caller adds recordType, schemaVersion and file). */
  json: Record<string, unknown>;
  /** Extra files: name suffix (after the stem) and text. */
  files: Array<{ suffix: string; text: string }>;
  /** Short stats for the run log and for the app's numbers. */
  stats: Record<string, number | string>;
  /** How many items were found (rows, entries, fields...). */
  count: number;
}

export function buildFormSchemaRecord(input: DataPage[]): DataRecord {
  const s = buildFormSchema(input as never);
  const fields = s.fields.map(f => ({ line: f.line, label: f.label, ...(f.part ? { part: f.part } : {}), page: f.page, ...(f.boxRef ? { boxRef: f.boxRef } : {}), hasEntryBox: f.hasEntryBox }));
  return {
    json: { title: s.title, parts: s.parts, fields },
    files: [{ suffix: 'form-schema.csv', text: toCsv(['page', 'part', 'line', 'label', 'box_ref'], fields.map(f => [f.page, f.part ?? '', f.line, f.label, f.boxRef ?? ''])) }],
    stats: { fields: fields.length, parts: s.parts.length },
    count: fields.length,
  };
}

export function buildMetadataRecord(input: DataPage[]): DataRecord {
  const m = extractReportMetadata(input as never);
  const entry = (e: { id: string; title: string; page?: number; from: 'list' | 'caption' }) => ({ id: e.id, title: e.title, ...(e.page !== undefined ? { page: e.page } : {}), from: e.from });
  return {
    json: {
      title: m.title, authors: m.authors, reportNumber: m.reportNumber, reportId: m.reportId, date: m.date, dateText: m.dateText, abstract: m.abstract,
      figures: m.figures.map(entry), tables: m.tables.map(entry), notes: m.notes,
    },
    files: [],
    stats: { title: m.title.length, authors: m.authors.length, abstractChars: m.abstract.length },
    count: m.figures.length + m.tables.length + m.authors.length + (m.title ? 1 : 0),
  };
}

export function buildCatalogRecord(input: DataPage[]): DataRecord {
  const entries = parseCatalogEntries(input as never).map(e => ({
    heading: e.heading, number: e.number, description: e.description,
    ...(e.price ? { price: e.price } : {}), ...(e.pageLabel ? { pageLabel: e.pageLabel } : {}), sourcePage: e.sourcePage,
  }));
  return {
    json: { entries },
    files: [{ suffix: 'catalog.csv', text: toCsv(['page', 'page_label', 'number', 'heading', 'price', 'description'], entries.map(e => [e.sourcePage, e.pageLabel ?? '', e.number, e.heading, e.price ?? '', e.description])) }],
    stats: { entries: entries.length },
    count: entries.length,
  };
}

export function buildListingRecord(input: DataPage[]): DataRecord {
  const parsed = parseLeaderRows(input);
  const width = Math.max(1, ...parsed.rows.map(r => r.values.length));
  const header = ['page', 'column', 'label', ...Array.from({ length: width }, (_, i) => `value${i + 1}`)];
  const rows = parsed.rows.map(r => [r.page, r.column, r.label, ...Array.from({ length: width }, (_, i) => r.values[i]?.text ?? '')]);
  return {
    json: {
      stats: parsed.stats,
      rows: parsed.rows.map(r => ({
        page: r.page, column: r.column, label: r.label,
        values: r.values.map(c => ({ text: c.text, kind: c.kind, ...(c.value !== undefined ? { value: c.value } : {}), ...(c.unit ? { unit: c.unit } : {}), ...(c.raw !== undefined ? { raw: c.raw } : {}) })),
        hadLeader: r.hadLeader, y: r.y,
      })),
    },
    files: [{ suffix: 'listing.csv', text: toCsv(header, rows) }],
    stats: { rows: parsed.stats.rows, numericShare: parsed.stats.numericShare, alignedShare: parsed.stats.alignedShare },
    count: parsed.rows.length,
  };
}

export function buildIndexRecord(input: DataPage[], options: { dedupe?: boolean } = {}): DataRecord {
  const parsed = parseIndexPages(input as never);
  const grouped = groupAlphabetically(parsed.entries, { maxPage: undefined, dedupe: options.dedupe === true });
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
    count: parsed.entries.length,
  };
}

const round1 = (n: number) => Math.round(n * 10) / 10;

export function buildTablesRecord(result: TableExtraction): DataRecord {
  const tables = result.tables.map((t, i) => ({
    id: `t${i + 1}`,
    page: t.page,
    pages: t.pages,
    box: { x: round1(t.box.x), y: round1(t.box.y), w: round1(t.box.w), h: round1(t.box.h) },
    ...(t.title ? { title: t.title } : {}),
    columnCount: t.columnCount,
    headerRows: t.headerRows,
    header: t.header,
    rows: t.rows.map(r => r.map(c => ({ text: c.text, kind: c.kind, ...(c.value !== undefined ? { value: c.value } : {}), ...(c.unit ? { unit: c.unit } : {}), ...(c.raw !== undefined ? { raw: c.raw } : {}) }))),
    continued: t.continued,
    numericShare: t.numericShare,
    ...(t.ruled ? { ruled: true } : {}),
    ...(t.records ? { records: true } : {}),
  }));
  return {
    json: { pageInfo: result.pages.map(p => ({ page: p.page, source: p.source, isScan: p.isScan, words: p.wordCount, tables: p.tableCount })), tables },
    files: result.tables.map((t, i) => ({ suffix: `table-${i + 1}.csv`, text: tableToCsv(t) })),
    stats: { pages: result.pages.length, tables: tables.length, rows: tables.reduce((s, t) => s + t.rows.length, 0) },
    count: tables.length,
  };
}

/** The Parquet record: page records plus structured rows. `file` is the input's base name. */
export function buildParquetRecord(file: string, parquet: ParquetFile, options: { keepText?: boolean } = {}) {
  const norm = normaliseNewspaperRows(parquet);
  const structured = norm.pages.flatMap(p => extractStructuredRows(p.text).map(r => ({ id: p.id, date: p.date, page: p.page, block: r.block, line: r.line, kind: r.kind, label: r.label, dates: r.dates, numbers: r.numbers, value: r.value, raw: r.raw })));
  const keepText = options.keepText !== false;
  const json = {
    recordType: 'pdfmanager.newspaper',
    schemaVersion: 1,
    file,
    columns: norm.columns,
    rowCount: parquet.numRows,
    pages: norm.pages.map(p => ({ ...p, text: keepText ? p.text : '' })),
    rejected: norm.rejected,
    structuredRows: structured,
  };
  return {
    json,
    /** Side files by stem: page records (no text) and structured rows. */
    csv: (stem: string) => [
      [`${stem}.pages.csv`, toCsv(['id', 'date', 'edition', 'page', 'file_name', 'word_count', 'text_word_count', 'line_count'], norm.pages.map(p => [p.id, p.date, p.edition, p.page, p.fileName, p.wordCount, p.textWordCount, p.lineCount]))] as [string, string],
      [`${stem}.rows.csv`, toCsv(['id', 'date', 'page', 'block', 'line', 'kind', 'label', 'dates', 'numbers', 'value'], structured.map(r => [r.id, r.date, r.page, r.block, r.line, r.kind, r.label, r.dates.join('; '), r.numbers.join('; '), r.value]))] as [string, string],
    ],
    stats: { rows: parquet.numRows, pages: norm.pages.length, rejected: norm.rejected.length, structuredRows: structured.length },
  };
}

export { fileStem };
