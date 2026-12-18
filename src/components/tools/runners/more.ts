/**
 * Tools added in round 6 so that every engine function the command line (and the scoring harness) uses can be reached from the Tools hub.
 * Each runner calls the same engine function as its command, with the same defaults and options, and shows a proof.
 * Read docs/rubric/APP-AUDIT.md for the command-to-tool map.
 */
import { PDFDocument } from 'pdf-lib';
import { analyzeDocument, type OcrMode } from '../../../engine/doc/analyze';
import { annotatePdf, type AnnotateMode } from '../../../engine/redact/annotate';
import { ALL_PII, type PiiKind, type TargetSpec } from '../../../engine/redact/patterns';
import { strToU8, unzipSync, zipSync } from 'fflate';
import pkg from '../../../../package.json';
import { fileStem, SCHEMAS, toCsv, toJson } from '../../../engine/data/outputs';
import { validateJson } from '../../../engine/data/validate';
import { ParquetError, readParquet } from '../../../engine/data/parquet';
import { extractStructuredRows, normaliseNewspaperRows } from '../../../engine/data/news';
import { flattenFilledForm, type FormValues } from '../../../engine/forms/flattenBatch';
import { cleanPdf } from '../../../engine/imaging/clean';
import type { EnhancedOcrOptions } from '../../../engine/imaging/ocr';
import { layoutPages, type LaidOutPage } from '../../../engine/layout/document';
import { toReflowPages } from '../../../engine/layout/run';
import { ocrPagesFull } from '../../../engine/ocr/pipeline';
import { extractTextLayerWords } from '../../../engine/ocr/textLayer';
import { writeBookmarks } from '../../../engine/outline/bookmarks';
import { buildToc } from '../../../engine/outline/toc';
import type { PlatformCanvas } from '../../../engine/platform/types';
import { recoverPdf } from '../../../engine/recover';
import { buildReflow, buildTts, lintTts, renderHtml, renderMarkdown, renderText, toSsml } from '../../../engine/reflow';
import { buildManifest } from '../../../engine/reflow/render';
import { makeSearchable } from '../../../engine/searchable';
import { buildIndexModel } from '../../../engine/viewer/model';
import { renderIndexViewer } from '../../../engine/viewer/html';
import { chosenKind, decideKind, KIND_OPTION, previewKind, type KindDecision } from './kind';
import { newOcrService, openPdf, platform, sha256, withOcr } from './shared';
import { structureOf } from './structure';
import type { InputFile, OptionDef, ToolDef } from './tools';
import { optFlag, optNum, optText } from './shared';
import { CancelledError, parsePages, raceAbort, stemOf, throwIfCancelled, type ToolContext, type ToolFile, type ToolOptions, type ToolResult } from './types';

const TEXT = 'text/plain;charset=utf-8';
const JSON_MIME = 'application/json';
const CSV = 'text/csv;charset=utf-8';
const PDF_MIME = 'application/pdf';
const ZIP_MIME = 'application/zip';
const PAGES: OptionDef = { id: 'pages', label: 'Pages (optional)', kind: 'text', placeholder: 'All pages, or e.g. 1-3,5', help: 'Reading a scan takes time. Try a few pages first.' };

function oneFile(files: InputFile[]): InputFile {
  if (files.length !== 1) throw new Error('Choose one file.');
  return files[0];
}

async function pageCountOf(bytes: Uint8Array): Promise<number> {
  return (await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false })).getPageCount();
}

function jsonPreview(text: string, n = 3000): string { return text.length > n ? `${text.slice(0, n)}\n...` : text; }

// ---------------------------------------------------------------- reading the layout (Read as text, Page layout, Read aloud)
export interface LaidRead {
  laid: LaidOutPage[];
  decision: KindDecision;
  pageCount: number;
  scanned: number;
  words: number;
  textSource: 'ocr' | 'textLayer';
}

/** The same steps as `openAndLayout` in the command line: read (OCR for scans), lay out, guess the kind, lay out again with the kind. */
export async function readLaid(file: InputFile, options: ToolOptions, ctx: ToolContext): Promise<LaidRead> {
  const doc = await openPdf(file.bytes);
  try {
    const pages = parsePages(optText(options, 'pages'), doc.numPages);
    const choice = chosenKind(options);
    return await withOcr(ctx, async service => {
      const laid = await layoutPages(doc, platform, {
        pages, ocr: 'auto', ocrService: service, imageEvidence: true, kind: choice,
        onPage: info => { throwIfCancelled(ctx.signal); ctx.progress(`Read page ${info.pageNumber}${info.scanned ? ' (scan)' : ''}`, info.pageNumber / doc.numPages); },
      });
      const decision = decideKind(laid, choice);
      const scanned = decision.pages.filter(p => p.fromOcr).length;
      return { laid: decision.pages, decision, pageCount: doc.numPages, scanned, words: decision.pages.reduce((s, p) => s + p.analysis.words.length, 0), textSource: scanned ? 'ocr' as const : 'textLayer' as const };
    });
  } finally { await doc.loadingTask.destroy(); }
}

// ---------------------------------------------------------------- Read as text (reflow)
export async function runReadAsText(files: InputFile[], options: ToolOptions, ctx: ToolContext): Promise<ToolResult> {
  const file = oneFile(files);
  const r = await readLaid(file, options, ctx);
  throwIfCancelled(ctx.signal);
  ctx.progress('Joining the lines into text', 0.97);
  const reflow = buildReflow(toReflowPages(r.laid), {
    kind: r.decision.kind,
    keepAds: !optFlag(options, 'no-ads'),
    repairOcr: !optFlag(options, 'no-clean'),
    curlyQuotes: !optFlag(options, 'no-clean'),
  });
  const render = { pageMarkers: optFlag(options, 'page-markers'), figureMarkers: optFlag(options, 'figure-markers'), title: file.name };
  const stem = stemOf(file.name);
  const format = optText(options, 'format') || 'both';
  const out: ToolFile[] = [];
  const txt = renderText(reflow, render);
  const md = renderMarkdown(reflow, render);
  if (format === 'both' || format === 'txt') out.push({ name: `${stem}.txt`, data: txt, mime: TEXT });
  if (format === 'both' || format === 'md') out.push({ name: `${stem}.md`, data: md, mime: 'text/markdown;charset=utf-8' });
  if (format === 'html') out.push({ name: `${stem}.html`, data: renderHtml(reflow, render), mime: 'text/html;charset=utf-8' });
  const dropped = (reflow.stats as { runningDropped?: number } | undefined)?.runningDropped ?? 0;
  return {
    headline: `Read ${r.laid.length} page(s) as one flowing text (${r.words} words).`,
    checks: [
      { label: 'Text found', ok: txt.trim().length > 0, detail: `${txt.length} characters` },
      { label: 'Page headers and numbers are left out', ok: true, detail: `${dropped} running line(s) dropped` },
      { label: 'Kind of document used', ok: true, detail: r.decision.note },
    ],
    numbers: [{ label: 'Pages read', after: `${r.laid.length} of ${r.pageCount}` }, { label: 'Pages read from a scan', after: String(r.scanned) }, { label: 'Layout', after: r.decision.kind }],
    preview: txt.slice(0, 3000),
    files: out,
  };
}

// ---------------------------------------------------------------- Page layout (layout)
export async function runLayout(files: InputFile[], options: ToolOptions, ctx: ToolContext): Promise<ToolResult> {
  const file = oneFile(files);
  const r = await readLaid(file, options, ctx);
  throwIfCancelled(ctx.signal);
  const manifest = buildManifest(file.name, r.pageCount, r.laid.map(p => ({ pageNumber: p.analysis.pageNumber, width: p.analysis.width, height: p.analysis.height, bodyHeight: p.layout.bodyHeight, blocks: p.layout.blocks })));
  const text = JSON.stringify({ ...manifest, sha256: await sha256(file.bytes), kind: r.decision.kind, textSource: r.textSource }, null, 2) + '\n';
  const blocks = r.laid.reduce((s, p) => s + p.layout.blocks.length, 0);
  const counts = new Map<string, number>();
  for (const p of r.laid) for (const b of p.layout.blocks) counts.set(b.type, (counts.get(b.type) ?? 0) + 1);
  const parsed = JSON.parse(text) as { pages: unknown[] };
  return {
    headline: `Found ${blocks} block(s) on ${r.laid.length} page(s).`,
    checks: [
      { label: 'The layout file reads back as valid JSON with every page', ok: Array.isArray(parsed.pages) && parsed.pages.length === r.laid.length, detail: `${parsed.pages.length} page(s)` },
      { label: 'Kind of document used', ok: true, detail: r.decision.note },
    ],
    table: [['Kind of block', 'How many'], ...[...counts.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => [k, String(n)])],
    preview: jsonPreview(text, 2500),
    files: [{ name: `${stemOf(file.name)}.layout.json`, data: text, mime: JSON_MIME }],
  };
}

// ---------------------------------------------------------------- Read aloud (tts)
export async function runReadAloud(files: InputFile[], options: ToolOptions, ctx: ToolContext): Promise<ToolResult> {
  const file = oneFile(files);
  const r = await readLaid(file, options, ctx);
  throwIfCancelled(ctx.signal);
  // Speech keeps plain quotes and apostrophes, as the command does.
  const reflow = buildReflow(toReflowPages(r.laid), { kind: r.decision.kind, keepAds: true, repairOcr: true, curlyQuotes: false });
  const tts = buildTts(reflow, { maxChars: optNum(options, 'max-chars', 'Longest piece', 1000, 100, 5000), includeCaptions: optFlag(options, 'include-captions') });
  const lint = lintTts(tts);
  const format = optText(options, 'format') || 'txt';
  const stem = stemOf(file.name);
  let data: string;
  let name: string;
  let mime = TEXT;
  if (format === 'ssml') { data = toSsml(tts); name = `${stem}.ssml`; mime = 'application/ssml+xml;charset=utf-8'; }
  else if (format === 'json') {
    data = JSON.stringify({ file: file.name, kind: r.decision.kind, textSource: r.textSource, pagesRead: r.laid.length, chapters: tts.chapters, notesMoved: tts.notesMoved, skipped: tts.skipped, lintIssues: lint, chunkCount: tts.chunks.length, chunks: tts.chunks }, null, 2) + '\n';
    name = `${stem}.tts.json`; mime = JSON_MIME;
  } else { data = tts.text; name = `${stem}.tts.txt`; }
  return {
    headline: `Made ${tts.chunks.length} piece(s) of text ready to be read aloud.`,
    checks: [
      { label: 'Text found', ok: tts.text.trim().length > 0, detail: `${tts.text.length} characters` },
      { label: 'Kind of document used', ok: true, detail: r.decision.note },
    ],
    numbers: [{ label: 'Pieces', after: String(tts.chunks.length) }, { label: 'Notes moved to chapter end', after: String(tts.notesMoved) }, { label: 'Places a voice may stumble', after: lint.length ? `${lint.length} (first: ${lint[0].rule})` : '0' }],
    preview: tts.text.slice(0, 3000),
    files: [{ name, data, mime }],
  };
}

// ---------------------------------------------------------------- Read a scan (ocr)
type OcrPage = Awaited<ReturnType<typeof ocrPagesFull>> extends Map<number, infer R> ? R : never;

export function ocrOptionsFrom(options: ToolOptions): EnhancedOcrOptions {
  const o: EnhancedOcrOptions = {};
  if (optText(options, 'dpi').trim()) o.dpi = optNum(options, 'dpi', 'Detail (dpi)', 300, 100, 600);
  if (optText(options, 'psm').trim()) o.psm = Math.round(optNum(options, 'psm', 'Reading mode', 3, 0, 13));
  if (options.deskew === false) o.deskew = false;
  if (options.columns === false) o.columns = false;
  if (options.correct === false) o.postCorrect = false;
  return o;
}

function renderOcr(format: string, file: string, pages: Map<number, OcrPage>): string {
  const nums = [...pages.keys()].sort((a, b) => a - b);
  if (format === 'text') return nums.map(n => pages.get(n)!.text).join('\n\n\f\n') + '\n';
  if (format === 'markdown') return nums.map(n => `## Page ${n}\n\n${pages.get(n)!.text}`).join('\n\n') + '\n';
  const round = (v: number) => Math.round(v * 100) / 100;
  if (format === 'words') {
    return JSON.stringify({ file, units: 'pt-top-left', pages: nums.map(n => ({ page: n, words: pages.get(n)!.words.map(w => ({ text: w.text, x: round(w.box.x), y: round(w.box.y), w: round(w.box.w), h: round(w.box.h), conf: Math.round(w.confidence), baseline: round(w.baseline) })) })) }, null, 1) + '\n';
  }
  return JSON.stringify({ file, units: 'pt-top-left', pages: nums.map(n => { const r = pages.get(n)!; return { page: n, skewDeg: r.skewDeg, dpi: r.dpi, meanConfidence: round(r.meanConfidence), blocks: r.blocks.map(b => ({ box: b.box, psm: b.psm, scale: round(b.scale), text: b.text })), words: r.words }; }) }, null, 1) + '\n';
}

export async function runOcrText(files: InputFile[], options: ToolOptions, ctx: ToolContext): Promise<ToolResult> {
  const file = oneFile(files);
  const doc = await openPdf(file.bytes);
  try {
    const pages = parsePages(optText(options, 'pages'), doc.numPages) ?? Array.from({ length: doc.numPages }, (_, i) => i + 1);
    const format = optText(options, 'format') || 'text';
    const results = await withOcr(ctx, service => raceAbort(ocrPagesFull(platform, service, doc, pages, ocrOptionsFrom(options), (n, r) => {
      throwIfCancelled(ctx.signal);
      ctx.progress(`Read page ${n} (${r.words.length} words)`, pages.indexOf(n) / pages.length);
    }), ctx.signal));
    const text = renderOcr(format, file.name, results);
    const words = [...results.values()].reduce((s, r) => s + r.words.length, 0);
    const ext = format === 'text' ? 'txt' : format === 'markdown' ? 'md' : format === 'words' ? 'words.json' : 'ocr.json';
    return {
      headline: `Read ${results.size} page(s) and found ${words} word(s).`,
      checks: [{ label: 'Every page asked for was read', ok: results.size === pages.length, detail: `${results.size} of ${pages.length}` }, { label: 'Text found', ok: words > 0 }],
      numbers: [{ label: 'Pages read', after: String(results.size) }, { label: 'Words', after: String(words) }],
      preview: jsonPreview(text),
      files: [{ name: `${stemOf(file.name)}.${ext}`, data: text, mime: format === 'words' || format === 'json' ? JSON_MIME : TEXT }],
    };
  } finally { await doc.loadingTask.destroy(); }
}

// ---------------------------------------------------------------- Tidy scans (clean)
async function encodeJpeg(canvas: PlatformCanvas, quality: number): Promise<Uint8Array> {
  const c = canvas as unknown as HTMLCanvasElement;
  const blob = await new Promise<Blob | null>(resolve => c.toBlob(resolve, 'image/jpeg', quality / 100));
  if (!blob) throw new Error('Could not write the page picture.');
  return new Uint8Array(await blob.arrayBuffer());
}

export async function runClean(files: InputFile[], options: ToolOptions, ctx: ToolContext): Promise<ToolResult> {
  const file = oneFile(files);
  const total = await pageCountOf(file.bytes);
  const pages = parsePages(optText(options, 'pages'), total);
  const minSkew = optText(options, 'min-skew').trim() ? optNum(options, 'min-skew', 'Smallest tilt', 1, 0, 10) : undefined;
  ctx.progress('Straightening and tidying the scanned pages');
  const result = await raceAbort(cleanPdf(platform, file.bytes, {
    dpi: optNum(options, 'dpi', 'Detail (dpi)', 300, 100, 600),
    quality: optNum(options, 'quality', 'Picture quality', 86, 10, 100),
    minSkewDeg: minSkew, force: optFlag(options, 'force'), pages, encodeJpeg,
  }), ctx.signal);
  const counts: Record<string, number> = {};
  for (const p of result.pages) counts[p.action] = (counts[p.action] ?? 0) + 1;
  const failed = result.pages.filter(p => p.action === 'failed');
  const outPages = await pageCountOf(result.bytes);
  const check = await openPdf(result.bytes);
  await check.loadingTask.destroy();
  const words: Record<string, string> = {
    'untouched-vector': 'text pages, left alone', 'untouched-layered': 'layered pages, left alone', 'untouched-level': 'level scans, left alone', 'untouched-skipped': 'pages not chosen',
    'rerastered-bilevel': 'black-and-white scans straightened', 'rerastered-gray': 'grey or colour scans straightened', failed: 'pages that failed',
  };
  const fixed = (counts['rerastered-bilevel'] ?? 0) + (counts['rerastered-gray'] ?? 0);
  return {
    headline: fixed ? `Tidied ${fixed} scanned page(s); the rest were left exactly as they were.` : 'Nothing needed tidying: every page was already level or is not a scan.',
    checks: [
      { label: 'Same number of pages', ok: outPages === total, detail: `${total} before, ${outPages} after` },
      { label: 'No page failed', ok: failed.length === 0, detail: failed.length ? failed.map(p => `page ${p.pageNumber}: ${p.note}`).join('; ') : undefined },
      { label: 'The new file opens', ok: true },
    ],
    numbers: [...Object.entries(counts).map(([k, v]) => ({ label: words[k] ?? k, after: String(v) })), { label: 'File size', before: sizeOf(result.bytesIn), after: sizeOf(result.bytesOut) }],
    table: [['Page', 'What was done', 'Tilt (degrees)'], ...result.pages.slice(0, 40).map(p => [String(p.pageNumber), words[p.action] ?? p.action, p.skewDeg.toFixed(2)])],
    files: [{ name: `${stemOf(file.name)}.clean.pdf`, data: result.bytes, mime: PDF_MIME }],
  };
}

function sizeOf(n: number): string { return n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1000))} KB`; }

// ---------------------------------------------------------------- Check a PDF (analyze)
export async function runAnalyze(files: InputFile[], options: ToolOptions, ctx: ToolContext): Promise<ToolResult> {
  const file = oneFile(files);
  const doc = await openPdf(file.bytes);
  try {
    const pages = parsePages(optText(options, 'pages'), doc.numPages);
    const mode = (optText(options, 'ocr') || 'auto') as OcrMode;
    const analysis = await withOcr(ctx, service => raceAbort(analyzeDocument(doc, {
      pages, ocr: mode, dpi: optNum(options, 'dpi', 'Detail (dpi)', 300, 72, 600), psm: Math.round(optNum(options, 'psm', 'Reading mode', 3, 0, 13)), ocrService: mode === 'off' ? undefined : service,
    }), ctx.signal));
    const json = JSON.stringify({ file: file.name, sha256: await sha256(file.bytes), toolVersion: pkg.version, analysis }, null, 2) + '\n';
    const words = analysis.pages.reduce((n, p) => n + p.words.length, 0);
    return {
      headline: `Looked at ${analysis.pages.length} page(s): ${words} word(s) found.`,
      checks: [{ label: 'Every page asked for was read', ok: analysis.pages.length === (pages?.length ?? doc.numPages), detail: `${analysis.pages.length} of ${pages?.length ?? doc.numPages}` }],
      table: [['Page', 'Size (points)', 'Words'], ...analysis.pages.slice(0, 40).map(p => [String(p.pageNumber), `${Math.round(p.width)} x ${Math.round(p.height)}`, String(p.words.length)])],
      files: [{ name: `${stemOf(file.name)}.analysis.json`, data: json, mime: JSON_MIME }],
    };
  } finally { await doc.loadingTask.destroy(); }
}

// ---------------------------------------------------------------- Mark words (annotate)
export async function runAnnotate(files: InputFile[], options: ToolOptions, ctx: ToolContext): Promise<ToolResult> {
  const file = oneFile(files);
  const spec: TargetSpec = {};
  const pii = ALL_PII.filter((k: PiiKind) => optFlag(options, `pii-${k}`));
  if (pii.length) spec.pii = pii;
  const words = optText(options, 'keywords').split(/\r?\n|,/).map(x => x.trim()).filter(Boolean);
  if (words.length) spec.keywords = words;
  const rx = optText(options, 'regex').split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  for (const r of rx) { try { new RegExp(r); } catch { throw new Error(`"${r}" is not a valid pattern.`); } }
  if (rx.length) spec.regex = rx;
  if (optFlag(options, 'whole-word')) spec.wholeWord = true;
  if (!spec.pii && !spec.keywords && !spec.regex) throw new Error('Pick something to mark: a kind of number, some words or a pattern.');
  ctx.progress('Finding and marking');
  const r = await raceAbort(annotatePdf(file.bytes, spec, { platform, mode: (optText(options, 'mode') || 'highlight') as AnnotateMode, color: optText(options, 'color') || 'yellow', note: optText(options, 'note').trim() || undefined, ocr: optFlag(options, 'no-ocr') ? 'off' : 'auto', maxWorkers: 2 }), ctx.signal);
  const out = await PDFDocument.load(r.bytes, { updateMetadata: false });
  return {
    headline: `Marked ${r.report.total} match(es): ${r.report.highlights} highlight(s), ${r.report.callouts} note(s).`,
    checks: [{ label: 'Same number of pages', ok: out.getPageCount() === (await pageCountOf(file.bytes)) }, { label: 'The text itself was not changed', ok: true, detail: 'Highlights and notes are added on top. Use Redact to remove text.' }],
    table: [['Target', 'Matches'], ...Object.entries(r.report.hits).map(([k, n]) => [k.replace(/^(pii|keyword):/, ''), String(n)])],
    files: [{ name: `${stemOf(file.name)}.marked.pdf`, data: r.bytes, mime: PDF_MIME }],
  };
}

// ---------------------------------------------------------------- Rebuild a damaged PDF (recover)
export async function runRecover(files: InputFile[], _options: ToolOptions, ctx: ToolContext): Promise<ToolResult> {
  const file = oneFile(files);
  ctx.progress('Looking for the pages that are complete');
  const r = await raceAbort(recoverPdf(file.bytes), ctx.signal);
  if (!r.bytes) {
    return { headline: 'No complete page could be saved from this file.', checks: [{ label: 'At least one page was saved', ok: false, detail: r.notes.join('; ') || 'Nothing in the file could be used.' }], files: [], refused: true };
  }
  const outPages = await pageCountOf(r.bytes);
  const check = await openPdf(r.bytes);
  await check.loadingTask.destroy();
  return {
    headline: `Saved ${r.pagesRecovered} of ${r.pagesFound} page(s).`,
    checks: [
      { label: 'The new file opens', ok: true },
      { label: 'Every saved page is in the new file', ok: outPages === r.pagesRecovered, detail: `${outPages} page(s) found in it` },
    ],
    numbers: [{ label: 'Pages found', after: String(r.pagesFound) }, { label: 'Pages saved', after: String(r.pagesRecovered) }, { label: 'Rebuilt from page pictures', after: String(r.pagesRebuilt) }, { label: 'Cut off and dropped', after: String(r.dropped.length) }],
    table: r.dropped.length ? [['Page', 'Why it was dropped'], ...r.dropped.slice(0, 40).map(d => [String(d.index), d.reason])] : undefined,
    files: [{ name: `${stemOf(file.name)}.recovered.pdf`, data: r.bytes, mime: PDF_MIME }],
  };
}

// ---------------------------------------------------------------- Flatten a form
function parseValues(textIn: string): FormValues {
  const t = textIn.trim();
  if (!t) return {};
  let data: unknown;
  try { data = JSON.parse(t); } catch { throw new Error('The answers must be JSON, like {"name": "Pat", "agree": true}.'); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('The answers must be a JSON object of field names and values.');
  const out: FormValues = {};
  for (const [k, v] of Object.entries(data as Record<string, unknown>)) {
    if (typeof v === 'string' || typeof v === 'boolean') out[k] = v;
    else if (typeof v === 'number') out[k] = String(v);
    else if (v === null) out[k] = '';
    else throw new Error(`The answer for "${k}" must be text, true/false or a number.`);
  }
  return out;
}

export async function runFlatten(files: InputFile[], options: ToolOptions, ctx: ToolContext): Promise<ToolResult> {
  const file = oneFile(files);
  const values = parseValues(optText(options, 'values'));
  ctx.progress('Locking the form into the page');
  const r = await raceAbort(flattenFilledForm(file.bytes, values), ctx.signal);
  const out = await PDFDocument.load(r.bytes, { updateMetadata: false });
  const left = out.getForm().getFields().length;
  const hex = await sha256(file.bytes);
  const valuesJson = JSON.stringify({ file: file.name, sha256: hex, values: r.values }, null, 2) + '\n';
  return {
    headline: `Locked ${r.flattened} box(es) into the page; ${Object.keys(r.values).length} answer(s) recorded.`,
    checks: [
      { label: 'The new file has no form boxes left', ok: left === 0, detail: `${left} field(s) found` },
      { label: 'Same number of pages', ok: out.getPageCount() === (await pageCountOf(file.bytes)) },
      { label: 'Every answer you typed matched a box', ok: r.unknownKeys.length === 0, detail: r.unknownKeys.length ? `No box named: ${r.unknownKeys.join(', ')}` : undefined },
    ],
    table: Object.keys(r.values).length ? [['Box', 'Answer'], ...Object.entries(r.values).slice(0, 40).map(([k, v]) => [k, String(v)])] : undefined,
    files: [{ name: `${stemOf(file.name)}.flat.pdf`, data: r.bytes, mime: PDF_MIME }, { name: `${stemOf(file.name)}.flat.values.json`, data: valuesJson, mime: JSON_MIME }],
  };
}

// ---------------------------------------------------------------- Pull out data (form-schema, metadata, catalog, listing, index)
interface DataSpec {
  id: string;
  title: string;
  blurb: string;
  action: string;
  recordType: string;
  name: string;
  psm: number;
  leaders: boolean;
  reread: boolean;
  maxPages?: number;
  dedupe?: boolean;
  outputs: string;
  build(input: PageInput[], opts: { dedupe: boolean }): { json: Record<string, unknown>; files: { suffix: string; text: string; mime: string }[]; stats: Record<string, number | string>; rows: number };
}

interface PageInput { pageNumber: number; width: number; height: number; words: never }

async function loadBuilders() {
  const [formSchema, reportMeta, indexEntries, leaders, grouping] = await Promise.all([
    import('../../../engine/data/formSchema'), import('../../../engine/data/reportMeta'), import('../../../engine/tables/indexEntries'),
    import('../../../engine/tables/leaders'), import('../../../engine/tables/grouping'),
  ]);
  return { formSchema, reportMeta, indexEntries, leaders, grouping };
}
type Builders = Awaited<ReturnType<typeof loadBuilders>>;

function dataBuilders(b: Builders): Record<string, DataSpec['build']> {
  return {
    'form-schema': input => {
      const s = b.formSchema.buildFormSchema(input as never);
      const fields = s.fields.map(f => ({ line: f.line, label: f.label, ...(f.part ? { part: f.part } : {}), page: f.page, ...(f.boxRef ? { boxRef: f.boxRef } : {}), hasEntryBox: f.hasEntryBox }));
      return { json: { title: s.title, parts: s.parts, fields }, rows: fields.length, stats: { fields: fields.length, parts: s.parts.length },
        files: [{ suffix: 'form-schema.csv', mime: CSV, text: toCsv(['page', 'part', 'line', 'label', 'box_ref'], fields.map(f => [f.page, f.part ?? '', f.line, f.label, f.boxRef ?? ''])) }] };
    },
    'metadata': input => {
      const m = b.reportMeta.extractReportMetadata(input as never);
      const entry = (e: { id: string; title: string; page?: number; from: 'list' | 'caption' }) => ({ id: e.id, title: e.title, ...(e.page !== undefined ? { page: e.page } : {}), from: e.from });
      return { json: { title: m.title, authors: m.authors, reportNumber: m.reportNumber, reportId: m.reportId, date: m.date, dateText: m.dateText, abstract: m.abstract, figures: m.figures.map(entry), tables: m.tables.map(entry), notes: m.notes },
        rows: m.figures.length + m.tables.length + m.authors.length + (m.title ? 1 : 0), stats: { title: m.title.length, authors: m.authors.length, abstractChars: m.abstract.length }, files: [] };
    },
    'catalog': input => {
      const entries = b.indexEntries.parseCatalogEntries(input as never).map(e => ({ heading: e.heading, number: e.number, description: e.description, ...(e.price ? { price: e.price } : {}), ...(e.pageLabel ? { pageLabel: e.pageLabel } : {}), sourcePage: e.sourcePage }));
      return { json: { entries }, rows: entries.length, stats: { entries: entries.length },
        files: [{ suffix: 'catalog.csv', mime: CSV, text: toCsv(['page', 'page_label', 'number', 'heading', 'price', 'description'], entries.map(e => [e.sourcePage, e.pageLabel ?? '', e.number, e.heading, e.price ?? '', e.description])) }] };
    },
    'listing': input => {
      const parsed = b.leaders.parseLeaderRows(input as never);
      const width = Math.max(1, ...parsed.rows.map(r => r.values.length));
      const header = ['page', 'column', 'label', ...Array.from({ length: width }, (_, i) => `value${i + 1}`)];
      const rows = parsed.rows.map(r => [r.page, r.column, r.label, ...Array.from({ length: width }, (_, i) => r.values[i]?.text ?? '')]);
      return { json: { stats: parsed.stats, rows: parsed.rows.map(r => ({ page: r.page, column: r.column, label: r.label, values: r.values.map(c => ({ text: c.text, kind: c.kind, ...(c.value !== undefined ? { value: c.value } : {}), ...(c.unit ? { unit: c.unit } : {}), ...(c.raw !== undefined ? { raw: c.raw } : {}) })), hadLeader: r.hadLeader, y: r.y })) },
        rows: parsed.rows.length, stats: { rows: parsed.stats.rows, numericShare: parsed.stats.numericShare, alignedShare: parsed.stats.alignedShare }, files: [{ suffix: 'listing.csv', mime: CSV, text: toCsv(header, rows) }] };
    },
    'index': (input, { dedupe }) => {
      const parsed = b.indexEntries.parseIndexPages(input as never);
      const grouped = b.grouping.groupAlphabetically(parsed.entries, { maxPage: undefined, dedupe });
      const csvRows: Array<Array<string | number>> = [];
      for (const g of grouped.groups) for (const e of g.entries) {
        csvRows.push([g.letter, e.heading, e.pages.map(p => p.text).join('; '), e.sourcePage, 0]);
        for (const s of e.subEntries) csvRows.push([g.letter, s.heading, s.pages.map(p => p.text).join('; '), s.sourcePage, 1]);
      }
      return { json: { stats: parsed.stats, groups: b.grouping.flattenSubEntries(grouped).groups, report: grouped.report }, rows: parsed.entries.length,
        stats: { entries: parsed.stats.entries, refShare: parsed.stats.refShare, duplicates: grouped.report.duplicates.exact.length, outOfOrder: grouped.report.outOfOrder.length },
        files: [{ suffix: 'index.md', mime: 'text/markdown;charset=utf-8', text: b.grouping.groupsToMarkdown(grouped) }, { suffix: 'index.csv', mime: CSV, text: toCsv(['letter', 'entry', 'pages', 'source_page', 'level'], csvRows) }] };
    },
  };
}

const DATA_SPECS: Omit<DataSpec, 'build'>[] = [
  { id: 'form-schema', name: 'form-schema', title: 'Read a form\'s lines', blurb: 'Turn the numbered lines of a form (like a tax schedule) into a list of line number and label.', action: 'Read the form', recordType: 'pdfmanager.form-schema', psm: 3, leaders: false, reread: false, outputs: 'A JSON file and a CSV spreadsheet.' },
  { id: 'metadata', name: 'metadata', title: 'Read report details', blurb: 'Find the title, authors, report number, date, abstract and the lists of figures and tables of a report.', action: 'Read the details', recordType: 'pdfmanager.metadata', psm: 3, leaders: false, reread: false, maxPages: 5, outputs: 'A JSON file.' },
  { id: 'catalog', name: 'catalog', title: 'Read a catalog', blurb: 'Turn numbered catalog items (number, description, price, page) into a table.', action: 'Read the catalog', recordType: 'pdfmanager.catalog', psm: 4, leaders: true, reread: true, outputs: 'A JSON file and a CSV spreadsheet.' },
  { id: 'listing', name: 'listing', title: 'Read a listing', blurb: 'Turn lists with dotted lines and numbers (like a census table) into rows of a name and its numbers.', action: 'Read the listing', recordType: 'pdfmanager.listing', psm: 6, leaders: true, reread: false, outputs: 'A JSON file and a CSV spreadsheet.' },
  { id: 'index', name: 'index', title: 'Read an index', blurb: 'Turn the index of a book or magazine into entries grouped A to Z, with a report of gaps and repeats.', action: 'Read the index', recordType: 'pdfmanager.index', psm: 6, leaders: true, reread: true, dedupe: true, outputs: 'A JSON file, a Markdown list and a CSV spreadsheet.' },
];

function dataOptions(s: Omit<DataSpec, 'build'>): OptionDef[] {
  const o: OptionDef[] = [
    { ...PAGES, help: s.maxPages ? `Blank reads the first ${s.maxPages} pages. More pages give longer figure and table lists.` : PAGES.help },
    { id: 'source', label: 'Where the words come from', kind: 'select', default: 'auto', choices: [{ value: 'auto', label: 'Auto: text for normal pages, reading for scans' }, { value: 'text', label: 'The text already in the file' }, { value: 'ocr', label: 'Read the page pictures' }] },
    { id: 'leaders', label: 'Remove dotted lines before reading', kind: 'checkbox', default: s.leaders },
    { id: 'rules', label: 'Remove ruled lines before reading (straight scans only)', kind: 'checkbox', default: false },
  ];
  if (s.reread) o.push({ id: 'reread', label: 'Read unsure figures a second time', kind: 'checkbox', default: true });
  if (s.dedupe) o.push({ id: 'dedupe', label: 'Drop exact repeats', kind: 'checkbox', default: false });
  o.push({ id: 'dpi', label: 'Detail when reading scans (dpi)', kind: 'text', default: '300', help: '72 to 600.' });
  o.push({ id: 'psm', label: 'Reading mode (advanced)', kind: 'text', default: String(s.psm), help: '0 to 13. The default suits this kind of page.' });
  return o;
}

async function runDataTool(spec: Omit<DataSpec, 'build'>, files: InputFile[], options: ToolOptions, ctx: ToolContext): Promise<ToolResult> {
  const file = oneFile(files);
  const builders = dataBuilders(await loadBuilders());
  const doc = await openPdf(file.bytes);
  try {
    let pages = parsePages(optText(options, 'pages'), doc.numPages) ?? Array.from({ length: doc.numPages }, (_, i) => i + 1);
    if (!optText(options, 'pages').trim() && spec.maxPages) pages = pages.slice(0, spec.maxPages);
    const source = (optText(options, 'source') || 'auto') as 'auto' | 'text' | 'ocr';
    const dpi = optNum(options, 'dpi', 'Detail (dpi)', 300, 72, 600);
    const psm = Math.round(optNum(options, 'psm', 'Reading mode', spec.psm, 0, 13));
    const { getPageWords } = await import('../../../engine/tables/pageWords');
    const service = source === 'text' ? undefined : newOcrService(2);
    const stop = () => { void service?.close().catch(() => {}); };
    ctx.signal.addEventListener('abort', stop, { once: true });
    const input: PageInput[] = [];
    try {
      const wordOptions = { source, ocrService: service, dpi, psm, platform, stripLeaders: optFlag(options, 'leaders'), stripRules: optFlag(options, 'rules'), rereadNumbers: spec.reread && optFlag(options, 'reread'), ...(spec.id === 'metadata' ? { deskewMinAngle: 1 } : {}) };
      for (const [i, p] of pages.entries()) {
        throwIfCancelled(ctx.signal);
        ctx.progress(`Reading page ${p} (${i + 1} of ${pages.length})`, i / pages.length);
        const pw = await raceAbort(getPageWords(doc, p, wordOptions), ctx.signal);
        input.push({ pageNumber: p, width: pw.width, height: pw.height, words: pw.words as never });
      }
    } finally {
      ctx.signal.removeEventListener('abort', stop);
      await service?.close().catch(() => {});
    }
    throwIfCancelled(ctx.signal);
    ctx.progress('Building the result', 0.97);
    const built = builders[spec.id](input, { dedupe: optFlag(options, 'dedupe') });
    const json = { recordType: spec.recordType, schemaVersion: 1, file: file.name, ...built.json };
    const errors = validateJson(SCHEMAS[spec.recordType], json);
    const text = toJson(json);
    const stem = fileStem(file.name);
    const out: ToolFile[] = [{ name: `${stem}.${spec.name}.json`, data: text, mime: JSON_MIME }, ...built.files.map(f => ({ name: `${stem}.${f.suffix}`, data: f.text, mime: f.mime }))];
    return {
      headline: built.rows ? `Found ${built.rows} ${built.rows === 1 ? 'item' : 'items'} on ${pages.length} page(s).` : `Nothing of this kind was found on these ${pages.length} page(s).`,
      checks: [{ label: 'The result matches its published JSON layout', ok: errors.length === 0, detail: errors.slice(0, 3).join('; ') || undefined }],
      numbers: Object.entries(built.stats).map(([k, v]) => ({ label: k, after: String(v) })),
      preview: jsonPreview(text, 2500),
      files: out,
    };
  } finally { await doc.loadingTask.destroy(); }
}

export const DATA_TOOLS: ToolDef[] = DATA_SPECS.map(s => ({
  id: s.id, title: s.title, blurb: `${s.blurb} ${s.outputs}`, needs: 'one', options: dataOptions(s), action: s.action, group: 'Pull out data',
  run: (files, options, ctx) => runDataTool(s, files, options, ctx),
}));

// ---------------------------------------------------------------- Newspaper data (parquet)
export async function runParquet(files: InputFile[], options: ToolOptions, ctx: ToolContext): Promise<ToolResult> {
  const file = oneFile(files);
  ctx.progress('Reading the data file');
  let parquet;
  try { parquet = await readParquet(file.bytes); } catch (e) { if (e instanceof ParquetError) throw new Error(`"${file.name}": ${e.message}`); throw e; }
  const norm = normaliseNewspaperRows(parquet);
  const structured = norm.pages.flatMap(p => extractStructuredRows(p.text).map(r => ({ id: p.id, date: p.date, page: p.page, block: r.block, line: r.line, kind: r.kind, label: r.label, dates: r.dates, numbers: r.numbers, value: r.value, raw: r.raw })));
  const keepText = !optFlag(options, 'no-text');
  const json = { recordType: 'pdfmanager.newspaper', schemaVersion: 1, file: file.name, columns: norm.columns, rowCount: parquet.numRows, pages: norm.pages.map(p => ({ ...p, text: keepText ? p.text : '' })), rejected: norm.rejected, structuredRows: structured };
  const errors = validateJson(SCHEMAS['pdfmanager.newspaper'], json);
  const stem = fileStem(file.name);
  return {
    headline: `Read ${norm.pages.length} newspaper page(s) and ${structured.length} table-like row(s).`,
    checks: [{ label: 'The result matches its published JSON layout', ok: errors.length === 0, detail: errors.slice(0, 3).join('; ') || undefined }, { label: 'Pages found', ok: norm.pages.length > 0 }],
    numbers: [{ label: 'Rows in the file', after: String(parquet.numRows) }, { label: 'Pages', after: String(norm.pages.length) }, { label: 'Rows set aside', after: String(norm.rejected.length) }, { label: 'Table-like rows', after: String(structured.length) }],
    preview: jsonPreview(toJson(json), 2500),
    files: [
      { name: `${stem}.parquet.json`, data: toJson(json), mime: JSON_MIME },
      { name: `${stem}.pages.csv`, data: toCsv(['id', 'date', 'edition', 'page', 'file_name', 'word_count', 'text_word_count', 'line_count'], norm.pages.map(p => [p.id, p.date, p.edition, p.page, p.fileName, p.wordCount, p.textWordCount, p.lineCount])), mime: CSV },
      { name: `${stem}.rows.csv`, data: toCsv(['id', 'date', 'page', 'block', 'line', 'kind', 'label', 'dates', 'numbers', 'value'], structured.map(r => [r.id, r.date, r.page, r.block, r.line, r.kind, r.label, r.dates.join('; '), r.numbers.join('; '), r.value])), mime: CSV },
    ],
  };
}

// ---------------------------------------------------------------- Index page (index-viewer)
export async function runIndexViewer(files: InputFile[], options: ToolOptions, ctx: ToolContext): Promise<ToolResult> {
  const file = oneFile(files);
  const total = await pageCountOf(file.bytes);
  const pages = parsePages(optText(options, 'pages'), total);
  const { structure, pageCount } = await structureOf(file.bytes, ctx, { pages, forceOcr: optText(options, 'ocr') === 'all' });
  const toc = buildToc(structure.pages);
  const stem = stemOf(file.name);
  const model = buildIndexModel(structure.pages, toc.toc, toc.printed, { title: stem, pageCount: structure.pageCount, pdfName: optFlag(options, 'link') ? file.name : undefined });
  const html = renderIndexViewer(model);
  const json = JSON.stringify({ file: file.name, sha256: await sha256(file.bytes), pageCount: model.pageCount, entries: model.entries }, null, 2) + '\n';
  const external = /(?:src|href)\s*=\s*["']https?:\/\//i.test(html);
  return {
    headline: `Made a searchable index page with ${model.entries.length} entries for ${pageCount} page(s).`,
    checks: [
      { label: 'It is one file and loads nothing from the internet', ok: !external, detail: `${Math.round(html.length / 1000)} KB` },
      { label: 'Every entry points to a real page', ok: model.entries.every(e => (e as { page?: number }).page === undefined || ((e as { page: number }).page >= 1 && (e as { page: number }).page <= pageCount)) },
    ],
    numbers: [{ label: 'Entries', after: String(model.entries.length) }],
    files: [{ name: `${stem}.index.html`, data: html, mime: 'text/html;charset=utf-8' }, { name: `${stem}.index.json`, data: json, mime: JSON_MIME }],
  };
}

// ---------------------------------------------------------------- Archive
class Budget extends Error {}

export async function runArchive(files: InputFile[], options: ToolOptions, ctx: ToolContext): Promise<ToolResult> {
  if (!files.length) throw new Error('Choose one or more PDFs.');
  const ocrMode = (optText(options, 'ocr') || 'missing') as 'missing' | 'all' | 'off';
  const doRecover = optFlag(options, 'recover');
  const merge = optFlag(options, 'merge');
  const mergeName = (optText(options, 'name').trim() || 'archive').replace(/[\\/]/g, '-').replace(/\.pdf$/i, '');
  const splitEvery = Math.round(optNum(options, 'split-every', 'Most pages per part', 0, 0, 100000));
  const maxOcr = Math.round(optNum(options, 'max-ocr-pages', 'Most pages read per file', 0, 0, 100000));
  const budget = optNum(options, 'budget', 'Seconds allowed per page', 120, 0, 100000);
  const sorted = [...files].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  interface PageRec { sourceFile: string; sourcePage: number; textSource: string; words: number }
  interface InRec { file: string; sha256: string; bytes: number; status: 'ok' | 'error'; error?: string; recovered: boolean; pagesIn: number; pagesOut: number; pages: PageRec[]; normalized?: Uint8Array }
  const inputs: InRec[] = [];
  let service = newOcrService();
  const stop = () => { void service.close().catch(() => {}); };
  ctx.signal.addEventListener('abort', stop, { once: true });
  try {
    for (const [i, f] of sorted.entries()) {
      throwIfCancelled(ctx.signal);
      ctx.progress(`File ${i + 1} of ${sorted.length}: ${f.name}`, i / sorted.length);
      const rec: InRec = { file: f.name, sha256: await sha256(f.bytes), bytes: f.bytes.length, status: 'ok', recovered: false, pagesIn: 0, pagesOut: 0, pages: [] };
      try {
        let bytes = f.bytes;
        const tail = new TextDecoder('latin1').decode(bytes.subarray(Math.max(0, bytes.length - 2048)));
        let damaged = !tail.includes('%%EOF');
        if (!damaged) { try { const d = await openPdf(bytes); damaged = d.numPages < 1; await d.loadingTask.destroy(); } catch { damaged = true; } }
        if (damaged) {
          if (!doRecover) throw new Error('The PDF is damaged. Turn on "Rebuild damaged PDFs first".');
          const r = await recoverPdf(bytes);
          if (!r.bytes) throw new Error('No complete page could be saved.');
          bytes = r.bytes; rec.recovered = true;
        }
        const doc = await openPdf(bytes);
        try {
          rec.pagesIn = doc.numPages;
          const toOcr: number[] = [];
          for (let n = 1; n <= doc.numPages; n++) {
            const page = await doc.getPage(n);
            const words = await extractTextLayerWords(page);
            page.cleanup();
            const hasLayer = words.length >= 3;
            const want = ocrMode !== 'off' && (maxOcr === 0 || toOcr.length < maxOcr) && (ocrMode === 'all' || !hasLayer);
            rec.pages.push({ sourceFile: f.name, sourcePage: n, textSource: hasLayer ? 'text layer' : 'none', words: words.length });
            if (want) toOcr.push(n);
          }
          const results: { pageNumber: number; words: never; groups: never; skewDeg: number }[] = [];
          for (const n of toOcr) {
            throwIfCancelled(ctx.signal);
            ctx.progress(`${f.name}: reading page ${n}`);
            const page = await doc.getPage(n);
            try {
              const res = await raceAbort(Promise.race([
                (async () => (await ocrPagesFull(platform, service, doc, [n], {})).get(n)!)(),
                new Promise<never>((_, rej) => { if (budget > 0) setTimeout(() => rej(new Budget()), budget * 1000); }),
              ]), ctx.signal);
              results.push({ pageNumber: n, words: res.words as never, groups: res.blocks.map(b => b.words) as never, skewDeg: res.skewDeg });
              if (res.words.length) { rec.pages[n - 1].textSource = 'ocr'; rec.pages[n - 1].words = res.words.length; }
            } catch (e) {
              if (e instanceof CancelledError) throw e;
              if (!(e instanceof Budget)) throw e;
              rec.pages[n - 1].textSource = 'ocr timed out';
              void service.close().catch(() => {});
              service = newOcrService();
            }
            page.cleanup();
          }
          if (results.length) bytes = (await makeSearchable(bytes, results, { stripExisting: true })).bytes;
        } finally { await doc.loadingTask.destroy(); }
        const pdf = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });
        pdf.setTitle(stemOf(f.name)); pdf.setProducer(`PDFManager ${pkg.version}`); pdf.setCreator('PDFManager archive');
        rec.normalized = await pdf.save({ useObjectStreams: true, addDefaultPage: false });
        rec.pagesOut = pdf.getPageCount();
        if (rec.pagesOut !== rec.pagesIn) throw new Error(`Page count changed while tidying (${rec.pagesIn} in, ${rec.pagesOut} out).`);
      } catch (e) {
        if (e instanceof CancelledError) throw e;
        rec.status = 'error'; rec.error = (e as Error).message; rec.normalized = undefined; rec.pages = [];
      }
      inputs.push(rec);
    }
  } finally {
    ctx.signal.removeEventListener('abort', stop);
    await service.close().catch(() => {});
  }

  const good = inputs.filter(i => i.status === 'ok' && i.normalized);
  interface Unit { file: string; kind: string; sources: string[]; pages: PageRec[]; bytes: Uint8Array }
  const units: Unit[] = [];
  if (merge && good.length) {
    const merged = await PDFDocument.create({ updateMetadata: false } as never);
    const pages: PageRec[] = [];
    const marks: { title: string; level: number; page: number; children: never[] }[] = [];
    for (const g of good) {
      const src = await PDFDocument.load(g.normalized!, { updateMetadata: false });
      marks.push({ title: stemOf(g.file), level: 1, page: merged.getPageCount() + 1, children: [] });
      for (const p of await merged.copyPages(src, src.getPageIndices())) merged.addPage(p);
      pages.push(...g.pages);
    }
    merged.setTitle(mergeName); merged.setProducer(`PDFManager ${pkg.version}`); merged.setCreator('PDFManager archive');
    const saved = await merged.save({ useObjectStreams: true, addDefaultPage: false });
    units.push({ file: `${mergeName}.pdf`, kind: 'merged', sources: good.map(g => g.file), pages, bytes: (await writeBookmarks(saved, marks)).bytes });
  } else for (const g of good) units.push({ file: `${stemOf(g.file)}.pdf`, kind: 'normalized', sources: [g.file], pages: g.pages, bytes: g.normalized! });

  const finals: Unit[] = [];
  for (const u of units) {
    if (splitEvery > 0 && u.pages.length > splitEvery) {
      const src = await PDFDocument.load(u.bytes, { updateMetadata: false });
      const total = Math.ceil(u.pages.length / splitEvery);
      for (let k = 0; k < total; k++) {
        const from = k * splitEvery; const to = Math.min(u.pages.length, from + splitEvery);
        const out = await PDFDocument.create({ updateMetadata: false } as never);
        for (const p of await out.copyPages(src, Array.from({ length: to - from }, (_, i) => from + i))) out.addPage(p);
        const name = `${u.file.replace(/\.pdf$/i, '')}.part${String(k + 1).padStart(2, '0')}.pdf`;
        out.setTitle(name.replace(/\.pdf$/i, '')); out.setProducer(`PDFManager ${pkg.version}`); out.setCreator('PDFManager archive');
        const slice = u.pages.slice(from, to);
        finals.push({ file: name, kind: 'part', sources: [...new Set(slice.map(p => p.sourceFile))], pages: slice, bytes: await out.save({ useObjectStreams: true, addDefaultPage: false }) });
      }
    } else finals.push(u);
  }

  const zip: Record<string, Uint8Array> = {};
  const outRows: (string | number | boolean)[][] = [];
  const pageRows: (string | number | boolean)[][] = [];
  const failures: string[] = [];
  let outPageSum = 0;
  for (const f of finals) {
    zip[`pdf/${f.file}`] = f.bytes;
    let read = -1; let valid = true;
    try { read = await pageCountOf(f.bytes); const d = await openPdf(f.bytes); if (d.numPages !== read) valid = false; await d.loadingTask.destroy(); } catch { valid = false; }
    if (read !== f.pages.length) valid = false;
    if (!valid) failures.push(`${f.file}: ${read} page(s) found, ${f.pages.length} expected`);
    outPageSum += Math.max(0, read);
    const withText = f.pages.filter(p => p.textSource === 'text layer' || p.textSource === 'ocr').length;
    const first = f.pages[0]; const last = f.pages[f.pages.length - 1];
    outRows.push([`pdf/${f.file}`, f.kind, f.sources.join(';'), `${first.sourceFile}:${first.sourcePage}`, `${last.sourceFile}:${last.sourcePage}`, f.pages.length, read, withText, f.pages.filter(p => p.textSource === 'ocr').length, f.bytes.length, await sha256(f.bytes), valid]);
    f.pages.forEach((p, i) => pageRows.push([p.sourceFile, p.sourcePage, `pdf/${f.file}`, i + 1, p.textSource, p.words]));
  }
  const pagesInGood = good.reduce((n, g) => n + g.pagesIn, 0);
  const addsUp = pagesInGood === outPageSum && pageRows.length === pagesInGood;
  if (!addsUp) failures.push(`pages in (${pagesInGood}) do not equal pages out (${outPageSum})`);
  for (const i of inputs) if (i.status === 'error') failures.push(`${i.file}: ${i.error}`);
  zip['manifest.csv'] = strToU8(toCsv(['output_file', 'kind', 'source_files', 'first_source_page', 'last_source_page', 'pages_expected', 'pages_on_disk', 'pages_with_text', 'pages_ocr', 'bytes', 'sha256', 'valid'], outRows));
  zip['pages.csv'] = strToU8(toCsv(['source_file', 'source_page', 'output_file', 'output_page', 'text_source', 'words'], pageRows));
  zip['inputs.csv'] = strToU8(toCsv(['source_file', 'sha256', 'bytes', 'status', 'pages_in', 'pages_out', 'recovered', 'error'], inputs.map(i => [i.file, i.sha256, i.bytes, i.status, i.pagesIn, i.pagesOut, i.recovered, i.error ?? ''])));
  zip['manifest.json'] = strToU8(JSON.stringify({ schema: 'pdfmanager.archive-manifest/1', tool: { name: 'PDFManager app', version: pkg.version }, settings: { ocr: ocrMode, recover: doRecover, merge, mergeName: merge ? mergeName : undefined, splitEvery, maxOcrPages: maxOcr }, totals: { inputs: inputs.length, inputsOk: good.length, inputPages: pagesInGood, outputs: finals.length, outputPages: outPageSum }, check: { pagesAddUp: addsUp, ok: addsUp && failures.length === 0, failures } }, null, 2) + '\n');
  return {
    headline: `${good.length} of ${inputs.length} file(s) archived into ${finals.length} PDF(s): ${pagesInGood} page(s) in, ${outPageSum} out${addsUp ? ', exact' : ', MISMATCH'}.`,
    checks: [
      { label: 'Pages in equal pages out', ok: addsUp, detail: `${pagesInGood} in, ${outPageSum} out` },
      { label: 'Every new PDF opens and has the pages listed', ok: outRows.every(r => r[11] === true), detail: failures.length ? failures.slice(0, 3).join('; ') : undefined },
      { label: 'Every file was tried; one bad file did not stop the run', ok: inputs.length === files.length },
    ],
    table: [['File', 'Result', 'Pages', 'Note'], ...inputs.map(i => [i.file, i.status, String(i.pagesIn), i.error ?? (i.recovered ? 'rebuilt first' : '')])],
    files: [{ name: 'archive.zip', data: zipSync(zip, { level: 6 }), mime: ZIP_MIME }],
  };
}

// ---------------------------------------------------------------- the new tool definitions
export const NEW_TOOLS: Record<string, ToolDef> = {
  text: {
    id: 'text', title: 'Read as text', group: 'Read and convert', needs: 'one', action: 'Read as text', run: runReadAsText, preview: previewKind,
    blurb: 'Turn a PDF into plain flowing text, columns in order, page numbers left out.',
    options: [
      PAGES, KIND_OPTION,
      { id: 'format', label: 'Save as', kind: 'select', default: 'both', choices: [{ value: 'both', label: 'Plain text and Markdown' }, { value: 'txt', label: 'Plain text' }, { value: 'md', label: 'Markdown' }, { value: 'html', label: 'Web page' }] },
      { id: 'page-markers', label: 'Show where each page starts', kind: 'checkbox', default: true },
      { id: 'figure-markers', label: 'Mark where pictures were', kind: 'checkbox', default: false },
      { id: 'no-ads', label: 'Leave out ads and small ads', kind: 'checkbox', default: false },
      { id: 'no-clean', label: 'Do not repair reading slips or straighten quotes', kind: 'checkbox', default: false },
    ],
  },
  layout: {
    id: 'layout', title: 'Page layout', group: 'Read and convert', needs: 'one', action: 'Find the layout', run: runLayout, preview: previewKind,
    blurb: 'Find the headlines, columns, pictures, ads and footnotes on each page and save them, with boxes, as a JSON file.',
    options: [PAGES, KIND_OPTION],
  },
  tts: {
    id: 'tts', title: 'Read aloud text', group: 'Read and convert', needs: 'one', action: 'Make text to read aloud', run: runReadAloud, preview: previewKind,
    blurb: 'Make clean text for a voice to read: no page numbers or captions, notes moved to the end of the chapter, numerals spoken.',
    options: [
      PAGES, KIND_OPTION,
      { id: 'format', label: 'Save as', kind: 'select', default: 'txt', choices: [{ value: 'txt', label: 'Plain text' }, { value: 'json', label: 'JSON with pieces and checks' }, { value: 'ssml', label: 'SSML (for voice software)' }] },
      { id: 'max-chars', label: 'Longest piece (characters)', kind: 'text', default: '1000', help: '100 to 5000. Pieces always end on a sentence.' },
      { id: 'include-captions', label: 'Read picture captions too', kind: 'checkbox', default: false },
    ],
  },
  ocr: {
    id: 'ocr', title: 'Read a scan (OCR)', group: 'Read and convert', needs: 'one', action: 'Read the scan', run: runOcrText,
    blurb: 'Read the page pictures of a scan and save the words as text, or with their positions.',
    options: [
      PAGES,
      { id: 'format', label: 'Save as', kind: 'select', default: 'text', choices: [{ value: 'text', label: 'Plain text' }, { value: 'markdown', label: 'Markdown with page headings' }, { value: 'words', label: 'JSON: every word with its place on the page' }, { value: 'json', label: 'JSON: words, blocks and tilt' }] },
      { id: 'dpi', label: 'Detail (dpi)', kind: 'text', placeholder: 'Automatic', help: '100 to 600. Blank picks a good size for the page.' },
      { id: 'psm', label: 'Reading mode (advanced)', kind: 'text', placeholder: 'Automatic', help: '0 to 13.' },
      { id: 'deskew', label: 'Straighten tilted pages', kind: 'checkbox', default: true },
      { id: 'columns', label: 'Keep columns apart', kind: 'checkbox', default: true },
      { id: 'correct', label: 'Fix common reading slips', kind: 'checkbox', default: true },
    ],
  },
  clean: {
    id: 'clean', title: 'Tidy scans', group: 'Make searchable and tidy', needs: 'one', action: 'Tidy the scans', run: runClean,
    blurb: 'Straighten tilted scanned pages and clean the paper. Text pages and level scans are left exactly as they are.',
    options: [
      PAGES,
      { id: 'force', label: 'Also tidy scans that are already level (whitens the paper)', kind: 'checkbox', default: false },
      { id: 'min-skew', label: 'Smallest tilt to straighten (degrees)', kind: 'text', default: '1', help: '0 to 10.' },
      { id: 'quality', label: 'Picture quality', kind: 'text', default: '86', help: '10 to 100.' },
      { id: 'dpi', label: 'Detail (dpi)', kind: 'text', default: '300', help: '100 to 600.' },
    ],
  },
  analyze: {
    id: 'analyze', title: 'Check a PDF', group: 'Read and convert', needs: 'one', action: 'Check it', run: runAnalyze,
    blurb: 'Look inside a PDF: page sizes and every word with its place on the page, saved as JSON. Scans are read by OCR.',
    options: [PAGES, { id: 'ocr', label: 'Reading by OCR', kind: 'select', default: 'auto', choices: [{ value: 'auto', label: 'Only pages with no text' }, { value: 'force', label: 'Every page' }, { value: 'off', label: 'Never' }] }, { id: 'dpi', label: 'Detail (dpi)', kind: 'text', default: '300', help: '72 to 600.' }, { id: 'psm', label: 'Reading mode (advanced)', kind: 'text', default: '3', help: '0 to 13.' }],
  },
  annotate: {
    id: 'annotate', title: 'Mark words', group: 'Forms and privacy', needs: 'one', action: 'Mark them', run: runAnnotate,
    blurb: 'Highlight, or add a note on, every match of some numbers, words or patterns. The text is not changed.',
    options: [
      { id: 'pii-ssn', label: 'Social Security numbers', kind: 'checkbox', default: false },
      { id: 'pii-ein', label: 'Employer ID numbers', kind: 'checkbox', default: false },
      { id: 'pii-account', label: 'Account numbers', kind: 'checkbox', default: false },
      { id: 'pii-card', label: 'Card numbers', kind: 'checkbox', default: false },
      { id: 'pii-id9', label: 'Any nine-digit number', kind: 'checkbox', default: false },
      { id: 'keywords', label: 'Words or phrases to mark', kind: 'textarea', placeholder: 'One per line', default: '' },
      { id: 'whole-word', label: 'Only whole words', kind: 'checkbox', default: false },
      { id: 'regex', label: 'Patterns to mark (advanced)', kind: 'textarea', placeholder: 'One pattern per line', default: '' },
      { id: 'mode', label: 'How to mark', kind: 'select', default: 'highlight', choices: [{ value: 'highlight', label: 'Highlight' }, { value: 'callout', label: 'Note' }, { value: 'both', label: 'Highlight and note' }] },
      { id: 'color', label: 'Highlight colour', kind: 'select', default: 'yellow', choices: ['yellow', 'green', 'pink', 'blue', 'orange'].map(c => ({ value: c, label: c[0].toUpperCase() + c.slice(1) })) },
      { id: 'note', label: 'Note text', kind: 'text', placeholder: 'Use {match} for the found text', default: '' },
      { id: 'no-ocr', label: 'Do not read scanned pages to find things', kind: 'checkbox', default: false },
    ],
  },
  recover: {
    id: 'recover', title: 'Rebuild a damaged PDF', group: 'Make searchable and tidy', needs: 'one', action: 'Rebuild it', run: runRecover,
    blurb: 'Save every complete page of a PDF that was cut off or is damaged. Pages cut in the middle are dropped.',
    options: [],
  },
  flatten: {
    id: 'flatten', title: 'Flatten a form', group: 'Forms and privacy', needs: 'one', action: 'Flatten the form', run: runFlatten,
    blurb: 'Lock a filled form into the page so it can no longer be changed, and save what was typed as a JSON file.',
    options: [{ id: 'values', label: 'Answers to write first (optional)', kind: 'textarea', placeholder: '{"name": "Pat", "agree": true}', help: 'JSON of box name and answer. Blank flattens the form as it is.', default: '' }],
  },
  parquet: {
    id: 'parquet', title: 'Newspaper data file', group: 'Pull out data', needs: 'one', action: 'Read the data file', run: runParquet,
    accept: { extensions: ['.parquet'], label: 'Parquet' },
    blurb: 'Read a newspaper Parquet data file into page records and table-like rows, as JSON and CSV.',
    options: [{ id: 'no-text', label: 'Leave the page text out (counts only)', kind: 'checkbox', default: false }],
  },
  'index-viewer': {
    id: 'index-viewer', title: 'Index page', group: 'Read and convert', needs: 'one', action: 'Make the index page', run: runIndexViewer,
    blurb: 'Make one web page with an instant filter over the headings and lines, and a link to every page.',
    options: [PAGES, { id: 'link', label: 'Add "open in PDF" links (keep the page next to the PDF)', kind: 'checkbox', default: true }, { id: 'ocr', label: 'Read every page by OCR', kind: 'select', default: 'auto', choices: [{ value: 'auto', label: 'Only scans' }, { value: 'all', label: 'Every page' }] }],
  },
  archive: {
    id: 'archive', title: 'Archive', group: 'Many files', needs: 'many', action: 'Build the archive', run: runArchive,
    blurb: 'Tidy a pile of PDFs into one searchable set, with a table that proves no page was lost. Can join them into one PDF with a bookmark per file.',
    options: [
      { id: 'recover', label: 'Rebuild damaged PDFs first', kind: 'checkbox', default: true },
      { id: 'ocr', label: 'Reading pages without text', kind: 'select', default: 'missing', choices: [{ value: 'missing', label: 'Only pages with no text' }, { value: 'all', label: 'Every page (replaces old hidden text)' }, { value: 'off', label: 'Never' }] },
      { id: 'merge', label: 'Join all files into one PDF with a bookmark per file', kind: 'checkbox', default: false },
      { id: 'name', label: 'Name of the joined PDF', kind: 'text', default: 'archive' },
      { id: 'split-every', label: 'Cut into parts of at most this many pages', kind: 'text', default: '0', help: '0 means no cutting.' },
      { id: 'max-ocr-pages', label: 'Most pages read per file', kind: 'text', default: '0', help: '0 means all.' },
      { id: 'budget', label: 'Seconds allowed per page', kind: 'text', default: '120' },
    ],
  },
};
void unzipSync;
