import fs from 'node:fs';
import path from 'node:path';
import { analyzeDocument, pageText, type OcrMode } from '../../src/engine/doc/analyze';
import type { DocumentAnalysis } from '../../src/engine/doc/model';
import { createOcrService } from '../../src/engine/ocr/service';
import { PdfOpenError } from '../../src/engine/platform/types';
import { intFlag, parsePageRange, stringFlag } from '../lib/args';
import { readInput } from '../lib/files';
import { sha256Hex, toolVersion } from '../lib/runlog';
import { CliError, type CliCommand, type CommandContext, type FileResult, type FileRunOptions } from '../lib/types';

const USAGE = `pdfmanager analyze <pdf> [--pages 1-3] [--ocr auto|force|off] [--dpi 300] [--psm 3] [--json] [--out file]

Reads a PDF into the document model: page size, rotation, text layer, and OCR
words (positions in points from the top-left of the page).
  --pages   pages to read, e.g. 1-3,5 (default: all)
  --ocr     auto: OCR pages without text (default) | force: OCR every page | off
  --dpi     OCR render resolution, 72-600 (default 300)
  --psm     Tesseract page segmentation mode 0-13 (default 3)
  --json    print the full result as JSON (default prints a short summary)
  --out     write the result to a file (JSON when --json or the name ends in .json)
  --workers most OCR workers (default min(cores-1, 4))`;

function readMode(flags: FileRunOptions['flags']): OcrMode {
  const v = stringFlag({ flags }, 'ocr') ?? 'auto';
  if (v !== 'auto' && v !== 'force' && v !== 'off') throw new CliError('--ocr must be auto, force or off.', 2);
  return v;
}

export interface AnalyzeOutput {
  file: string;
  sha256: string;
  toolVersion: string;
  analysis: DocumentAnalysis;
}

/** Runs analysis on one file. Deterministic: no times in the result. */
export async function analyzeFile(ctx: CommandContext, input: string, flags: FileRunOptions['flags']): Promise<AnalyzeOutput> {
  const mode = readMode(flags);
  const dpi = intFlag(flags, 'dpi', 300, 72, 600);
  const psm = intFlag(flags, 'psm', 3, 0, 13);
  const workers = flags.workers === undefined ? undefined : intFlag(flags, 'workers', 1, 1, 16);
  const pagesFlag = stringFlag({ flags }, 'pages');
  const bytes = readInput(input);
  const sha256 = sha256Hex(bytes);
  const doc = await ctx.platform.loadPdf(bytes);
  const ocrService = mode === 'off' ? undefined : createOcrService(ctx.platform, { maxWorkers: workers, cores: (await import('node:os')).availableParallelism() });
  try {
    let pages: number[] | undefined;
    if (pagesFlag) {
      pages = parsePageRange(pagesFlag).filter(p => p <= doc.numPages);
      if (pages.length === 0) throw new CliError(`"${input}" has ${doc.numPages} page(s); --pages ${pagesFlag} selects none of them.`, 2);
    }
    const analysis = await analyzeDocument(doc, { pages, ocr: mode, dpi, psm, ocrService });
    return { file: path.basename(input), sha256, toolVersion: toolVersion(), analysis };
  } finally {
    await ocrService?.close();
    await doc.loadingTask.destroy();
  }
}

function summary(result: AnalyzeOutput): string {
  const lines = [`${result.file}: ${result.analysis.pageCount} page(s), sha256 ${result.sha256.slice(0, 12)}`];
  for (const p of result.analysis.pages) {
    const ocrWords = p.words.filter(w => w.source === 'ocr').length;
    const textWords = p.words.length - ocrWords;
    const conf = p.ocrMeanConfidence === undefined ? '' : `, OCR confidence ${p.ocrMeanConfidence.toFixed(0)}`;
    lines.push(`  page ${p.pageNumber}: ${p.width}x${p.height} pt, rotation ${p.rotation}, text layer ${p.hasTextLayer ? 'yes' : 'no'}, ${textWords} text words, ${ocrWords} OCR words${conf}`);
    const preview = pageText(p).replace(/\s+/g, ' ').slice(0, 160);
    if (preview) lines.push(`    ${preview}`);
  }
  return lines.join('\n') + '\n';
}

function render(result: AnalyzeOutput, flags: FileRunOptions['flags'], outPath?: string): string {
  const asJson = flags.json === true || (outPath !== undefined && outPath.endsWith('.json'));
  return asJson ? JSON.stringify(result, null, 2) + '\n' : summary(result);
}

const command: CliCommand = {
  name: 'analyze',
  booleanFlags: ['json'],
  summary: 'Read a PDF into the document model (text layer and OCR words)',
  usage: USAGE,
  outputExtension: '.json',

  async run(ctx) {
    const [input, ...extra] = ctx.args.positionals;
    if (!input || extra.length) throw new CliError(`Give exactly one PDF.\n\n${USAGE}`, 2);
    const outPath = stringFlag(ctx.args, 'out');
    const result = await analyzeFile(ctx, input, ctx.args.flags);
    const text = render(result, ctx.args.flags, outPath);
    if (outPath) {
      fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
      fs.writeFileSync(outPath, text);
      ctx.note(`wrote ${outPath}`);
    } else {
      ctx.out(text);
    }
    return 0;
  },

  async runFile(ctx, input, options): Promise<FileResult> {
    const started = Date.now();
    const out: FileResult = { input, sha256: '', status: 'ok', outputs: [], ms: 0 };
    try {
      const result = await analyzeFile(ctx, input, { ...options.flags, json: true });
      out.sha256 = result.sha256;
      const text = render(result, { ...options.flags, json: true }, options.outPath);
      if (options.outPath) {
        fs.mkdirSync(path.dirname(path.resolve(options.outPath)), { recursive: true });
        fs.writeFileSync(options.outPath, text);
        out.outputs.push(options.outPath);
      }
      out.stats = {
        pages: result.analysis.pages.length,
        words: result.analysis.pages.reduce((s, p) => s + p.words.length, 0),
      };
    } catch (error) {
      out.status = 'error';
      out.error = error instanceof CliError || error instanceof PdfOpenError ? error.message : `Unexpected problem: ${(error as Error).message}`;
    }
    out.ms = Date.now() - started;
    return out;
  },
};

export default command;
