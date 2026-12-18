/**
 * Batch pipeline core (WP6): runs a chain of steps on one PDF and writes the
 * outputs, a provenance record and the numbers the summary needs. One bad file
 * never throws out of `processFile`; it comes back as status "error".
 *
 * Steps (run in the order given):
 *   recover     rebuild a cut-off / unreadable PDF first (healthy files pass through untouched)
 *   searchable  invisible OCR text layer on scanned pages  -> <stem>.searchable.pdf
 *   text        one reading stream, plain text            -> <stem>.txt
 *   layout      typed block manifest                      -> <stem>.blocks.json
 *   bookmarks   nested outline + TOC                      -> <stem>.bookmarked.pdf, <stem>.toc.json
 *   split       one PDF + Markdown per section            -> split/<name>/...
 * searchable, text and layout share one reading pass (OCR runs once per page).
 */
import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { toReflowPages } from '../../src/engine/layout/run';
import type { PageKind } from '../../src/engine/layout/page';
import { PdfOpenError } from '../../src/engine/platform/types';
import { buildReflow, buildManifest, renderText } from '../../src/engine/reflow';
import { recoverPdf } from '../../src/engine/recover';
import { keepReport } from '../../src/engine/ocr/keepText';
import { makeSearchable } from '../../src/engine/searchable';
import type { EnhancedOcrOptions } from '../../src/engine/imaging/ocr';
import { toolVersion } from '../lib/runlog';
import { CliError, type CommandContext } from '../lib/types';
import { loadCommand } from '../lib/registry';
import { hashFile, needsRecovery, round, settingsHash, sha256Hex, stableJson, stemOf, writeFileMkdir } from './common';
import { readDocument, type PageRead, type ReadResult } from './read';

export const STEP_NAMES = ['recover', 'searchable', 'text', 'layout', 'bookmarks', 'split'] as const;
export type StepName = (typeof STEP_NAMES)[number];
export const DEFAULT_STEPS: StepName[] = ['recover', 'searchable', 'text', 'layout'];

export interface PipelineSettings {
  steps: StepName[];
  /** Page selection for reading (e.g. "1-2"); undefined = all pages. */
  pages?: string;
  pageList?: number[];
  dpi?: number;
  workers: number;
  budgetSeconds: number;
  kind: PageKind;
  imageEvidence: boolean;
  ocr: EnhancedOcrOptions;
  /** Read pages again even when they carry a usable text layer of their own (default: keep that layer). */
  readAgain?: boolean;
  cache?: string;
}

/** The part of the settings that changes outputs (workers and cache folder do not). */
export function settingsForProvenance(s: PipelineSettings): Record<string, unknown> {
  return {
    steps: s.steps, pages: s.pages ?? 'all', dpi: s.dpi ?? 'auto', budgetSeconds: s.budgetSeconds, kind: s.kind, imageEvidence: s.imageEvidence,
    readAgain: s.readAgain === true, deskew: s.ocr.deskew !== false, columns: s.ocr.columns !== false, correct: s.ocr.postCorrect !== false,
  };
}

export interface OutputRecord { file: string; sha256: string; bytes: number }

export interface PageTiming { page: number; source: string; ms: number; words: number }

export interface PipelineFileResult {
  input: string;
  file: string;
  stem: string;
  status: 'ok' | 'partial' | 'error' | 'skipped';
  sha256: string;
  bytes: number;
  pageCount: number;
  pagesRead: number;
  pagesOcr: number;
  pagesTextLayer: number;
  /** Pages read (OCR) that had a text layer of their own, which the new reading replaced. */
  pagesReplaced: number;
  pagesTimedOut: number;
  words: number;
  blocks: number;
  recovered: boolean;
  recoverNote?: string;
  outputs: OutputRecord[];
  timings: PageTiming[];
  /** Wall time of the whole file in ms (not written into outputs). */
  ms: number;
  readMs: number;
  error?: string;
  notes: string[];
}

function emptyResult(input: string): PipelineFileResult {
  return {
    input, file: path.basename(input), stem: stemOf(input), status: 'ok', sha256: '', bytes: 0, pageCount: 0, pagesRead: 0, pagesOcr: 0, pagesTextLayer: 0, pagesReplaced: 0,
    pagesTimedOut: 0, words: 0, blocks: 0, recovered: false, outputs: [], timings: [], ms: 0, readMs: 0, notes: [],
  };
}

function record(outDir: string, file: string): OutputRecord {
  return { file: path.relative(outDir, file).split(path.sep).join('/'), sha256: hashFile(file), bytes: fs.statSync(file).size };
}

function walk(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p)); else out.push(p);
  }
  return out;
}

interface ProvenanceFile {
  schema: string;
  source: { file: string; bytes: number; sha256: string };
  tool: { name: string; version: string };
  steps: string[];
  settings: Record<string, unknown>;
  settingsHash: string;
  status: string;
  recovered: boolean;
  recoverNote?: string;
  pages: { total: number; read: number; ocr: number; textLayer: number; replaced?: number; timedOut: number[] };
  words: number;
  blocks: number;
  outputs: OutputRecord[];
  notes: string[];
}

/** Resume check: same input hash, settings and tool version, every output still there and unchanged. */
function tryResume(fileOutDir: string, rootOut: string, input: string, sha256: string, settings: PipelineSettings): PipelineFileResult | undefined {
  const provPath = path.join(fileOutDir, 'provenance.json');
  if (!fs.existsSync(provPath)) return undefined;
  let prov: ProvenanceFile;
  try { prov = JSON.parse(fs.readFileSync(provPath, 'utf8')) as ProvenanceFile; } catch { return undefined; }
  if (prov.status !== 'ok' || prov.source.sha256 !== sha256 || prov.settingsHash !== settingsHash(settingsForProvenance(settings)) || prov.tool.version !== toolVersion()) return undefined;
  for (const o of prov.outputs) {
    const f = path.join(rootOut, o.file);
    if (!fs.existsSync(f) || hashFile(f) !== o.sha256) return undefined;
  }
  const r = emptyResult(input);
  Object.assign(r, {
    status: 'skipped' as const, sha256, bytes: prov.source.bytes, pageCount: prov.pages.total, pagesRead: prov.pages.read, pagesOcr: prov.pages.ocr,
    pagesTextLayer: prov.pages.textLayer, pagesReplaced: prov.pages.replaced ?? 0, pagesTimedOut: prov.pages.timedOut.length, words: prov.words, blocks: prov.blocks, recovered: prov.recovered,
    recoverNote: prov.recoverNote, outputs: prov.outputs, notes: ['already done with the same input and settings'],
  });
  return r;
}

async function runInner(ctx: CommandContext, input: string, rootOut: string, settings: PipelineSettings, r: PipelineFileResult, resume: boolean): Promise<void> {
  const fileOutDir = path.join(rootOut, r.stem);
  const written: string[] = [];
  const write = (name: string, data: string | Uint8Array) => { const f = path.join(fileOutDir, name); writeFileMkdir(f, data); written.push(f); return f; };

  const originalBytes = new Uint8Array(fs.readFileSync(input));
  if (originalBytes.length === 0) throw new CliError('The file is empty.');
  let bytes = originalBytes;
  r.sha256 = sha256Hex(originalBytes);
  r.bytes = originalBytes.length;

  const resumed = resume ? tryResume(fileOutDir, rootOut, input, r.sha256, settings) : undefined;
  if (resumed) { Object.assign(r, resumed); return; }
  fs.rmSync(fileOutDir, { recursive: true, force: true });

  // 1. recover (only when the file needs it)
  const damage = await needsRecovery(ctx.platform, bytes);
  if (damage.needed && !settings.steps.includes('recover')) throw new PdfOpenError('damaged', `The PDF is damaged: ${damage.reason}. Add the recover step to salvage its complete pages.`);
  if (damage.needed) {
    const rec = await recoverPdf(bytes);
    if (!rec.bytes) throw new CliError(`No complete page could be saved (${damage.reason}).`);
    bytes = rec.bytes;
    r.recovered = true;
    r.recoverNote = `${damage.reason}; ${rec.pagesRecovered} of ${rec.pagesFound} page(s) kept${rec.pagesRebuilt ? `, ${rec.pagesRebuilt} rebuilt from page images` : ''}`;
    r.notes.push(`recovered: ${r.recoverNote}`);
    if (rec.dropped.length) r.status = 'partial';
    write(`${r.stem}.recovered.pdf`, bytes);
  }

  const doc = await ctx.platform.loadPdf(bytes);
  r.pageCount = doc.numPages;
  let current = r.recovered ? path.join(fileOutDir, `${r.stem}.recovered.pdf`) : input;
  const needsRead = settings.steps.some(s => s === 'searchable' || s === 'text' || s === 'layout');
  let read: ReadResult | undefined;
  try {
    if (needsRead) {
      const t0 = Date.now();
      const pages = settings.pageList?.filter(p => p <= doc.numPages);
      if (settings.pageList && !pages?.length) throw new CliError(`The file has ${doc.numPages} page(s); --pages ${settings.pages} selects none of them.`);
      read = await readDocument(ctx.platform, bytes, doc, {
        pages, workers: settings.workers, budgetSeconds: settings.budgetSeconds, kind: settings.kind, imageEvidence: settings.imageEvidence,
        ocr: { ...settings.ocr, dpi: settings.dpi ?? settings.ocr.dpi }, readAgain: settings.readAgain, note: m => ctx.note(`  ${r.file} ${m}`),
      });
      r.readMs = Date.now() - t0;
      r.pagesRead = read.pages.length;
      r.pagesOcr = read.pages.filter(p => p.source === 'ocr').length;
      r.pagesTextLayer = read.pages.filter(p => p.source === 'textLayer').length;
      r.pagesTimedOut = read.timedOut.length;
      const keep = keepReport(read.pages, settings.steps.includes('searchable'));
      r.pagesReplaced = keep.replaced.length;
      if (keep.sentence) r.notes.push(`text layers: ${keep.sentence}`);
      if (keep.kept.length && !settings.readAgain) r.notes.push('kept text is used as it is (word-shaped, not checked for accuracy); run again with --read-again to read those pages with our reader');
      r.words = read.pages.reduce((s, p) => s + p.words, 0);
      r.blocks = read.pages.reduce((s, p) => s + p.laid.layout.blocks.length, 0);
      r.timings = read.pages.map((p: PageRead) => ({ page: p.pageNumber, source: p.source, ms: p.ms, words: p.words }));
      if (read.timedOut.length) { r.status = 'partial'; r.notes.push(`pages over the time budget: ${read.timedOut.join(',')}`); }
      const failed = read.pages.filter(p => p.source === 'error');
      if (failed.length) { r.status = 'partial'; r.notes.push(`pages that failed: ${failed.map(p => p.pageNumber).join(',')}`); }
    }
  } finally {
    await doc.loadingTask.destroy();
  }

  for (const step of settings.steps) {
    if (step === 'recover') continue;
    if (step === 'searchable' && read) {
      const todo = read.pages.filter(p => p.source === 'ocr' && p.ocr);
      const { bytes: out, stats } = await makeSearchable(bytes, todo.map(p => ({ pageNumber: p.pageNumber, words: p.ocr!.words, groups: p.ocr!.blocks.map(b => b.words), skewDeg: p.ocr!.skewDeg })), { stripExisting: true });
      const f = write(`${r.stem}.searchable.pdf`, out);
      current = f;
      const check = await PDFDocument.load(out, { updateMetadata: false });
      if (check.getPageCount() !== r.pageCount) throw new CliError(`The searchable PDF has ${check.getPageCount()} pages, expected ${r.pageCount}.`);
      r.notes.push(`searchable: ${stats.pagesWritten} page(s) got a text layer, ${stats.hiddenLayersRemoved} old hidden layer(s) removed`);
    } else if (step === 'text' && read) {
      const laid = read.pages.map(p => p.laid);
      const doc2 = buildReflow(toReflowPages(laid), { kind: read.kind });
      write(`${r.stem}.txt`, renderText(doc2, { pageMarkers: true }));
    } else if (step === 'layout' && read) {
      const laid = read.pages.map(p => p.laid);
      const manifest = buildManifest(r.file, r.pageCount, laid.map(p => ({ pageNumber: p.analysis.pageNumber, width: p.analysis.width, height: p.analysis.height, bodyHeight: p.layout.bodyHeight, blocks: p.layout.blocks })));
      write(`${r.stem}.blocks.json`, JSON.stringify({ ...manifest, sha256: r.sha256, kind: read.kind, textSource: read.pages.some(p => p.source === 'ocr') ? 'ocr' : 'textLayer' }, null, 2) + '\n');
    } else if (step === 'bookmarks' || step === 'split') {
      const cmd = await loadCommand(step);
      if (!cmd?.runFile) throw new CliError(`The ${step} step is not available.`);
      const flags: Record<string, string | boolean> = { workers: String(settings.workers) };
      if (settings.pages) flags.pages = settings.pages;
      if (settings.dpi) flags.dpi = String(settings.dpi);
      if (settings.cache) flags.cache = settings.cache;
      if (step === 'split') flags.format = 'both';
      const outPath = step === 'bookmarks' ? path.join(fileOutDir, `${r.stem}.bookmarked.pdf`) : path.join(fileOutDir, 'split', `${r.stem}.out`);
      const before = new Set(walk(fileOutDir));
      const res = await cmd.runFile(ctx, current, { outPath, flags });
      for (const f of walk(fileOutDir)) if (!before.has(f)) written.push(f);
      if (res.status === 'error') throw new CliError(`${step}: ${res.error}`);
      if (res.stats) r.notes.push(`${step}: ${Object.entries(res.stats).map(([k, v]) => `${k}=${v}`).join(' ')}`);
    }
  }

  r.outputs = [...new Set(written)].sort().map(f => record(rootOut, f));
  const prov: ProvenanceFile = {
    schema: 'pdfmanager.provenance/1',
    source: { file: r.file, bytes: r.bytes, sha256: r.sha256 },
    tool: { name: 'pdfmanager', version: toolVersion() },
    steps: settings.steps,
    settings: settingsForProvenance(settings),
    settingsHash: settingsHash(settingsForProvenance(settings)),
    status: r.status,
    recovered: r.recovered,
    recoverNote: r.recoverNote,
    pages: { total: r.pageCount, read: r.pagesRead, ocr: r.pagesOcr, textLayer: r.pagesTextLayer, replaced: r.pagesReplaced, timedOut: read?.timedOut ?? [] },
    words: r.words,
    blocks: r.blocks,
    outputs: r.outputs,
    notes: r.notes,
  };
  writeFileMkdir(path.join(fileOutDir, 'provenance.json'), stableJson(prov));
  r.outputs.push(record(rootOut, path.join(fileOutDir, 'provenance.json')));
}

/** Runs the pipeline on one file. Never throws: any failure comes back as status "error" with a plain message. */
export async function processFile(ctx: CommandContext, input: string, rootOut: string, settings: PipelineSettings, resume = false): Promise<PipelineFileResult> {
  const r = emptyResult(input);
  const started = Date.now();
  try {
    await runInner(ctx, input, rootOut, settings, r, resume);
  } catch (e) {
    r.status = 'error';
    r.error = e instanceof CliError || e instanceof PdfOpenError ? e.message : `Unexpected problem: ${(e as Error).message}`;
    // Keep what was written before the failure so the run can be inspected; resume will not trust it (no provenance).
  }
  r.ms = Date.now() - started;
  return r;
}

export const SUMMARY_HEADER = ['file', 'status', 'sha256', 'bytes', 'pages', 'pages_read', 'pages_ocr', 'pages_text_layer', 'pages_timed_out', 'words', 'blocks', 'recovered', 'outputs', 'note', 'pages_replaced'] as const;

export function summaryRow(r: PipelineFileResult): (string | number | boolean)[] {
  return [r.file, r.status === 'skipped' ? 'ok' : r.status, r.sha256, r.bytes, r.pageCount, r.pagesRead, r.pagesOcr, r.pagesTextLayer, r.pagesTimedOut, r.words, r.blocks, r.recovered, r.outputs.length, r.error ?? r.notes.join('; '), r.pagesReplaced];
}

export function secondsPerPage(results: readonly PipelineFileResult[]): { pages: number; seconds: number; secondsPerPage: number } {
  let pages = 0;
  let ms = 0;
  for (const r of results) {
    if (r.status === 'skipped') continue;
    pages += r.pagesRead;
    ms += r.ms;
  }
  return { pages, seconds: round(ms / 1000, 1), secondsPerPage: pages ? round(ms / 1000 / pages, 2) : 0 };
}
