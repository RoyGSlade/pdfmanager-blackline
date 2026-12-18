import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ocrPagesFull as ocrPages } from '../../src/engine/ocr/pipeline';
import { createOcrService } from '../../src/engine/ocr/service';
import { PdfOpenError } from '../../src/engine/platform/types';
import { makeSearchable, pagesWithVisibleText } from '../../src/engine/searchable';
import { intFlag, parsePageRange, stringFlag } from '../lib/args';
import { readInput } from '../lib/files';
import { sha256Hex } from '../lib/runlog';
import { CliError, type CliCommand, type CommandContext, type FileResult, type FileRunOptions, type ParsedArgs } from '../lib/types';
import { ocrOptionsFromFlags } from './ocr';

const USAGE = `pdfmanager searchable <pdf> --out <file.pdf> [--pages 1-3] [--dpi N] [--workers N]
                      [--keep-existing-text] [--force] [--no-deskew] [--no-columns] [--no-correct]

Adds an invisible, positioned text layer (render mode 3) read from the page
IMAGES. Image streams are not re-encoded and the visible page is unchanged.
Any earlier hidden text layer on a processed page is removed first (use
--keep-existing-text to keep it). Pages that already show real text (born
digital) are skipped unless --force. Pages not selected are copied unchanged.
Prints one line of stats; --stats <file.json> writes them as JSON too.`;

interface Stats { pages: number; skippedBornDigital: number; words: number; hiddenLayersRemoved: number; bytesIn: number; bytesOut: number; sizeRatio: number; meanConfidence: number }

async function run(ctx: CommandContext, input: string, outPath: string, flags: ParsedArgs['flags']): Promise<{ stats: Stats; sha256: string }> {
  const bytes = readInput(input);
  const doc = await ctx.platform.loadPdf(bytes);
  const workers = flags.workers === undefined ? undefined : intFlag(flags, 'workers', 1, 1, 16);
  const service = createOcrService(ctx.platform, { maxWorkers: workers, cores: os.availableParallelism() });
  try {
    let pages = Array.from({ length: doc.numPages }, (_, i) => i + 1);
    const spec = stringFlag({ flags }, 'pages');
    if (spec) {
      pages = parsePageRange(spec).filter(p => p <= doc.numPages);
      if (!pages.length) throw new CliError(`"${input}" has ${doc.numPages} page(s); --pages ${spec} selects none of them.`, 2);
    }
    // Born-digital pages (real visible text) are skipped. Detected from the content stream, not from "has any text",
    // because scans usually carry an invisible layer that must be replaced.
    const visible = await pagesWithVisibleText(bytes);
    const todo: number[] = [];
    let skipped = 0;
    for (const n of pages) {
      if (flags.force !== true && visible[n - 1]) { skipped++; continue; }
      todo.push(n);
    }
    const results = await ocrPages(ctx.platform, service, doc, todo, ocrOptionsFromFlags(flags), (n, r, ms) => ctx.note(`page ${n}: ${r.words.length} words, skew ${r.skewDeg.toFixed(2)}, ${ms} ms`));
    const { bytes: out, stats } = await makeSearchable(bytes, todo.map(n => ({ pageNumber: n, words: results.get(n)!.words, groups: results.get(n)!.blocks.map(b => b.words), skewDeg: results.get(n)!.skewDeg })), { stripExisting: flags['keep-existing-text'] !== true });
    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    fs.writeFileSync(outPath, out);
    const confs = [...results.values()].map(r => r.meanConfidence).filter(c => c > 0);
    const s: Stats = {
      pages: stats.pagesWritten, skippedBornDigital: skipped, words: stats.wordsWritten, hiddenLayersRemoved: stats.hiddenLayersRemoved,
      bytesIn: stats.bytesIn, bytesOut: stats.bytesOut, sizeRatio: Math.round((stats.bytesOut / stats.bytesIn) * 1000) / 1000,
      meanConfidence: confs.length ? Math.round((confs.reduce((a, b) => a + b, 0) / confs.length) * 10) / 10 : 0,
    };
    return { stats: s, sha256: sha256Hex(bytes) };
  } finally {
    await service.close();
    await doc.loadingTask.destroy();
  }
}

const command: CliCommand = {
  name: 'searchable',
  booleanFlags: ['force', 'keep-existing-text'],
  summary: 'Add an invisible OCR text layer to a scanned PDF (no image re-encoding)',
  usage: USAGE,
  outputExtension: '.pdf',

  async run(ctx) {
    const [input, ...extra] = ctx.args.positionals;
    const out = stringFlag(ctx.args, 'out');
    if (!input || extra.length || !out) throw new CliError(`Give one PDF and --out <file.pdf>.\n\n${USAGE}`, 2);
    if (path.resolve(out) === path.resolve(input)) throw new CliError('--out must not be the input file.', 2);
    const { stats } = await run(ctx, input, out, ctx.args.flags);
    const sf = stringFlag(ctx.args, 'stats');
    if (sf) fs.writeFileSync(sf, JSON.stringify(stats, null, 2) + '\n');
    ctx.out(`${path.basename(out)}: ${stats.pages} page(s) read, ${stats.words} words, ${stats.hiddenLayersRemoved} old hidden layer(s) removed, ${stats.skippedBornDigital} born-digital skipped, size x${stats.sizeRatio}\n`);
    return 0;
  },

  async runFile(ctx, input, options: FileRunOptions): Promise<FileResult> {
    const started = Date.now();
    const res: FileResult = { input, sha256: '', status: 'ok', outputs: [], ms: 0 };
    try {
      if (!options.outPath) throw new CliError('searchable needs an output path.', 2);
      const r = await run(ctx, input, options.outPath, options.flags);
      res.sha256 = r.sha256;
      res.outputs.push(options.outPath);
      res.stats = { ...r.stats };
    } catch (e) {
      res.status = 'error';
      res.error = e instanceof CliError || e instanceof PdfOpenError ? e.message : `Unexpected problem: ${(e as Error).message}`;
    }
    res.ms = Date.now() - started;
    return res;
  },
};

export default command;
