import fs from 'node:fs';
import path from 'node:path';
import { extractStructuredRows, normaliseNewspaperRows } from '../../src/engine/data/news';
import { fileStem, SCHEMAS, toCsv, toJson } from '../../src/engine/data/outputs';
import { ParquetError, readParquet } from '../../src/engine/data/parquet';
import { validateJson } from '../../src/engine/data/validate';
import { stringFlag } from '../lib/args';
import { readInput } from '../lib/files';
import { sha256Hex } from '../lib/runlog';
import { CliError, type CliCommand, type CommandContext, type FileResult, type FileRunOptions } from '../lib/types';

const USAGE = `pdfmanager parquet <file.parquet> [--out-dir dir] [--no-text]

Reads a newspaper Parquet shard (pure TypeScript reader, no network) into
normalised page records (id, date, edition, page, file name, word counts, text)
plus structured rows found in compact blocks (shipping schedules, market
quotes: label with dates or numbers).

Outputs: <stem>.parquet.json (schema: pdfmanager.newspaper) and, with
--out-dir, <stem>.pages.csv (one row per page, without text) and
<stem>.rows.csv (structured rows).
  --no-text   leave the page text out of the JSON (counts only)
  --out-dir   write files into this folder (default: print JSON to stdout)
  --no-validate  skip checking the output against its JSON Schema`;

async function convert(ctx: CommandContext, input: string, flags: FileRunOptions['flags'], outDir?: string, outFile?: string): Promise<FileResult> {
  const started = Date.now();
  const bytes = readInput(input);
  const sha256 = sha256Hex(bytes);
  let file;
  try {
    file = await readParquet(bytes);
  } catch (e) {
    if (e instanceof ParquetError) throw new CliError(`"${input}": ${e.message}`);
    throw e;
  }
  const norm = normaliseNewspaperRows(file);
  const structured = norm.pages.flatMap(p => extractStructuredRows(p.text).map(r => ({ id: p.id, date: p.date, page: p.page, block: r.block, line: r.line, kind: r.kind, label: r.label, dates: r.dates, numbers: r.numbers, value: r.value, raw: r.raw })));
  const keepText = flags.text !== false;
  const json = {
    recordType: 'pdfmanager.newspaper',
    schemaVersion: 1,
    file: path.basename(input),
    columns: norm.columns,
    rowCount: file.numRows,
    pages: norm.pages.map(p => ({ ...p, text: keepText ? p.text : '' })),
    rejected: norm.rejected,
    structuredRows: structured,
  };
  if (flags.validate !== false) {
    const errors = validateJson(SCHEMAS['pdfmanager.newspaper'], json);
    if (errors.length) throw new CliError(`Output does not match its JSON Schema: ${errors.slice(0, 3).join('; ')}`);
  }
  const text = toJson(json);
  const outputs: string[] = [];
  if (outFile) {
    fs.mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
    fs.writeFileSync(outFile, text);
    outputs.push(outFile);
  } else if (outDir) {
    fs.mkdirSync(outDir, { recursive: true });
    const stem = fileStem(input);
    const files: Array<[string, string]> = [
      [`${stem}.parquet.json`, text],
      [`${stem}.pages.csv`, toCsv(['id', 'date', 'edition', 'page', 'file_name', 'word_count', 'text_word_count', 'line_count'], norm.pages.map(p => [p.id, p.date, p.edition, p.page, p.fileName, p.wordCount, p.textWordCount, p.lineCount]))],
      [`${stem}.rows.csv`, toCsv(['id', 'date', 'page', 'block', 'line', 'kind', 'label', 'dates', 'numbers', 'value'], structured.map(r => [r.id, r.date, r.page, r.block, r.line, r.kind, r.label, r.dates.join('; '), r.numbers.join('; '), r.value]))],
    ];
    for (const [name, content] of files) {
      const p = path.join(outDir, name);
      fs.writeFileSync(p, content);
      outputs.push(p);
    }
  } else ctx.out(text);
  return { input, sha256, status: 'ok', outputs, ms: Date.now() - started, stats: { rows: file.numRows, pages: norm.pages.length, rejected: norm.rejected.length, structuredRows: structured.length } };
}

const command: CliCommand = {
  name: 'parquet',
  booleanFlags: ['text', 'validate'],
  summary: 'Read a newspaper Parquet shard into page records and structured rows',
  usage: USAGE,
  outputExtension: '.json',
  async run(ctx) {
    const [input, ...extra] = ctx.args.positionals;
    if (!input || extra.length) throw new CliError(`Give exactly one Parquet file.\n\n${USAGE}`, 2);
    const r = await convert(ctx, input, ctx.args.flags, stringFlag(ctx.args, 'out-dir'), stringFlag(ctx.args, 'out'));
    for (const o of r.outputs) ctx.note(`wrote ${o}`);
    return 0;
  },
};

export default command;
