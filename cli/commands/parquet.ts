import fs from 'node:fs';
import path from 'node:path';
import { buildParquetRecord } from '../../src/engine/data/builders';
import { fileStem, SCHEMAS, toJson } from '../../src/engine/data/outputs';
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
  const built = buildParquetRecord(path.basename(input), file, { keepText: flags.text !== false });
  const json = built.json;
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
    const files: Array<[string, string]> = [[`${stem}.parquet.json`, text], ...built.csv(stem)];
    for (const [name, content] of files) {
      const p = path.join(outDir, name);
      fs.writeFileSync(p, content);
      outputs.push(p);
    }
  } else ctx.out(text);
  return { input, sha256, status: 'ok', outputs, ms: Date.now() - started, stats: { ...built.stats } };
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
