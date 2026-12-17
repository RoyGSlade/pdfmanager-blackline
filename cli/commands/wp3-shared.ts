/**
 * Shared plumbing for the WP3 data commands (tables, index, catalog, listing,
 * metadata, form-schema). Not a command itself (no default export), so the
 * registry skips it.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { SCHEMAS } from '../../src/engine/data/outputs';
import { validateJson } from '../../src/engine/data/validate';
import { fileStem, toJson } from '../../src/engine/data/outputs';
import { createOcrService, type OcrService } from '../../src/engine/ocr/service';
import { PdfOpenError } from '../../src/engine/platform/types';
import type { Platform } from '../../src/engine/platform/types';
import type { PageWordsOptions, WordSourceMode } from '../../src/engine/tables/pageWords';
import { intFlag, parsePageRange, stringFlag } from '../lib/args';
import { readInput } from '../lib/files';
import { sha256Hex } from '../lib/runlog';
import { CliError, type CliCommand, type CommandContext, type FileResult, type FileRunOptions } from '../lib/types';

export const COMMON_OPTIONS = `  --pages      pages to read, e.g. 1-3,5 (default: all)
  --source     where words come from: auto (text layer for born-digital pages, OCR for scans; default) | text | ocr
  --dpi        OCR resolution, 72-600 (default 300)
  --psm        Tesseract page segmentation mode 0-13 (default: 3, or 6 for listings)
  --workers    OCR workers, 1-4 (default 2)
  --rules      strip: erase ruling lines before OCR and use them as cell borders (needs straight, unskewed scans) | keep (default)
  --no-reread  skip the second reading of figures (page numbers, amounts) that the first reading was unsure of (index and catalog; listing leaves it off, measured no gain)
  --leaders    strip: erase dotted leaders before OCR (default for index, catalog and listing) | keep
  --out-dir    write the output files into this folder (default: print JSON to stdout)
  --no-validate  skip checking the output against its JSON Schema`;

export interface Wp3Env {
  ctx: CommandContext;
  doc: PDFDocumentProxy;
  platform: Platform;
  ocrService?: OcrService;
  pages: number[];
  wordOptions: PageWordsOptions;
  file: string;
  sha256: string;
}

export interface Wp3Result {
  /** The JSON document (has recordType and schemaVersion). */
  json: Record<string, unknown>;
  /** Extra files to write with --out-dir: name suffix (after the stem) and text. */
  files?: Array<{ suffix: string; text: string }>;
  /** Short stats for the run log. */
  stats?: Record<string, number | string>;
}

export interface Wp3Spec {
  name: string;
  summary: string;
  usage: string;
  recordType: string;
  /** Value-less flags this command adds to --no-validate (see CliCommand.booleanFlags). */
  booleanFlags?: string[];
  /** Default Tesseract mode and leader handling for this command. */
  defaults?: { psm?: number; leaders?: 'strip' | 'keep'; rules?: 'strip' | 'keep'; maxPages?: number; reread?: boolean };
  build(env: Wp3Env): Promise<Wp3Result>;
}

function sourceFlag(flags: FileRunOptions['flags']): WordSourceMode {
  const v = stringFlag({ flags }, 'source') ?? 'auto';
  if (v !== 'auto' && v !== 'text' && v !== 'ocr') throw new CliError('--source must be auto, text or ocr.', 2);
  return v;
}

async function runOne(ctx: CommandContext, spec: Wp3Spec, input: string, flags: FileRunOptions['flags'], outDir?: string, outFile?: string): Promise<FileResult> {
  const started = Date.now();
  const bytes = readInput(input);
  const sha256 = sha256Hex(bytes);
  const doc = await ctx.platform.loadPdf(bytes);
  const source = sourceFlag(flags);
  const dpi = intFlag(flags, 'dpi', 300, 72, 600);
  const psm = intFlag(flags, 'psm', spec.defaults?.psm ?? 3, 0, 13);
  const workers = intFlag(flags, 'workers', 2, 1, 4);
  const leaders = stringFlag({ flags }, 'leaders') ?? spec.defaults?.leaders ?? 'keep';
  if (leaders !== 'strip' && leaders !== 'keep') throw new CliError('--leaders must be strip or keep.', 2);
  const rulesMode = stringFlag({ flags }, 'rules') ?? spec.defaults?.rules ?? 'keep';
  if (rulesMode !== 'strip' && rulesMode !== 'keep') throw new CliError('--rules must be strip or keep.', 2);
  const pagesFlag = stringFlag({ flags }, 'pages');
  let pages = Array.from({ length: doc.numPages }, (_, i) => i + 1);
  if (pagesFlag) {
    pages = parsePageRange(pagesFlag).filter(p => p <= doc.numPages);
    if (!pages.length) throw new CliError(`"${input}" has ${doc.numPages} page(s); --pages ${pagesFlag} selects none of them.`, 2);
  } else if (spec.defaults?.maxPages) {
    pages = pages.slice(0, spec.defaults.maxPages);
  }
  const ocrService = source === 'text' ? undefined : createOcrService(ctx.platform, { maxWorkers: workers, cores: os.availableParallelism() });
  try {
    const result = await spec.build({
      ctx,
      doc,
      platform: ctx.platform,
      ocrService,
      pages,
      wordOptions: { source, ocrService, dpi, psm, platform: ctx.platform, stripLeaders: leaders === 'strip', stripRules: rulesMode === 'strip', rereadNumbers: spec.defaults?.reread === true && flags.reread !== false },
      file: path.basename(input),
      sha256,
    });
    const json = { recordType: spec.recordType, schemaVersion: 1, file: path.basename(input), ...result.json };
    if (flags.validate !== false) {
      const errors = validateJson(SCHEMAS[spec.recordType], json);
      if (errors.length) throw new CliError(`Output does not match its JSON Schema (${spec.recordType}): ${errors.slice(0, 3).join('; ')}`);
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
      const main = path.join(outDir, `${stem}.${spec.name}.json`);
      fs.writeFileSync(main, text);
      outputs.push(main);
      for (const f of result.files ?? []) {
        const p = path.join(outDir, `${stem}.${f.suffix}`);
        fs.writeFileSync(p, f.text);
        outputs.push(p);
      }
    } else {
      ctx.out(text);
    }
    return { input, sha256, status: 'ok', outputs, ms: Date.now() - started, stats: result.stats };
  } finally {
    await ocrService?.close();
    await doc.loadingTask.destroy();
  }
}

/** Builds a CliCommand from a spec. */
export function makeWp3Command(spec: Wp3Spec): CliCommand {
  return {
    name: spec.name,
    booleanFlags: ['validate', 'reread', ...(spec.booleanFlags ?? [])],
    summary: spec.summary,
    usage: spec.usage,
    outputExtension: '.json',
    async run(ctx) {
      const [input, ...extra] = ctx.args.positionals;
      if (!input || extra.length) throw new CliError(`Give exactly one PDF.\n\n${spec.usage}`, 2);
      const outDir = stringFlag(ctx.args, 'out-dir');
      const outFile = stringFlag(ctx.args, 'out');
      const r = await runOne(ctx, spec, input, ctx.args.flags, outDir, outFile);
      for (const o of r.outputs) ctx.note(`wrote ${o}`);
      return 0;
    },
    async runFile(ctx, input, options): Promise<FileResult> {
      const started = Date.now();
      try {
        return await runOne(ctx, spec, input, options.flags, undefined, options.outPath);
      } catch (error) {
        const message = error instanceof CliError || error instanceof PdfOpenError ? error.message : `Unexpected problem: ${(error as Error).message}`;
        return { input, sha256: '', status: 'error', outputs: [], ms: Date.now() - started, error: message };
      }
    },
  };
}
