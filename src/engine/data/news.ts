/**
 * Newspaper data: normalised page records from the Parquet shards, and
 * structured rows (label + dates / numbers) from compact blocks such as
 * shipping schedules, market quotes and notice lists. Works on plain text
 * lines, so the same code serves Parquet text and OCR text.
 */
import type { ParquetFile } from './parquet';
import { describeCell, stripLeaders } from '../tables/cells';

export interface NewspaperPage {
  /** LCCN style title id, e.g. "sn85042252". */
  id: string;
  /** ISO date "YYYY-MM-DD". */
  date: string;
  edition: number;
  page: number;
  fileName: string;
  /** Word count as stored in the shard. */
  wordCount: number;
  /** Words found in the text by splitting on whitespace. */
  textWordCount: number;
  lineCount: number;
  text: string;
}

export interface NormaliseResult {
  pages: NewspaperPage[];
  /** Rows that could not be turned into a page record, with the reason. */
  rejected: Array<{ row: number; reason: string }>;
  /** Column names found in the file. */
  columns: string[];
}

function asInt(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isInteger(v)) return v;
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'string' && /^\d+$/.test(v.trim())) return Number(v);
  return undefined;
}

/** Turns shard rows into typed page records. Every row is accounted for: normalised or listed in `rejected`. */
export function normaliseNewspaperRows(file: ParquetFile): NormaliseResult {
  const pages: NewspaperPage[] = [];
  const rejected: NormaliseResult['rejected'] = [];
  file.rows.forEach((row, i) => {
    const text = typeof row.text === 'string' ? row.text : '';
    const id = typeof row.id === 'string' ? row.id.trim() : '';
    const date = typeof row.date === 'string' ? row.date.trim() : '';
    const edition = asInt(row.edition);
    const page = asInt(row.page);
    const wordCount = asInt(row.word_count);
    if (!id) return rejected.push({ row: i, reason: 'missing id' });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return rejected.push({ row: i, reason: `bad date "${date}"` });
    if (edition === undefined || page === undefined) return rejected.push({ row: i, reason: 'edition or page is not a whole number' });
    pages.push({
      id,
      date,
      edition,
      page,
      fileName: typeof row.file_name === 'string' ? row.file_name : '',
      wordCount: wordCount ?? 0,
      textWordCount: text.split(/\s+/).filter(Boolean).length,
      lineCount: text.split('\n').filter(l => l.trim()).length,
      text,
    });
  });
  pages.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id) || a.edition - b.edition || a.page - b.page);
  return { pages, rejected, columns: file.columns.map(c => c.name) };
}

export type RowKind = 'schedule' | 'quote' | 'entry';

export interface StructuredRow {
  /** Block number within the text (blocks are runs of three or more alike lines). */
  block: number;
  /** 0-based line number of the row in the text. */
  line: number;
  kind: RowKind;
  /** Name, ship, commodity or party: the text before the values. */
  label: string;
  /** Dates as printed ("Feb. 16"). */
  dates: string[];
  /** Numbers read from the values. */
  numbers: number[];
  /** Value text as printed (after the label). */
  value: string;
  /** The whole line. */
  raw: string;
}

const MONTH = '(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)';
const DATE = new RegExp(`\\b(${MONTH})[.,]?\\s*([0-9lIO'!]{1,2})\\b`, 'g');

function fixDay(s: string): string {
  return s.replace(/[lI!']/g, '1').replace(/O/g, '0');
}

/** Classifies one line as a candidate row, or undefined. */
function readRow(line: string, index: number): Omit<StructuredRow, 'block'> | undefined {
  const raw = line.trim();
  if (raw.length < 5 || raw.length > 140) return undefined;
  const { text, hadLeader } = stripLeaders(raw);
  const dates: string[] = [];
  let m: RegExpExecArray | null;
  const re = new RegExp(DATE.source, 'g');
  while ((m = re.exec(text))) dates.push(`${m[1]}. ${fixDay(m[2])}`);
  // label: leading words up to the first value (digit run, date, or leader gap)
  const lab = /^([A-Za-z][A-Za-z.'’&-]*(?:\s+[A-Za-z.'’&-]+){0,4}?)[\s.,:;·-]*(?=\s[$\d]|[$\d]|\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b|$)/.exec(text);
  if (!lab) return undefined;
  const label = lab[1].replace(/[\s.,:;·-]+$/, '').trim();
  const value = text.slice(lab[0].length).trim() || '';
  if (label.length < 2 || !value) return undefined;
  const numbers: number[] = [];
  const tokens = value.split(/\s+/).filter(Boolean);
  let valueTokens = 0;
  for (const tok of tokens) {
    const c = describeCell(tok.replace(/^[$]/, '').replace(/[,;.]$/, ''));
    if (c.kind === 'number' && c.value !== undefined) { numbers.push(c.value); valueTokens++; }
    else if (new RegExp(`^${MONTH}\\.?$`).test(tok) || /^[$]?\d/.test(tok) || /^(?:cts?\.?|per|bbl|lb|lbs|ton|tons|bu|doz)$/i.test(tok)) valueTokens++;
  }
  // A row is a label followed by (mostly) values. Prose lines fail this.
  if (tokens.length > 9 || valueTokens < Math.ceil(tokens.length * 0.6)) return undefined;
  if (dates.length) return { line: index, kind: 'schedule', label, dates, numbers, value, raw };
  if (numbers.length && (hadLeader || /[$]|\d\.\d|\d{2,}/.test(value))) return { line: index, kind: 'quote', label, dates, numbers, value, raw };
  return undefined;
}

/**
 * Finds compact blocks: three or more consecutive candidate rows of the same
 * kind (one stray line inside a block is tolerated). Returns rows with block numbers.
 */
export function extractStructuredRows(text: string): StructuredRow[] {
  const lines = text.split('\n');
  const cand = lines.map((l, i) => readRow(l, i));
  const out: StructuredRow[] = [];
  let block = 0;
  let i = 0;
  while (i < lines.length) {
    const first = cand[i];
    if (!first) { i++; continue; }
    const run = [first];
    let j = i + 1;
    let strays = 0;
    while (j < lines.length) {
      const c = cand[j];
      if (c && c.kind === first.kind) { run.push(c); strays = 0; j++; continue; }
      if (strays < 1 && j + 1 < lines.length && cand[j + 1] && cand[j + 1]!.kind === first.kind) { strays++; j++; continue; }
      break;
    }
    if (run.length >= 3) {
      block++;
      for (const r of run) out.push({ ...r, block });
    }
    i = Math.max(j, i + 1);
  }
  return out;
}
