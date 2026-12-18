/**
 * Shared helpers for the WP4 structure commands (bookmarks, split, docx,
 * index-viewer). Not a command itself: the registry skips files without a
 * default CliCommand export.
 */
import { withHeadingEnv } from '../lib/headingEnv';
import fs from 'node:fs';
import path from 'node:path';
import { createOcrService } from '../../src/engine/ocr/service';
import { readStructure, type PdfOps } from '../../src/engine/outline/pageSource';
import type { StructureDoc } from '../../src/engine/outline/types';
import { intFlag, parsePageRange, stringFlag } from '../lib/args';
import { readInput } from '../lib/files';
import { sha256Hex } from '../lib/runlog';
import { CliError, type CommandContext, type FileRunOptions } from '../lib/types';

export const COMMON_FLAGS_HELP = `  --pages   only read these pages, e.g. 1-20 (default: all)
  --dpi     OCR render resolution for scanned pages, 100-400 (default: automatic, 150-300 by page size)
  --workers OCR workers, 1-4 (default 2)
  --ocr     auto: scans are read by OCR, born-digital pages use their text layer (default) | all: OCR every page
  --cache   folder for a re-usable read of the PDF (OCR is the slow part); same input and options reuse it`;

export interface LoadedPdf {
  bytes: Uint8Array;
  sha256: string;
  baseName: string;
  structure: StructureDoc;
  /** Which pages were read (all pages unless --pages). */
  fromCache: boolean;
}

const CACHE_VERSION = 'wp4-structure-v2';

let opsPromise: Promise<PdfOps> | undefined;
export function pdfOps(): Promise<PdfOps> {
  opsPromise ??= import('pdfjs-dist/legacy/build/pdf.mjs').then(m => m.OPS as unknown as PdfOps);
  return opsPromise;
}

/** `fullOcr`: read scans with the full pipeline (headline pass, sparse sweep). About 3x slower per page; bookmarks use it, because headings are what it finds. */
export async function loadStructure(ctx: CommandContext, input: string, flags: FileRunOptions['flags'], opts: { fullOcr?: boolean } = {}): Promise<LoadedPdf> {
  const bytes = readInput(input);
  const sha256 = sha256Hex(bytes);
  const dpiFlag = flags.dpi === undefined ? undefined : intFlag(flags, 'dpi', 200, 100, 400);
  const workers = intFlag(flags, 'workers', 2, 1, 4);
  const pagesFlag = stringFlag({ flags }, 'pages');
  const ocr = stringFlag({ flags }, 'ocr') ?? 'auto';
  if (ocr !== 'auto' && ocr !== 'all') throw new CliError('--ocr must be auto or all.', 2);
  const cacheDir = stringFlag({ flags }, 'cache');
  const key = `${sha256.slice(0, 16)}-${CACHE_VERSION}-d${dpiFlag ?? 'auto'}-${ocr}${opts.fullOcr ? '-full' : ''}-${(pagesFlag ?? 'all').replace(/[^0-9a-z-]/gi, '_')}.json`;
  const cacheFile = cacheDir ? path.join(cacheDir, key) : undefined;
  const baseName = path.basename(input).replace(/\.pdf$/i, '');
  if (cacheFile && fs.existsSync(cacheFile)) {
    ctx.note(`using cached read ${cacheFile}`);
    return { bytes, sha256, baseName, structure: JSON.parse(fs.readFileSync(cacheFile, 'utf8')) as StructureDoc, fromCache: true };
  }
  const doc = await ctx.platform.loadPdf(bytes);
  const service = createOcrService(ctx.platform, { maxWorkers: workers, cores: 16 });
  try {
    let pages: number[] | undefined;
    if (pagesFlag) {
      pages = parsePageRange(pagesFlag).filter(p => p <= doc.numPages);
      if (!pages.length) throw new CliError(`"${input}" has ${doc.numPages} page(s); --pages ${pagesFlag} selects none of them.`, 2);
    }
    const structure = await readStructure(doc, {
      pages, ocrService: service, platform: opts.fullOcr ? ctx.platform : undefined, dpi: dpiFlag, ops: await pdfOps(), forceOcr: ocr === 'all',
      onPage: p => ctx.note(`read page ${p.pageNumber}/${doc.numPages} (${p.kind}, ${p.words.length} words)`),
    });
    if (cacheFile) {
      fs.mkdirSync(cacheDir!, { recursive: true });
      fs.writeFileSync(cacheFile, JSON.stringify(structure));
    }
    return { bytes, sha256, baseName, structure, fromCache: false };
  } finally {
    await service.close();
    await doc.loadingTask.destroy();
  }
}

/** Writes text or bytes, making the folder first. Returns the path. */
export function writeOut(file: string, data: string | Uint8Array): string {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(file, data);
  return file;
}

export function requireOne(ctx: CommandContext, usage: string): string {
  const [input, ...extra] = ctx.args.positionals;
  if (!input || extra.length) throw new CliError(`Give exactly one PDF.\n\n${usage}`, 2);
  return input;
}

/**
 * Resolves --out for a single-file command. `--out dir` (or no extension) puts
 * `<name><ext>` inside dir; `--out file<ext>` is used as is. Without --out the
 * result goes next to nothing: callers print to stdout or raise.
 */
export function resolveOut(out: string | undefined, baseName: string, ext: string): string | undefined {
  if (!out) return undefined;
  if (ext && out.toLowerCase().endsWith(ext)) return out;
  return path.join(out, baseName + ext);
}

/** Wraps a per-file function as a FileResult (shared by every WP4 command under batch). */
export async function asFileResult(input: string, work: () => Promise<{ sha256: string; outputs: string[]; stats?: Record<string, number | string> }>): Promise<import('../lib/types').FileResult> {
  const started = Date.now();
  const res: import('../lib/types').FileResult = { input, sha256: '', status: 'ok', outputs: [], ms: 0 };
  try {
    const r = await work();
    res.sha256 = r.sha256; res.outputs = r.outputs; if (r.stats) res.stats = r.stats;
  } catch (error) {
    res.status = 'error';
    res.error = error instanceof CliError ? error.message : `Unexpected problem: ${(error as Error).message}`;
  }
  res.ms = Date.now() - started;
  return res;
}

/** Heading detection, flow building and picture cropping for a loaded PDF (shared by docx and split). */
export async function buildFlowFor(ctx: CommandContext, loaded: LoadedPdf, options: { resolve?: boolean; repairScanUnits?: boolean; bracketScriptSpace?: boolean } = {}) {
  const { collectHeadings } = await import('../../src/engine/outline/toc');
  const { buildFlow } = await import('../../src/engine/docx/flowBuilder');
  const { detectScanFigures, resolveImages } = await import('../../src/engine/docx/images');
  const pages = loaded.structure.pages;
  const headings = collectHeadings(loaded.structure.pages, withHeadingEnv(undefined) ? { headings: withHeadingEnv(undefined) } : {}).headings;
  const doc = await ctx.platform.loadPdf(loaded.bytes);
  try {
    const scanFigures = await detectScanFigures(ctx.platform, doc, pages);
    const flow = buildFlow(pages, { headings, scanFigures, repairScanUnits: options.repairScanUnits, bracketScriptSpace: options.bracketScriptSpace });
    if (options.resolve !== false) await resolveImages(flow, ctx.platform, doc);
    return { flow, headings };
  } finally {
    await doc.loadingTask.destroy();
  }
}
