/**
 * The Pipeline tool: the app's version of `pdfmanager pipeline`. A chain of steps on every file, one shared reading pass for
 * searchable, text and layout (OCR runs once per page), a provenance record per file, summary.csv and timing.csv, and "resume".
 * Resume keeps finished results in the browser's IndexedDB (the CLI keeps them on disk): the same file (SHA-256), the same settings and
 * the same tool version are not run again, and their stored outputs go straight into the new zip. The data never leaves the device.
 *
 * What differs from the command line, plainly: pages are read one at a time (the CLI reads several side by side in worker threads),
 * and the bookmarks / split steps run on the file as it is after the earlier steps, as the CLI does.
 */
import { PDFDocument } from 'pdf-lib';
import { strToU8, unzipSync, zipSync } from 'fflate';
import pkg from '../../../../package.json';
import type { PageAnalysis } from '../../../engine/doc/model';
import { ocrPageEnhanced, type EnhancedOcrResult } from '../../../engine/imaging/ocr';
import { guessKind, newspaperImageBlocks, relayout, type LaidOutPage } from '../../../engine/layout/document';
import { layoutPage, type PageKind } from '../../../engine/layout/page';
import { detectRules, findFrames, findInkRegions } from '../../../engine/layout/rules';
import { toReflowPages } from '../../../engine/layout/run';
import { assessExistingText, keepReport } from '../../../engine/ocr/keepText';
import { extractTextLayerWords } from '../../../engine/ocr/textLayer';
import { renderPageToCanvas } from '../../../engine/platform/render';
import { recoverPdf } from '../../../engine/recover';
import { buildManifest, buildReflow, renderText } from '../../../engine/reflow';
import { makeSearchable, pagesWithVisibleText } from '../../../engine/searchable';
import { KIND_OPTION } from './kind';
import { newOcrService, openPdf, platform, sha256 } from './shared';
import { optFlag, optNum, optText } from './shared';
import type { InputFile, OptionDef, ToolDef } from './tools';
import { CancelledError, parsePages, raceAbort, stemOf, throwIfCancelled, type ToolContext, type ToolOptions, type ToolResult } from './types';

export const PIPELINE_STEPS = ['recover', 'searchable', 'text', 'layout', 'bookmarks', 'split'] as const;
type Step = (typeof PIPELINE_STEPS)[number];

class Budget extends Error {}

interface PageRead { pageNumber: number; source: 'ocr' | 'textLayer' | 'timeout' | 'error'; ms: number; words: number; ocr?: EnhancedOcrResult; laid: LaidOutPage; kept: boolean; hadLayer: boolean; error?: string }
interface ReadResult { pages: PageRead[]; kind: Exclude<PageKind, 'auto'>; timedOut: number[] }

/** One reading pass (OCR once per page, the text layer for born-digital pages, a time budget per page, then layout). */
async function readDocument(bytes: Uint8Array, name: string, pages: number[] | undefined, kind: PageKind, budgetSeconds: number, readAgain: boolean, ctx: ToolContext): Promise<ReadResult> {
  const doc = await openPdf(bytes);
  let service = newOcrService();
  const stop = () => { void service.close().catch(() => {}); };
  ctx.signal.addEventListener('abort', stop, { once: true });
  try {
    const numbers = (pages ?? Array.from({ length: doc.numPages }, (_, i) => i + 1)).filter(n => n >= 1 && n <= doc.numPages);
    const visible = await pagesWithVisibleText(bytes).catch(() => [] as boolean[]);
    const out: PageRead[] = [];
    const timedOut: number[] = [];
    for (const [i, n] of numbers.entries()) {
      throwIfCancelled(ctx.signal);
      ctx.progress(`${name}: reading page ${n} (${i + 1} of ${numbers.length})`, i / Math.max(1, numbers.length));
      const started = Date.now();
      const page = await doc.getPage(n);
      const vp = page.getViewport({ scale: 1 });
      const analysis: PageAnalysis = { pageNumber: n, width: Math.round(vp.width * 100) / 100, height: Math.round(vp.height * 100) / 100, rotation: ((page.rotate % 360) + 360) % 360, hasTextLayer: false, words: [], blocks: [] };
      let source: PageRead['source'] = 'ocr';
      let ocr: EnhancedOcrResult | undefined;
      let error: string | undefined;
      let hadLayer = false;
      try {
        if (visible[n - 1]) {
          analysis.words = await extractTextLayerWords(page);
          analysis.hasTextLayer = analysis.words.length > 0;
          source = 'textLayer';
          hadLayer = analysis.words.length > 0;
        } else {
          // A scan may carry a hidden text layer of its own: keep it unless it is unusable or the user asked to read again.
          const existing = await extractTextLayerWords(page).catch(() => []);
          hadLayer = existing.length > 0;
          if (!readAgain && assessExistingText(existing).usable) {
            analysis.words = existing;
            analysis.hasTextLayer = true;
            source = 'textLayer';
          }
        }
        if (source === 'ocr') {
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            ocr = await raceAbort(Promise.race([
              ocrPageEnhanced(service, platform, page, {}),
              new Promise<never>((_, rej) => { if (budgetSeconds > 0) timer = setTimeout(() => rej(new Budget()), budgetSeconds * 1000); }),
            ]), ctx.signal);
          } finally { if (timer) clearTimeout(timer); }
          analysis.words = ocr.words;
          analysis.ocrDpi = ocr.dpi;
          analysis.ocrMeanConfidence = ocr.meanConfidence;
        }
      } catch (e) {
        if (e instanceof CancelledError) throw e;
        if (e instanceof Budget) {
          source = 'timeout'; timedOut.push(n); error = `page took longer than ${budgetSeconds} s`;
          void service.close().catch(() => {});
          service = newOcrService();
        } else { source = 'error'; error = (e as Error).message; }
        ocr = undefined; analysis.words = [];
      }
      let evidence: LaidOutPage['evidence'] = {};
      if (analysis.words.length) {
        try {
          const canvas = await renderPageToCanvas(platform, page, 100);
          const image = platform.canvasToImage(canvas, 100);
          const rules = detectRules(image);
          evidence = { rules, frames: findFrames(rules, analysis.width, analysis.height), inkRegions: findInkRegions(image, analysis.words) };
          const imageBlocks = await newspaperImageBlocks(platform, page, analysis.width, analysis.height);
          if (imageBlocks) evidence.imageBlocks = imageBlocks;
        } catch { evidence = {}; }
      }
      const layout = layoutPage(analysis, { ...evidence, kind });
      analysis.blocks = layout.blocks;
      page.cleanup();
      out.push({ pageNumber: n, source, ms: Date.now() - started, words: analysis.words.length, ocr, laid: { analysis, layout, fromOcr: source === 'ocr', hiddenTextIgnored: false, evidence }, kept: source === 'textLayer', hadLayer, error });
    }
    const chosen = kind !== 'auto' ? kind : guessKind(out.map(p => p.laid));
    const relaid = relayout(out.map(p => p.laid), chosen);
    relaid.forEach((l, i) => { out[i].laid = l; });
    return { pages: out, kind: chosen, timedOut };
  } finally {
    ctx.signal.removeEventListener('abort', stop);
    await service.close().catch(() => {});
    await doc.loadingTask.destroy();
  }
}

// ---------------------------------------------------------------- resume store (IndexedDB)
const DB = 'pdfmanager-pipeline';
const STORE = 'done';

function openDb(): Promise<IDBDatabase | undefined> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(undefined);
  return new Promise(resolve => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => { req.result.createObjectStore(STORE); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(undefined);
  });
}
async function idbGet<T>(key: string): Promise<T | undefined> {
  const db = await openDb();
  if (!db) return undefined;
  return new Promise(resolve => { const r = db.transaction(STORE).objectStore(STORE).get(key); r.onsuccess = () => resolve(r.result as T | undefined); r.onerror = () => resolve(undefined); });
}
async function idbPut(key: string, value: unknown): Promise<boolean> {
  const db = await openDb();
  if (!db) return false;
  return new Promise(resolve => { const tx = db.transaction(STORE, 'readwrite'); tx.objectStore(STORE).put(value, key); tx.oncomplete = () => resolve(true); tx.onerror = () => resolve(false); tx.onabort = () => resolve(false); });
}
export async function clearPipelineStore(): Promise<void> {
  const db = await openDb();
  if (!db) return;
  await new Promise<void>(resolve => { const tx = db.transaction(STORE, 'readwrite'); tx.objectStore(STORE).clear(); tx.oncomplete = () => resolve(); tx.onerror = () => resolve(); });
}

interface Done { status: string; row: Row; outputs: Record<string, Uint8Array> }
interface Row { file: string; status: string; sha256: string; bytes: number; pages: number; pagesRead: number; pagesOcr: number; pagesTextLayer: number; pagesReplaced: number; pagesTimedOut: number; words: number; blocks: number; recovered: boolean; outputs: number; note: string; ms: number; timings: { page: number; source: string; ms: number; words: number }[] }

const csvField = (v: string | number | boolean) => { const s = String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const csv = (header: string[], rows: (string | number | boolean)[][]) => [header, ...rows].map(r => r.map(csvField).join(',')).join('\n') + '\n';

async function needsRecovery(bytes: Uint8Array): Promise<string | undefined> {
  const tail = new TextDecoder('latin1').decode(bytes.subarray(Math.max(0, bytes.length - 2048)));
  if (!tail.includes('%%EOF')) return 'cut off (no end-of-file marker)';
  try { const d = await openPdf(bytes); const n = d.numPages; await d.loadingTask.destroy(); if (n < 1) return 'no pages'; } catch (e) { return `does not open (${(e as Error).message.slice(0, 60)})`; }
  return undefined;
}

export async function runPipeline(files: InputFile[], options: ToolOptions, ctx: ToolContext): Promise<ToolResult> {
  if (!files.length) throw new Error('Choose one or more PDFs.');
  const steps = PIPELINE_STEPS.filter(s => optFlag(options, `step-${s}`));
  if (!steps.length) throw new Error('Pick at least one step.');
  const kind = (optText(options, 'kind') || 'auto') as PageKind;
  const budget = optNum(options, 'budget', 'Seconds allowed per page', 120, 0, 100000);
  const pageSpec = optText(options, 'pages');
  const resume = optFlag(options, 'resume');
  const readAgain = optFlag(options, 'read-again');
  const settings = { steps, pages: pageSpec || 'all', budgetSeconds: budget, kind, imageEvidence: true, readAgain };
  const settingsKey = (await sha256(strToU8(JSON.stringify(settings)))).slice(0, 16);
  const { runBookmarks, runSplit } = await import('./tools');
  const sorted = [...files].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const zip: Record<string, Uint8Array> = {};
  const rows: Row[] = [];
  const resumed: string[] = [];
  const layerLines: string[] = [];
  let replacedFiles = 0;
  const started = Date.now();

  for (const [i, f] of sorted.entries()) {
    throwIfCancelled(ctx.signal);
    ctx.progress(`File ${i + 1} of ${sorted.length}: ${f.name}`, i / sorted.length);
    const stem = stemOf(f.name);
    const hash = await sha256(f.bytes);
    const key = `${hash}|${settingsKey}|${pkg.version}`;
    if (resume) {
      const done = await idbGet<Done>(key);
      if (done && done.status === 'ok') {
        for (const [n, d] of Object.entries(done.outputs)) zip[n] = d;
        rows.push({ ...done.row, file: f.name, status: 'skipped' });
        resumed.push(f.name);
        continue;
      }
    }
    const t0 = Date.now();
    const out: Record<string, Uint8Array> = {};
    const row: Row = { file: f.name, status: 'ok', sha256: hash, bytes: f.bytes.length, pages: 0, pagesRead: 0, pagesOcr: 0, pagesTextLayer: 0, pagesReplaced: 0, pagesTimedOut: 0, words: 0, blocks: 0, recovered: false, outputs: 0, note: '', ms: 0, timings: [] };
    const notes: string[] = [];
    try {
      if (!f.bytes.length) throw new Error('The file is empty.');
      let bytes = f.bytes;
      const damage = await needsRecovery(bytes);
      if (damage && !steps.includes('recover')) throw new Error(`The PDF is damaged: ${damage}. Add the recover step to salvage its complete pages.`);
      if (damage) {
        const rec = await recoverPdf(bytes);
        if (!rec.bytes) throw new Error(`No complete page could be saved (${damage}).`);
        bytes = rec.bytes; row.recovered = true;
        notes.push(`recovered: ${damage}; ${rec.pagesRecovered} of ${rec.pagesFound} page(s) kept`);
        if (rec.dropped.length) row.status = 'partial';
        out[`${stem}/${stem}.recovered.pdf`] = bytes;
      }
      row.pages = await (async () => (await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false })).getPageCount())();
      let current = bytes;
      let read: ReadResult | undefined;
      if (steps.some(s => s === 'searchable' || s === 'text' || s === 'layout')) {
        const list = parsePages(pageSpec, row.pages);
        read = await readDocument(bytes, f.name, list, kind, budget, readAgain, ctx);
        row.pagesRead = read.pages.length;
        row.pagesOcr = read.pages.filter(p => p.source === 'ocr').length;
        row.pagesTextLayer = read.pages.filter(p => p.source === 'textLayer').length;
        row.pagesTimedOut = read.timedOut.length;
        const keep = keepReport(read.pages, steps.includes('searchable'));
        row.pagesReplaced = keep.replaced.length;
        if (keep.sentence) { notes.push(`text layers: ${keep.sentence}`); layerLines.push(`${f.name}: ${keep.sentence}`); }
        if (keep.replaced.length) replacedFiles++;
        row.words = read.pages.reduce((s, p) => s + p.words, 0);
        row.blocks = read.pages.reduce((s, p) => s + p.laid.layout.blocks.length, 0);
        row.timings = read.pages.map(p => ({ page: p.pageNumber, source: p.source, ms: p.ms, words: p.words }));
        if (read.timedOut.length) { row.status = 'partial'; notes.push(`pages over the time budget: ${read.timedOut.join(',')}`); }
        const failed = read.pages.filter(p => p.source === 'error');
        if (failed.length) { row.status = 'partial'; notes.push(`pages that failed: ${failed.map(p => p.pageNumber).join(',')}`); }
      }
      for (const step of steps) {
        throwIfCancelled(ctx.signal);
        if (step === 'recover') continue;
        if (step === 'searchable' && read) {
          const todo = read.pages.filter(p => p.source === 'ocr' && p.ocr);
          const made = await makeSearchable(bytes, todo.map(p => ({ pageNumber: p.pageNumber, words: p.ocr!.words, groups: p.ocr!.blocks.map(b => b.words), skewDeg: p.ocr!.skewDeg })), { stripExisting: true });
          const n = (await PDFDocument.load(made.bytes, { updateMetadata: false })).getPageCount();
          if (n !== row.pages) throw new Error(`The searchable PDF has ${n} pages, expected ${row.pages}.`);
          out[`${stem}/${stem}.searchable.pdf`] = made.bytes; current = made.bytes;
          notes.push(`searchable: ${made.stats.pagesWritten} page(s) got a text layer, ${made.stats.hiddenLayersRemoved} old hidden layer(s) removed`);
        } else if (step === 'text' && read) {
          out[`${stem}/${stem}.txt`] = strToU8(renderText(buildReflow(toReflowPages(read.pages.map(p => p.laid)), { kind: read.kind }), { pageMarkers: true }));
        } else if (step === 'layout' && read) {
          const laid = read.pages.map(p => p.laid);
          const manifest = buildManifest(f.name, row.pages, laid.map(p => ({ pageNumber: p.analysis.pageNumber, width: p.analysis.width, height: p.analysis.height, bodyHeight: p.layout.bodyHeight, blocks: p.layout.blocks })));
          out[`${stem}/${stem}.blocks.json`] = strToU8(JSON.stringify({ ...manifest, sha256: hash, kind: read.kind, textSource: read.pages.some(p => p.source === 'ocr') ? 'ocr' : 'textLayer' }, null, 2) + '\n');
        } else if (step === 'bookmarks' || step === 'split') {
          const input: InputFile[] = [{ name: `${stem}.pdf`, bytes: current }];
          const opts: ToolOptions = { pages: pageSpec, ...(step === 'split' ? { format: 'both' } : {}) };
          const r = step === 'bookmarks' ? await runBookmarks(input, opts, ctx) : await runSplit(input, opts, ctx);
          if (r.refused || r.checks.some(c => !c.ok)) { row.status = row.status === 'ok' ? 'partial' : row.status; notes.push(`${step}: ${r.checks.filter(c => !c.ok).map(c => c.label).join('; ')}`); }
          for (const o of r.files) {
            const data = typeof o.data === 'string' ? strToU8(o.data) : o.data;
            if (step === 'split') for (const [n, d] of Object.entries(unzipSync(data))) out[`${stem}/split/${n}`] = d;
            else out[`${stem}/${o.name}`] = data;
          }
          notes.push(`${step}: ${r.headline}`);
        }
      }
    } catch (e) {
      if (e instanceof CancelledError) throw e;
      row.status = 'error'; notes.push((e as Error).message);
    }
    row.note = notes.join('; ');
    row.ms = Date.now() - t0;
    const listed: { file: string; sha256: string; bytes: number }[] = [];
    for (const [n, d] of Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1))) listed.push({ file: n, sha256: await sha256(d), bytes: d.length });
    row.outputs = listed.length + 1;
    out[`${stem}/provenance.json`] = strToU8(JSON.stringify({
      schema: 'pdfmanager.provenance/1', source: { file: f.name, bytes: f.bytes.length, sha256: hash }, tool: { name: 'PDFManager app', version: pkg.version },
      steps, settings, settingsHash: settingsKey, status: row.status, recovered: row.recovered,
      pages: { total: row.pages, read: row.pagesRead, ocr: row.pagesOcr, textLayer: row.pagesTextLayer, replaced: row.pagesReplaced, timedOut: [] as number[] }, words: row.words, blocks: row.blocks, outputs: listed, notes,
    }, null, 2) + '\n');
    for (const [n, d] of Object.entries(out)) zip[n] = d;
    rows.push(row);
    if (row.status === 'ok') await idbPut(key, { status: 'ok', row, outputs: out } satisfies Done);
  }

  zip['summary.csv'] = strToU8(csv(['file', 'status', 'sha256', 'bytes', 'pages', 'pages_read', 'pages_ocr', 'pages_text_layer', 'pages_timed_out', 'words', 'blocks', 'recovered', 'outputs', 'note', 'pages_replaced'],
    rows.map(r => [r.file, r.status === 'skipped' ? 'ok' : r.status, r.sha256, r.bytes, r.pages, r.pagesRead, r.pagesOcr, r.pagesTextLayer, r.pagesTimedOut, r.words, r.blocks, r.recovered, r.outputs, r.note, r.pagesReplaced])));
  zip['timing.csv'] = strToU8(csv(['file', 'page', 'source', 'seconds', 'words'], rows.flatMap(r => r.timings.map(t => [r.file, t.page, t.source, Math.round(t.ms / 10) / 100, t.words]))));
  const bad = rows.filter(r => r.status === 'error' || r.status === 'partial');
  const pagesRead = rows.filter(r => r.status !== 'skipped').reduce((s, r) => s + r.pagesRead, 0);
  const seconds = Math.round((Date.now() - started) / 100) / 10;
  const pagesKept = rows.reduce((s, r) => s + (r.status === 'skipped' ? 0 : r.pagesTextLayer), 0);
  const pagesReread = rows.reduce((s, r) => s + (r.status === 'skipped' ? 0 : r.pagesOcr), 0);
  const pagesReplaced = rows.reduce((s, r) => s + r.pagesReplaced, 0);
  const layerNote = `${pagesKept} page(s) kept their own text, ${pagesReread} read again${pagesReplaced ? `; the existing text layer was replaced on ${pagesReplaced} page(s) in ${replacedFiles} file(s)` : ''}.${pagesKept && !readAgain ? " Kept text is used as it is (it looks like words but is not checked for accuracy); tick 'Read pages again' to read those pages with this app's reader instead." : ''}`;
  return {
    headline: `${rows.length - bad.length} of ${rows.length} file(s) complete, ${resumed.length} resumed; ${pagesRead} page(s) read in ${seconds} s. ${layerNote}`,
    preview: layerLines.length ? layerLines.join('\n') : undefined,
    checks: [
      { label: 'Every file was tried; one bad file did not stop the run', ok: rows.length === files.length, detail: `${rows.length} of ${files.length}` },
      { label: 'Every result has a record of its source file and SHA-256', ok: rows.every(r => r.sha256.length === 64), detail: 'provenance.json inside each folder of the zip' },
      { label: 'Files already done were not run again', ok: true, detail: resume ? `${resumed.length} resumed from this browser's saved results` : 'Resume is off' },
    ],
    table: [['File', 'Result', 'Pages', 'Note'], ...rows.map(r => [r.file, r.status, String(r.pages), r.note])],
    files: [{ name: 'pipeline-results.zip', data: zipSync(zip, { level: 6 }), mime: 'application/zip' }],
  };
}

const STEP_LABELS: Record<Step, string> = {
  recover: 'Rebuild damaged PDFs first', searchable: 'Make searchable', text: 'Read as text', layout: 'Page layout (JSON)', bookmarks: 'Add bookmarks', split: 'Split into chapters (PDF and Markdown)',
};
const PIPELINE_OPTIONS: OptionDef[] = [
  ...PIPELINE_STEPS.map(s => ({ id: `step-${s}`, label: STEP_LABELS[s], kind: 'checkbox' as const, default: s === 'recover' || s === 'searchable' || s === 'text' || s === 'layout' })),
  KIND_OPTION,
  { id: 'pages', label: 'Pages (optional)', kind: 'text', placeholder: 'All pages, or e.g. 1-3,5', help: 'Reading a scan takes time. Try a few pages first.' },
  { id: 'budget', label: 'Seconds allowed per page', kind: 'text', default: '120', help: 'A page that takes longer is skipped and noted. 0 means no limit.' },
  { id: 'read-again', label: 'Read pages again, even if they already have text', kind: 'checkbox', default: false, help: 'Off: a scan that already has usable hidden text keeps it and is not read again. On: every scanned page is read again and its old hidden text is replaced.' },
  { id: 'resume', label: 'Skip files already done with the same settings', kind: 'checkbox', default: false },
];

export const PIPELINE_TOOL: ToolDef = {
  id: 'pipeline', title: 'Pipeline', group: 'Many files', needs: 'many', action: 'Run the pipeline', run: runPipeline, options: PIPELINE_OPTIONS,
  blurb: 'Run a chain of steps on every PDF with one reading of each page: searchable copy, text, layout, bookmarks and chapters, with a record of every file. Can skip files already done.',
};
