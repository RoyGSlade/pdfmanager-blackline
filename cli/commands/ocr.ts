import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ocrPagesFull as ocrPages } from '../../src/engine/ocr/pipeline';
import type { EnhancedOcrOptions, EnhancedOcrResult } from '../../src/engine/imaging/ocr';
import { layoutColumnSplitter } from '../../src/engine/imaging/columns';
import { splitColumnsFromImage } from '../../src/engine/layout';
import { createOcrService } from '../../src/engine/ocr/service';
import { PdfOpenError } from '../../src/engine/platform/types';
import { intFlag, parsePageRange, stringFlag } from '../lib/args';
import { readInput } from '../lib/files';
import { sha256Hex } from '../lib/runlog';
import { CliError, type CliCommand, type FileResult, type FileRunOptions, type ParsedArgs } from '../lib/types';

const USAGE = `pdfmanager ocr <pdf> [--format text|markdown|words|json] [--pages 1-3] [--out file]
                [--dpi N] [--psm N] [--workers N] [--no-deskew] [--no-columns] [--no-correct]

Reads the page IMAGES (never an existing text layer) with preprocessing
(deskew, paper clean-up, upscaling of small print), column-aware blocks and
code-aware correction, and writes the text.
  --format   text (default) | markdown (page headings, blank line between blocks)
             | words (JSON: every word with box in points, confidence) | json (words + blocks + skew)
  --pages    pages to read (default all)
  --dpi      working resolution, 100-600 (default 300, lowered so the page is at most 3000 px wide)
  --psm      force one Tesseract page-segmentation mode for every block
  --workers  most OCR workers (default min(cores-1, 4))
  --splitter xycut (default, built in) | layout (WP2's column finder)
  --no-deskew / --no-columns / --no-correct  switch a step off
  --out      write to a file instead of stdout`;

export function ocrOptionsFromFlags(flags: ParsedArgs['flags']): EnhancedOcrOptions {
  const o: EnhancedOcrOptions = {};
  if (flags.dpi !== undefined) o.dpi = intFlag(flags, 'dpi', 300, 100, 600);
  if (flags.psm !== undefined) o.psm = intFlag(flags, 'psm', 3, 0, 13);
  if (flags.deskew === false) o.deskew = false;
  if (flags.columns === false) o.columns = false;
  else if (flags.splitter === 'layout') o.columns = layoutColumnSplitter(img => splitColumnsFromImage(img));
  else if (flags.splitter !== undefined && flags.splitter !== 'xycut') throw new CliError('--splitter must be xycut or layout.', 2);
  if (flags.correct === false) o.postCorrect = false;
  if (flags['min-confidence'] !== undefined) o.minConfidence = intFlag(flags, 'min-confidence', 25, 0, 100);
  return o;
}

function render(format: string, file: string, pages: Map<number, EnhancedOcrResult>): string {
  const nums = [...pages.keys()].sort((a, b) => a - b);
  if (format === 'text') return nums.map(n => pages.get(n)!.text).join('\n\n\f\n') + '\n';
  if (format === 'markdown') return nums.map(n => `## Page ${n}\n\n${pages.get(n)!.text}`).join('\n\n') + '\n';
  const round = (v: number) => Math.round(v * 100) / 100;
  if (format === 'words') {
    return JSON.stringify({ file, units: 'pt-top-left', pages: nums.map(n => ({ page: n, words: pages.get(n)!.words.map(w => ({ text: w.text, x: round(w.box.x), y: round(w.box.y), w: round(w.box.w), h: round(w.box.h), conf: Math.round(w.confidence), baseline: round(w.baseline) })) })) }, null, 1) + '\n';
  }
  if (format === 'json') {
    return JSON.stringify({ file, units: 'pt-top-left', pages: nums.map(n => { const r = pages.get(n)!; return { page: n, skewDeg: r.skewDeg, dpi: r.dpi, meanConfidence: round(r.meanConfidence), blocks: r.blocks.map(b => ({ box: b.box, psm: b.psm, scale: round(b.scale), text: b.text })), words: r.words }; }) }, null, 1) + '\n';
  }
  throw new CliError('--format must be text, markdown, words or json.', 2);
}

async function run(ctx: Parameters<CliCommand['run']>[0], input: string, flags: ParsedArgs['flags']): Promise<{ text: string; sha256: string; pages: number; words: number }> {
  const format = stringFlag({ flags }, 'format') ?? 'text';
  if (!['text', 'markdown', 'words', 'json'].includes(format)) throw new CliError('--format must be text, markdown, words or json.', 2);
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
    const results = await ocrPages(ctx.platform, service, doc, pages, ocrOptionsFromFlags(flags), (n, r, ms) => ctx.note(`page ${n}: ${r.words.length} words, skew ${r.skewDeg.toFixed(2)}, ${ms} ms`));
    return { text: render(format, path.basename(input), results), sha256: sha256Hex(bytes), pages: results.size, words: [...results.values()].reduce((s, r) => s + r.words.length, 0) };
  } finally {
    await service.close();
    await doc.loadingTask.destroy();
  }
}

const command: CliCommand = {
  name: 'ocr',
  booleanFlags: ['columns', 'correct', 'deskew'],
  summary: 'OCR a scan with preprocessing and column-aware reading (text, markdown or word boxes)',
  usage: USAGE,
  outputExtension: '.txt',

  async run(ctx) {
    const [input, ...extra] = ctx.args.positionals;
    if (!input || extra.length) throw new CliError(`Give exactly one PDF.\n\n${USAGE}`, 2);
    const { text } = await run(ctx, input, ctx.args.flags);
    const out = stringFlag(ctx.args, 'out');
    if (out) { fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true }); fs.writeFileSync(out, text); ctx.note(`wrote ${out}`); } else ctx.out(text);
    return 0;
  },

  async runFile(ctx, input, options: FileRunOptions): Promise<FileResult> {
    const started = Date.now();
    const res: FileResult = { input, sha256: '', status: 'ok', outputs: [], ms: 0 };
    try {
      const r = await run(ctx, input, options.flags);
      res.sha256 = r.sha256;
      if (options.outPath) { fs.mkdirSync(path.dirname(path.resolve(options.outPath)), { recursive: true }); fs.writeFileSync(options.outPath, r.text); res.outputs.push(options.outPath); }
      res.stats = { pages: r.pages, words: r.words };
    } catch (e) {
      res.status = 'error';
      res.error = e instanceof CliError || e instanceof PdfOpenError ? e.message : `Unexpected problem: ${(e as Error).message}`;
    }
    res.ms = Date.now() - started;
    return res;
  },
};

export default command;
