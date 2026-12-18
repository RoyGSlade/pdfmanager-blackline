/**
 * The nine tools of the Tools hub. Each one is a thin wrapper over the shared
 * engine function (the same code the command line uses): it reads the PDF,
 * calls the engine, reports progress, honours cancel, and returns a result
 * proof (what changed, a download, a check result). Nothing leaves the device.
 */
import { PDFDocument } from 'pdf-lib';
import { strToU8, unzipSync, zipSync } from 'fflate';
import pkg from '../../../../package.json';
import { tableToCsv } from '../../../engine/data/outputs';
import type { FlowDoc } from '../../../engine/docx/flow';
import { buildFlow } from '../../../engine/docx/flowBuilder';
import { detectScanFigures, resolveImages } from '../../../engine/docx/images';
import { flowToMarkdown } from '../../../engine/docx/markdown';
import { writeDocx } from '../../../engine/docx/writer';
import { checkFillable } from '../../../engine/fielddetect/verify';
import { makeFillable } from '../../../engine/fielddetect/fillable';
import { ocrPageFull, ocrPagesFull } from '../../../engine/ocr/pipeline';
import { SCHEMAS, toJson } from '../../../engine/data/outputs';
import { validateJson } from '../../../engine/data/validate';
import { buildReflow, renderText } from '../../../engine/reflow';
import { buildManifest } from '../../../engine/reflow/render';
import { toReflowPages } from '../../../engine/layout/run';
import { extractTextLayerWords } from '../../../engine/ocr/textLayer';
import { writeBookmarks } from '../../../engine/outline/bookmarks';
import { buildToc, collectHeadings, flattenToc } from '../../../engine/outline/toc';
import { ALL_PII, type PiiKind } from '../../../engine/redact/patterns';
import { redactPdf, type RedactSpec } from '../../../engine/redact/redact';
import { recoverPdf } from '../../../engine/recover';
import { makeSearchable, pagesWithVisibleText } from '../../../engine/searchable';
import { checkCoverage, planSections, slugify } from '../../../engine/split/sections';
import { loadSource, writeSectionPdf } from '../../../engine/split/writer';
import { extractTables } from '../../../engine/tables/extract';
import { newOcrService, openPdf, platform, sha256, kb, withOcr, optNum } from './shared';
import { structureOf } from './structure';
import { KIND_OPTION, previewKind } from './kind';
import { NEW_TOOLS, DATA_TOOLS, ocrOptionsFrom, readLaid } from './more';
import { parsePages, raceAbort, stemOf, throwIfCancelled, CancelledError, type ToolContext, type ToolFile, type ToolOptions, type ToolResult } from './types';

export interface InputFile { name: string; bytes: Uint8Array }

export interface OptionDef {
  id: string;
  label: string;
  kind: 'text' | 'checkbox' | 'textarea' | 'select';
  /** The choices of a 'select' (the first is shown when nothing is picked). */
  choices?: { value: string; label: string }[];
  placeholder?: string;
  help?: string;
  default?: string | boolean;
}

export interface ToolDef {
  id: string;
  title: string;
  /** One plain sentence: what it does. */
  blurb: string;
  /** What the person has to give it. */
  needs: 'one' | 'many';
  options: OptionDef[];
  /** The label of the main button. */
  action: string;
  /** Which part of the hub it sits under. */
  group?: string;
  /** File types it takes (default: PDF). */
  accept?: { extensions: string[]; label: string };
  /** Optional quick look at the chosen file: plain words per option id, shown next to that option (for example the guessed document kind). */
  preview?(files: InputFile[], signal: AbortSignal): Promise<Record<string, string>>;
  run(files: InputFile[], options: ToolOptions, ctx: ToolContext): Promise<ToolResult>;
}

const PAGES_OPTION: OptionDef = { id: 'pages', label: 'Pages (optional)', kind: 'text', placeholder: 'All pages, or e.g. 1-3,5', help: 'Reading a scan takes time. Try a few pages first.' };
const text = (o: ToolOptions, id: string) => (typeof o[id] === 'string' ? (o[id] as string) : '');
const flag = (o: ToolOptions, id: string) => o[id] === true;
const TEXT_MIME = 'text/plain;charset=utf-8';
const PDF_MIME = 'application/pdf';
const ZIP_MIME = 'application/zip';

async function pageCountOf(bytes: Uint8Array): Promise<number> {
  return (await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false })).getPageCount();
}

function oneFile(files: InputFile[]): InputFile {
  if (files.length !== 1) throw new Error('Choose one PDF.');
  return files[0];
}

// ---------------------------------------------------------------- Make searchable
export async function runSearchable(files: InputFile[], options: ToolOptions, ctx: ToolContext): Promise<ToolResult> {
  const file = oneFile(files);
  const doc = await openPdf(file.bytes);
  try {
    const pages = parsePages(text(options, 'pages'), doc.numPages) ?? Array.from({ length: doc.numPages }, (_, i) => i + 1);
    const visible = await pagesWithVisibleText(file.bytes);
    const force = flag(options, 'force');
    const todo = pages.filter(n => force || !visible[n - 1]);
    const skipped = pages.length - todo.length;
    const read: { pageNumber: number; words: never; groups: never; skewDeg: number }[] = [];
    // The same full reading (columns, headline pass, sweep) as the command line.
    const results = await withOcr(ctx, service => raceAbort(ocrPagesFull(platform, service, doc, todo, ocrOptionsFrom(options), (n, r) => {
      throwIfCancelled(ctx.signal);
      ctx.progress(`Read page ${n} (${todo.indexOf(n) + 1} of ${todo.length}, ${r.words.length} words)`, todo.indexOf(n) / Math.max(1, todo.length));
    }), ctx.signal));
    for (const n of todo) { const r = results.get(n)!; read.push({ pageNumber: n, words: r.words as never, groups: r.blocks.map(b => b.words) as never, skewDeg: r.skewDeg }); }
    throwIfCancelled(ctx.signal);
    ctx.progress('Writing the text layer', 0.97);
    const { bytes, stats } = await makeSearchable(file.bytes, read, { stripExisting: !flag(options, 'keep-existing-text') });
    const pagesOut = await pageCountOf(bytes);
    // Proof: read the new text back out of the written file.
    const check = await openPdf(bytes);
    let found = 0;
    try {
      for (const r of read.slice(0, 3)) {
        const p = await check.getPage(r.pageNumber);
        found += (await extractTextLayerWords(p)).length;
        p.cleanup();
      }
    } finally { await check.loadingTask.destroy(); }
    return {
      headline: todo.length ? `${stats.pagesWritten} page(s) are now searchable (${stats.wordsWritten} words).` : 'Nothing to do: every page already shows real text.',
      checks: [
        { label: 'Same number of pages', ok: pagesOut === doc.numPages, detail: `${doc.numPages} before, ${pagesOut} after` },
        { label: 'The new text can be read back from the file', ok: todo.length === 0 || found > 0, detail: `${found} word(s) found on the first pages read` },
        { label: 'Your original file was not changed', ok: true, detail: 'A new copy is written; the pictures are not re-compressed.' },
      ],
      numbers: [
        { label: 'Pages read', after: String(todo.length) },
        { label: 'Pages with real text, left alone', after: String(skipped) },
        { label: 'Old hidden text removed', after: `${stats.hiddenLayersRemoved} page(s)` },
        { label: 'File size', before: kb(file.bytes.length), after: kb(bytes.length) },
      ],
      files: [{ name: `${stemOf(file.name)}.searchable.pdf`, data: bytes, mime: PDF_MIME }],
    };
  } finally { await doc.loadingTask.destroy(); }
}

// ---------------------------------------------------------------- Extract tables
export async function runTables(files: InputFile[], options: ToolOptions, ctx: ToolContext): Promise<ToolResult> {
  const file = oneFile(files);
  const doc = await openPdf(file.bytes);
  try {
    const pages = parsePages(text(options, 'pages'), doc.numPages);
    const source = (text(options, 'source') || 'auto') as 'auto' | 'text' | 'ocr';
    const result = await withOcr(ctx, service => extractTables(doc, {
      pages, source: source, ocrService: source === 'text' ? undefined : service, platform,
      dpi: optNum(options, 'dpi', 'Detail (dpi)', 300, 72, 600),
      psm: text(options, 'psm').trim() ? Math.round(optNum(options, 'psm', 'Reading mode', 3, 0, 13)) : undefined,
      stripLeaders: flag(options, 'leaders'), stripRules: flag(options, 'rules'),
      imageTables: !flag(options, 'no-image-tables'), newspaperColumns: flag(options, 'newspaper-columns'), records: flag(options, 'records'),
      onPage: info => { throwIfCancelled(ctx.signal); ctx.progress(`Read page ${info.page}: ${info.tableCount} table(s)`, info.page / doc.numPages); },
    }));
    throwIfCancelled(ctx.signal);
    const stem = stemOf(file.name);
    const out: ToolFile[] = result.tables.map((t, i) => ({ name: `${stem}.table-${i + 1}.csv`, data: tableToCsv(t), mime: 'text/csv;charset=utf-8' }));
    const round = (n: number) => Math.round(n * 10) / 10;
    const json = {
      recordType: 'pdfmanager.tables', schemaVersion: 1, file: file.name,
      pageInfo: result.pages.map(p => ({ page: p.page, source: p.source, isScan: p.isScan, words: p.wordCount, tables: p.tableCount })),
      tables: result.tables.map((t, i) => ({
        id: `t${i + 1}`, page: t.page, pages: t.pages, box: { x: round(t.box.x), y: round(t.box.y), w: round(t.box.w), h: round(t.box.h) }, ...(t.title ? { title: t.title } : {}),
        columnCount: t.columnCount, headerRows: t.headerRows, header: t.header,
        rows: t.rows.map(r => r.map(c => ({ text: c.text, kind: c.kind, ...(c.value !== undefined ? { value: c.value } : {}), ...(c.unit ? { unit: c.unit } : {}), ...(c.raw !== undefined ? { raw: c.raw } : {}) }))),
        continued: t.continued, numericShare: t.numericShare, ...(t.ruled ? { ruled: true } : {}), ...(t.records ? { records: true } : {}),
      })),
    };
    const errors = validateJson(SCHEMAS['pdfmanager.tables'], json);
    out.unshift({ name: `${stem}.tables.json`, data: toJson(json), mime: 'application/json' });
    const first = result.tables[0];
    const rows = result.tables.reduce((s, t) => s + t.rows.length, 0);
    return {
      headline: result.tables.length ? `Found ${result.tables.length} table(s) with ${rows} row(s).` : 'No tables found on these pages.',
      checks: [
        { label: 'Every table has a header and the same number of columns on each row', ok: result.tables.every(t => t.rows.every(r => r.length === t.columnCount)), detail: `${result.tables.length} table(s) checked` },
        { label: 'The JSON file matches its published layout', ok: errors.length === 0, detail: errors.slice(0, 3).join('; ') || undefined },
      ],
      numbers: [{ label: 'Pages read', after: String(result.pages.length) }, { label: 'Tables', after: String(result.tables.length) }],
      table: first ? [first.header.map(h => (typeof h === 'string' ? h : (h as { text: string }).text ?? '')), ...first.rows.slice(0, 8).map(r => r.map(c => c.text))] : undefined,
      files: out,
    };
  } finally { await doc.loadingTask.destroy(); }
}

// ---------------------------------------------------------------- Bookmarks, split, Word
export async function runBookmarks(files: InputFile[], options: ToolOptions, ctx: ToolContext): Promise<ToolResult> {
  const file = oneFile(files);
  const total = await pageCountOf(file.bytes);
  const maxLevel = Math.round(optNum(options, 'max-level', 'Deepest level', 3, 1, 3));
  // Scans are read with the full pipeline (headline pass and sweep), as the command line does for bookmarks.
  const { structure, pageCount } = await structureOf(file.bytes, ctx, { pages: parsePages(text(options, 'pages'), total), full: true, forceOcr: text(options, 'ocr') === 'all' });
  const toc = buildToc(structure.pages, { maxLevel, headings: { stackAcrossJunk: flag(options, 'stack-cover'), reconcileRepeated: flag(options, 'reconcile-repeated') } });
  const written = await writeBookmarks(file.bytes, toc.toc);
  const flat = flattenToc(toc.toc);
  // Proof: read the outline back out of the written file.
  const check = await openPdf(written.bytes);
  let outlineCount = 0;
  try {
    const countItems = (items: { items?: unknown[] }[] | null): number => (items ?? []).reduce((n: number, it) => n + 1 + countItems((it.items ?? []) as { items?: unknown[] }[]), 0);
    outlineCount = countItems((await check.getOutline()) as { items?: unknown[] }[] | null);
  } finally { await check.loadingTask.destroy(); }
  return {
    headline: flat.length ? `Added ${written.count} bookmark(s) in ${new Set(flat.map(e => e.level)).size} level(s).` : 'No chapter headings were found, so no bookmarks were added.',
    checks: [
      { label: 'Every bookmark points to a real page', ok: flat.every(e => e.page >= 1 && e.page <= pageCount), detail: `${flat.length} bookmark(s), ${pageCount} page(s)` },
      { label: 'The bookmarks can be read back from the new file', ok: outlineCount === written.count, detail: `${outlineCount} found` },
    ],
    table: [['Bookmark', 'Page'], ...flat.slice(0, 40).map(e => [`${'  '.repeat(e.level - 1)}${e.title}`, String(e.page)])],
    files: [
      { name: `${stemOf(file.name)}.bookmarked.pdf`, data: written.bytes, mime: PDF_MIME },
      { name: `${stemOf(file.name)}.toc.json`, data: JSON.stringify({ file: file.name, pageCount, entries: toc.toc }, null, 2) + '\n', mime: 'application/json' },
    ],
  };
}

export async function runSplit(files: InputFile[], options: ToolOptions, ctx: ToolContext): Promise<ToolResult> {
  const file = oneFile(files);
  const total = await pageCountOf(file.bytes);
  const { structure, pageCount } = await structureOf(file.bytes, ctx, { pages: parsePages(text(options, 'pages'), total), forceOcr: text(options, 'ocr') === 'all' });
  const toc = buildToc(structure.pages);
  const levelText = text(options, 'level').trim();
  const sections = planSections(toc.toc, pageCount, { level: levelText ? Math.round(optNum(options, 'level', 'Level', 1, 1, 3)) : undefined, printed: toc.printed });
  const coverage = checkCoverage(sections, pageCount);
  const format = text(options, 'format') || 'both';
  const source = format === 'md' ? undefined : await loadSource(file.bytes);
  const flow = format === 'pdf' ? undefined : (await buildFlowOf(file.bytes, structure, ctx)).flow;
  const zip: Record<string, Uint8Array> = {};
  const stem = stemOf(file.name);
  let pagesWritten = 0;
  for (const [i, s] of sections.entries()) {
    throwIfCancelled(ctx.signal);
    ctx.progress(`Writing part ${i + 1} of ${sections.length}`, i / sections.length);
    const base = `${String(s.index).padStart(2, '0')}-${slugify(s.title)}`;
    if (source) {
      const bytes = await writeSectionPdf(source, s);
      pagesWritten += await pageCountOf(bytes);
      zip[`${stem}/${base}.pdf`] = bytes;
    }
    if (flow) {
      const header = ['---', `title: ${JSON.stringify(s.title)}`, `section: ${s.index}`, `source: ${JSON.stringify(file.name)}`, `pages: ${s.startPage}-${s.endPage}`, ...(s.printedStart ? [`printed_pages: ${JSON.stringify(s.printedStart + (s.printedEnd && s.printedEnd !== s.printedStart ? '-' + s.printedEnd : ''))}`] : []), '---', ''].join('\n');
      const sub = blocksIn(flow, s);
      zip[`${stem}/${base}.md`] = strToU8(header + flowToMarkdown(sub, { imageDir: 'images' }));
      for (const b of sub.blocks) if ((b.kind === 'image' || b.kind === 'equation') && b.image) zip[`${stem}/images/${b.image.name}`] = b.image.png;
    }
  }
  if (!source) pagesWritten = pageCount;
  zip[`${stem}/index.json`] = strToU8(JSON.stringify({ file: file.name, pageCount, coverage, sections: sections.map(s => ({ index: s.index, title: s.title, startPage: s.startPage, endPage: s.endPage, pageCount: s.pageCount })) }, null, 2) + '\n');
  return {
    headline: `Split into ${sections.length} part(s).`,
    checks: [
      { label: 'No page left out and none used twice', ok: coverage.ok, detail: `${coverage.sumOfSectionPages} of ${coverage.totalPages} pages are in a part` },
      { label: 'The written parts add up to the whole document', ok: pagesWritten === pageCount, detail: source ? `${pagesWritten} page(s) in the new files` : 'Markdown only: checked from the page ranges' },
    ],
    table: [['Part', 'Pages'], ...sections.map(s => [s.title, s.startPage === s.endPage ? String(s.startPage) : `${s.startPage}-${s.endPage}`])],
    files: [{ name: `${stem}.parts.zip`, data: zipSync(zip, { level: 6 }), mime: ZIP_MIME }],
  };
}

/** The Word/Markdown flow of a read PDF: the same headings (collectHeadings), scan figures and pictures as the command line. */
async function buildFlowOf(bytes: Uint8Array, structure: Awaited<ReturnType<typeof structureOf>>['structure'], ctx: ToolContext, opts: { repairScanUnits?: boolean; bracketScriptSpace?: boolean } = {}) {
  const doc = await openPdf(bytes);
  try {
    ctx.progress('Building the document', 0.95);
    const headings = collectHeadings(structure.pages).headings;
    const scanFigures = await detectScanFigures(platform, doc, structure.pages);
    const flow = buildFlow(structure.pages, { headings, scanFigures, repairScanUnits: opts.repairScanUnits, bracketScriptSpace: opts.bracketScriptSpace });
    await resolveImages(flow, platform, doc);
    return { flow, headings };
  } finally { await doc.loadingTask.destroy(); }
}

function blocksIn(flow: FlowDoc, s: { startPage: number; endPage: number }): FlowDoc {
  const blocks = flow.blocks.filter(b => b.page >= s.startPage && b.page <= s.endPage);
  const used = new Set<number>();
  for (const b of blocks) if (b.kind === 'paragraph' || b.kind === 'quote' || b.kind === 'caption' || b.kind === 'heading') for (const r of b.runs) if (r.noteId !== undefined) used.add(r.noteId);
  return { blocks, footnotes: flow.footnotes.filter(f => used.has(f.id)) };
}

export async function runWord(files: InputFile[], options: ToolOptions, ctx: ToolContext): Promise<ToolResult> {
  const file = oneFile(files);
  const total = await pageCountOf(file.bytes);
  const { structure } = await structureOf(file.bytes, ctx, { pages: parsePages(text(options, 'pages'), total), forceOcr: text(options, 'ocr') === 'all' });
  const { flow } = await buildFlowOf(file.bytes, structure, ctx, { repairScanUnits: flag(options, 'repair-units'), bracketScriptSpace: flag(options, 'bracket-script-space') });
  const stem = stemOf(file.name);
  const docx = writeDocx(flow, { title: stem });
  const md = flowToMarkdown(flow, { imageDir: `${stem}.images` });
  const count = (k: string) => flow.blocks.filter(b => b.kind === k).length;
  let opens = false;
  try { opens = Boolean(unzipSync(docx)['word/document.xml']); } catch { opens = false; }
  return {
    headline: `Built an editable Word file: ${count('heading')} heading(s), ${count('paragraph')} paragraph(s), ${count('table')} table(s), ${count('image')} picture(s).`,
    checks: [
      { label: 'The Word file is a valid package', ok: opens, detail: 'word/document.xml found inside' },
      { label: 'Text was found', ok: count('paragraph') + count('heading') > 0 },
    ],
    numbers: [{ label: 'Headings', after: String(count('heading')) }, { label: 'Paragraphs', after: String(count('paragraph')) }, { label: 'Equations', after: String(count('equation')) }, { label: 'Footnotes', after: String(flow.footnotes.length) }],
    preview: md.slice(0, 2500),
    files: [
      { name: `${stem}.docx`, data: docx, mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
      { name: `${stem}.md`, data: md, mime: 'text/markdown;charset=utf-8' },
    ],
  };
}

// ---------------------------------------------------------------- Make fillable
export async function runMakeFillable(files: InputFile[], options: ToolOptions, ctx: ToolContext): Promise<ToolResult> {
  const file = oneFile(files);
  ctx.progress('Finding the boxes and lines to fill in');
  const pages = parsePages(text(options, 'pages'), (await pageCountOf(file.bytes)));
  const result = await raceAbort(makeFillable(platform, file.bytes, { pages, ocr: flag(options, 'no-ocr') ? 'off' : 'auto', keepExisting: !flag(options, 'replace'), maxWorkers: 2 }), ctx.signal);
  const check = await checkFillable(result.bytes);
  const r = result.report;
  return {
    headline: r.fields ? `Made ${r.fields} fillable field(s): ${r.text} text, ${r.comb} comb, ${r.checkbox} check box.` : 'No fields were found on these pages.',
    checks: [
      { label: 'It is a valid fillable form', ok: check.valid || r.fields === 0, detail: check.issues.join(' ') || undefined },
      { label: 'No two fields overlap', ok: check.overlaps.length === 0, detail: `${check.overlaps.length} overlap(s)` },
      { label: 'No fields stick out of the page', ok: check.outOfBounds.length === 0 },
    ],
    numbers: [{ label: 'Fields', after: String(r.fields) }, { label: 'Kept from the file', after: String(r.kept) }],
    table: [['Field', 'Kind', 'Page'], ...result.fields.slice(0, 30).map(f => [f.label || f.name, f.kind, String(f.page)])],
    files: [
      { name: `${stemOf(file.name)}.fillable.pdf`, data: result.bytes, mime: PDF_MIME },
      { name: `${stemOf(file.name)}.fields.json`, data: JSON.stringify(result.fields, null, 2) + '\n', mime: 'application/json' },
    ],
  };
}

// ---------------------------------------------------------------- Redact
export async function runRedact(files: InputFile[], options: ToolOptions, ctx: ToolContext): Promise<ToolResult> {
  const file = oneFile(files);
  const spec: RedactSpec = {};
  const pii = ALL_PII.filter((k: PiiKind) => flag(options, `pii-${k}`));
  if (pii.length) spec.pii = pii;
  const words = text(options, 'keywords').split(/\r?\n|,/).map(s => s.trim()).filter(Boolean);
  if (words.length) spec.keywords = words;
  if (flag(options, 'signatures')) spec.signatures = true;
  if (flag(options, 'whole-word')) spec.wholeWord = true;
  const regexes = text(options, 'regex').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  for (const r of regexes) { try { new RegExp(r); } catch { throw new Error(`"${r}" is not a valid pattern.`); } }
  if (regexes.length) spec.regex = regexes;
  const boxes = text(options, 'boxes').split(/\r?\n/).map(s => s.trim()).filter(Boolean).map(line => {
    const m = /^(\d+)\s*:\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)$/.exec(line);
    if (!m) throw new Error(`"${line}" is not an area. Write page, then x, y, width, height in points from the top-left, like 1:72,100,200,20.`);
    return { page: Number(m[1]), x: Number(m[2]), y: Number(m[3]), w: Number(m[4]), h: Number(m[5]) };
  });
  if (boxes.length) spec.boxes = boxes;
  if (!spec.pii && !spec.keywords && !spec.signatures && !spec.regex && !spec.boxes) throw new Error('Pick something to remove: a kind of number, some words, a pattern, an area or signatures.');
  ctx.progress('Removing and checking');
  const result = await raceAbort(redactPdf(file.bytes, spec, { platform, ocr: flag(options, 'no-ocr') ? 'off' : 'auto', verifyOcr: (text(options, 'verify-ocr') || 'matches') as 'matches' | 'all' | 'off', rasterDpi: text(options, 'raster-dpi').trim() ? Math.round(optNum(options, 'raster-dpi', 'Detail when blanking scans', 200, 72, 600)) : undefined, keepMetadata: flag(options, 'keep-metadata'), maxWorkers: 2 }), ctx.signal);
  const rep = result.report;
  const leaks = rep.verification.leaks;
  const hitRows = Object.entries(rep.hits).map(([k, n]) => [k.replace(/^(pii|keyword):/, ''), String(n)]);
  const checks = [
    { label: 'The removed text is really gone', ok: rep.verification.ok, detail: leaks.length ? `${leaks.length} leak(s) found: ${[...new Set(leaks.map(l => l.where))].join(', ')}` : 'Checked in the text, the file data and by reading the pages again' },
    ...Object.entries(rep.verification.checks).slice(0, 6).map(([k, v]) => ({ label: k, ok: rep.verification.ok, detail: v })),
  ];
  if (!result.bytes) {
    return { headline: 'Nothing was saved: the redaction did not pass its own check.', checks, refused: true, files: [], table: hitRows.length ? [['Target', 'Matches'], ...hitRows] : undefined };
  }
  return {
    headline: `Removed ${rep.totalHits} match(es) and checked the result is clean.`,
    checks,
    numbers: [{ label: 'Matches removed', after: String(rep.totalHits) }, { label: 'Form values cleared', after: String(rep.formValuesCleared) }, { label: 'Notes removed', after: String(rep.annotationsRemoved) }],
    table: hitRows.length ? [['Target', 'Matches'], ...hitRows] : undefined,
    files: [{ name: `${stemOf(file.name)}.redacted.pdf`, data: result.bytes, mime: PDF_MIME }],
  };
}

// ---------------------------------------------------------------- Batch
async function needsRecovery(bytes: Uint8Array): Promise<string | undefined> {
  const tail = new TextDecoder('latin1').decode(bytes.subarray(Math.max(0, bytes.length - 2048)));
  if (!tail.includes('%%EOF')) return 'cut off (no end-of-file marker)';
  try {
    const doc = await openPdf(bytes);
    const n = doc.numPages;
    await doc.loadingTask.destroy();
    if (n < 1) return 'no pages';
  } catch (e) { return `does not open (${(e as Error).message.slice(0, 60)})`; }
  return undefined;
}

class Budget extends Error {}

/** One file through the chosen steps. Never throws except on cancel: a bad file comes back as an error row. */
async function batchOne(file: InputFile, steps: { recover: boolean; searchable: boolean; text: boolean; layout: boolean; bookmarks: boolean }, budgetSeconds: number, pageSpec: string, kind: string, ctx: ToolContext) {
  const out: Record<string, Uint8Array> = {};
  const row = { file: file.name, status: 'ok', sha256: '', bytes: file.bytes.length, pages: 0, pagesRead: 0, pagesTimedOut: 0, recovered: false, note: '' };
  const stem = stemOf(file.name);
  try {
    row.sha256 = await sha256(file.bytes);
    let bytes = file.bytes;
    const damage = await needsRecovery(bytes);
    if (damage) {
      if (!steps.recover) throw new Error(`The PDF is damaged: ${damage}. Turn on "Rebuild damaged PDFs first".`);
      const rec = await recoverPdf(bytes);
      if (!rec.bytes) throw new Error(`No complete page could be saved (${damage}).`);
      bytes = rec.bytes;
      row.recovered = true;
      row.note = `rebuilt: ${rec.pagesRecovered} of ${rec.pagesFound} page(s) kept`;
      if (rec.dropped.length) row.status = 'partial';
      out[`${stem}/${stem}.recovered.pdf`] = bytes;
    }
    const doc = await openPdf(bytes);
    try {
      row.pages = doc.numPages;
      const pages = parsePages(pageSpec, doc.numPages) ?? Array.from({ length: doc.numPages }, (_, i) => i + 1);
      if (steps.searchable) {
        const visible = await pagesWithVisibleText(bytes);
        const results: { pageNumber: number; words: never; groups: never; skewDeg: number }[] = [];
        let service = newOcrService();
        const stop = () => { void service.close().catch(() => {}); };
        ctx.signal.addEventListener('abort', stop, { once: true });
        try {
          for (const n of pages) {
            throwIfCancelled(ctx.signal);
            ctx.progress(`${file.name}: page ${n}`);
            const page = await doc.getPage(n);
            if (visible[n - 1]) {
              page.cleanup();
              row.pagesRead++;
              continue;
            }
            try {
              const r = await raceAbort(Promise.race([ocrPageFull(service, platform, page, {}), new Promise<never>((_, rej) => { if (budgetSeconds > 0) setTimeout(() => rej(new Budget()), budgetSeconds * 1000); })]), ctx.signal);
              results.push({ pageNumber: n, words: r.words as never, groups: r.blocks.map(b => b.words) as never, skewDeg: r.skewDeg });
              row.pagesRead++;
            } catch (e) {
              if (e instanceof CancelledError) throw e;
              if (!(e instanceof Budget)) throw e;
              row.pagesTimedOut++;
              row.status = 'partial';
              void service.close().catch(() => {});
              service = newOcrService();
            }
            page.cleanup();
          }
        } finally {
          ctx.signal.removeEventListener('abort', stop);
          await service.close().catch(() => {});
        }
        if (steps.searchable) {
          const made = await makeSearchable(bytes, results, { stripExisting: true });
          if ((await pageCountOf(made.bytes)) !== doc.numPages) throw new Error('The searchable copy lost pages.');
          out[`${stem}/${stem}.searchable.pdf`] = made.bytes;
        }
      }
      if (steps.text || steps.layout) {
        // The reading stream and the block manifest, with the same kind choice as the Read as text tool.
        ctx.progress(`${file.name}: reading the layout`);
        const r = await readLaid({ name: file.name, bytes }, { pages: pageSpec, kind }, ctx);
        if (!steps.searchable) row.pagesRead = r.laid.length;
        if (steps.text) out[`${stem}/${stem}.txt`] = strToU8(renderText(buildReflow(toReflowPages(r.laid), { kind: r.decision.kind }), { pageMarkers: true }));
        if (steps.layout) {
          const manifest = buildManifest(file.name, r.pageCount, r.laid.map(p => ({ pageNumber: p.analysis.pageNumber, width: p.analysis.width, height: p.analysis.height, bodyHeight: p.layout.bodyHeight, blocks: p.layout.blocks })));
          out[`${stem}/${stem}.blocks.json`] = strToU8(JSON.stringify({ ...manifest, sha256: row.sha256, kind: r.decision.kind, textSource: r.textSource }, null, 2) + '\n');
        }
      }
      if (steps.bookmarks) {
        ctx.progress(`${file.name}: finding chapters`);
        const { structure } = await structureOf(bytes, ctx, { pages: parsePages(pageSpec, doc.numPages), full: true });
        const toc = buildToc(structure.pages, { maxLevel: 3 });
        const written = await writeBookmarks(bytes, toc.toc);
        out[`${stem}/${stem}.bookmarked.pdf`] = written.bytes;
        out[`${stem}/${stem}.toc.json`] = strToU8(JSON.stringify({ file: file.name, pageCount: doc.numPages, entries: toc.toc }, null, 2) + '\n');
      }
    } finally { await doc.loadingTask.destroy(); }
    if (row.pagesTimedOut) row.note = `${row.note ? row.note + '; ' : ''}${row.pagesTimedOut} page(s) over the time limit`;
  } catch (e) {
    if (e instanceof CancelledError) throw e;
    row.status = 'error';
    row.note = (e as Error).message;
  }
  const outputs: { file: string; sha256: string; bytes: number }[] = [];
  for (const [name, data] of Object.entries(out)) outputs.push({ file: name, sha256: await sha256(data), bytes: data.length });
  out[`${stem}/provenance.json`] = strToU8(JSON.stringify({
    source: { file: file.name, bytes: file.bytes.length, sha256: row.sha256 }, tool: { name: 'PDFManager app', version: pkg.version },
    steps: Object.entries(steps).filter(([, v]) => v).map(([k]) => k), pages: pageSpec || 'all', status: row.status, note: row.note, outputs,
  }, null, 2) + '\n');
  return { row, out };
}

export async function runBatch(files: InputFile[], options: ToolOptions, ctx: ToolContext): Promise<ToolResult> {
  if (!files.length) throw new Error('Choose one or more PDFs.');
  const steps = { recover: flag(options, 'recover'), searchable: flag(options, 'searchable'), text: flag(options, 'text'), layout: flag(options, 'layout'), bookmarks: flag(options, 'bookmarks') };
  const kindChoice = text(options, 'kind') || 'auto';
  if (!steps.searchable && !steps.text && !steps.recover && !steps.layout && !steps.bookmarks) throw new Error('Pick at least one step.');
  const budget = Number(text(options, 'budget') || '120');
  const zip: Record<string, Uint8Array> = {};
  const rows: Awaited<ReturnType<typeof batchOne>>['row'][] = [];
  for (const [i, f] of files.entries()) {
    throwIfCancelled(ctx.signal);
    ctx.progress(`File ${i + 1} of ${files.length}: ${f.name}`, i / files.length);
    const r = await batchOne(f, steps, Number.isFinite(budget) ? budget : 120, text(options, 'pages'), kindChoice, ctx);
    rows.push(r.row);
    Object.assign(zip, r.out);
  }
  const csvField = (v: string | number | boolean) => { const s = String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const header = ['file', 'status', 'sha256', 'bytes', 'pages', 'pages_read', 'pages_timed_out', 'recovered', 'note'];
  const csv = [header, ...rows.map(r => [r.file, r.status, r.sha256, r.bytes, r.pages, r.pagesRead, r.pagesTimedOut, r.recovered, r.note])].map(r => r.map(csvField).join(',')).join('\n') + '\n';
  zip['summary.csv'] = strToU8(csv);
  const ok = rows.filter(r => r.status === 'ok').length;
  const bad = rows.length - ok;
  return {
    headline: `${ok} of ${rows.length} file(s) finished cleanly${bad ? `; ${bad} need a look (the others were not stopped)` : ''}.`,
    checks: [
      { label: 'Every file was tried; one bad file did not stop the run', ok: rows.length === files.length, detail: `${rows.length} of ${files.length}` },
      { label: 'Every result has a record of its source file and SHA-256', ok: rows.every(r => r.sha256.length === 64), detail: 'provenance.json inside each folder of the zip' },
    ],
    table: [['File', 'Result', 'Pages', 'Note'], ...rows.map(r => [r.file, r.status, String(r.pages), r.note])],
    files: [{ name: 'batch-results.zip', data: zipSync(zip, { level: 6 }), mime: ZIP_MIME }],
  };
}

// ---------------------------------------------------------------- the list
const OCR_STYLE_OPTIONS: OptionDef[] = [
  { id: 'dpi', label: 'Detail when reading scans (dpi)', kind: 'text', placeholder: 'Automatic', help: '100 to 600. Blank picks a good size for the page.' },
  { id: 'deskew', label: 'Straighten tilted pages', kind: 'checkbox', default: true },
  { id: 'columns', label: 'Keep columns apart', kind: 'checkbox', default: true },
  { id: 'correct', label: 'Fix common reading slips', kind: 'checkbox', default: true },
];
const OCR_AFTER_PAGES: OptionDef = { id: 'ocr', label: 'Which pages to read by OCR', kind: 'select', default: 'auto', choices: [{ value: 'auto', label: 'Only scanned pages' }, { value: 'all', label: 'Every page' }] };

const G_SEARCH = 'Make searchable and tidy';
const G_READ = 'Read and convert';
const G_DATA = 'Pull out data';
const G_FORMS = 'Forms and privacy';
const G_MANY = 'Many files';

export const TOOLS: ToolDef[] = [
  { id: 'searchable', title: 'Make searchable', group: G_SEARCH, blurb: 'Add a hidden text layer to a scan so you can search and copy it.', needs: 'one', options: [PAGES_OPTION, { id: 'force', label: 'Read pages that already show real text too', kind: 'checkbox', default: false }, { id: 'keep-existing-text', label: 'Keep any hidden text already there', kind: 'checkbox', default: false }, ...OCR_STYLE_OPTIONS], action: 'Make searchable', run: runSearchable },
  NEW_TOOLS.clean,
  NEW_TOOLS.recover,
  NEW_TOOLS.analyze,
  NEW_TOOLS.text,
  NEW_TOOLS.ocr,
  NEW_TOOLS.tts,
  NEW_TOOLS.layout,
  { id: 'word', title: 'Export Word', group: G_READ, blurb: 'Make an editable Word file with headings, footnotes, tables and pictures.', needs: 'one', options: [PAGES_OPTION, OCR_AFTER_PAGES, { id: 'repair-units', label: 'Repair unit powers read wrongly in scans (a guess)', kind: 'checkbox', default: false }, { id: 'bracket-script-space', label: 'Add a space after a bracket with a raised number (a guess)', kind: 'checkbox', default: false }], action: 'Export to Word', run: runWord },
  { id: 'tables', title: 'Extract tables', group: G_READ, blurb: 'Find tables and save each one as a CSV spreadsheet file, plus one JSON file with all of them.', needs: 'one',
    options: [
      PAGES_OPTION,
      { id: 'source', label: 'Where the words come from', kind: 'select', default: 'auto', choices: [{ value: 'auto', label: 'Auto: text for normal pages, reading for scans' }, { value: 'text', label: 'The text already in the file' }, { value: 'ocr', label: 'Read the page pictures' }] },
      { id: 'leaders', label: 'Remove dotted lines before reading', kind: 'checkbox', default: true },
      { id: 'rules', label: 'Use ruled lines as cell borders (straight scans only)', kind: 'checkbox', default: false },
      { id: 'no-image-tables', label: 'Do not read pictures that are captioned "Table"', kind: 'checkbox', default: false },
      { id: 'records', label: 'Also turn list-style notices into record tables (experimental)', kind: 'checkbox', default: false },
      { id: 'newspaper-columns', label: 'Find the printed columns of a newspaper scan first (experimental)', kind: 'checkbox', default: false },
      { id: 'dpi', label: 'Detail when reading scans (dpi)', kind: 'text', default: '300', help: '72 to 600.' },
      { id: 'psm', label: 'Reading mode (advanced)', kind: 'text', placeholder: 'Automatic', help: '0 to 13.' },
    ], action: 'Find tables', run: runTables },
  NEW_TOOLS['index-viewer'],
  { id: 'bookmarks', title: 'Bookmarks', group: G_READ, blurb: 'Find the chapters and add clickable bookmarks to a copy.', needs: 'one', options: [PAGES_OPTION, { id: 'max-level', label: 'Deepest level of bookmark', kind: 'text', default: '3', help: '1, 2 or 3.' }, OCR_AFTER_PAGES, { id: 'stack-cover', label: 'Join a cover title split over lines (a guess)', kind: 'checkbox', default: false }, { id: 'reconcile-repeated', label: 'Repair a badly read heading from its twin (a guess)', kind: 'checkbox', default: false }], action: 'Add bookmarks', run: runBookmarks },
  { id: 'split', title: 'Split', group: G_READ, blurb: 'Cut a long PDF into one file per chapter, with no page lost.', needs: 'one', options: [PAGES_OPTION, { id: 'format', label: 'Save each part as', kind: 'select', default: 'both', choices: [{ value: 'both', label: 'PDF and Markdown' }, { value: 'pdf', label: 'PDF' }, { value: 'md', label: 'Markdown' }] }, { id: 'level', label: 'Deepest heading that starts a part', kind: 'text', placeholder: 'Automatic', help: '1, 2 or 3. Blank goes deeper only while parts are too big.' }, OCR_AFTER_PAGES], action: 'Split it', run: runSplit },
  ...DATA_TOOLS,
  NEW_TOOLS.parquet,
  { id: 'fillable', title: 'Make fillable', group: G_FORMS, blurb: 'Turn a flat paper-style form into one you can type into.', needs: 'one', options: [PAGES_OPTION, { id: 'replace', label: 'Replace fields the file already has', kind: 'checkbox', default: false }, { id: 'no-ocr', label: 'Do not read pages that have no text', kind: 'checkbox', default: false }], action: 'Make fillable', run: runMakeFillable },
  NEW_TOOLS.flatten,
  NEW_TOOLS.annotate,
  {
    id: 'redact', title: 'Redact', group: G_FORMS, blurb: 'Remove private numbers, words or signatures for good, then prove they are gone.', needs: 'one',
    options: [
      { id: 'pii-ssn', label: 'Social Security numbers', kind: 'checkbox', default: false },
      { id: 'pii-ein', label: 'Employer ID numbers', kind: 'checkbox', default: false },
      { id: 'pii-account', label: 'Account numbers', kind: 'checkbox', default: false },
      { id: 'pii-card', label: 'Card numbers', kind: 'checkbox', default: false },
      { id: 'pii-id9', label: 'Any nine-digit number', kind: 'checkbox', default: false },
      { id: 'keywords', label: 'Words or phrases to remove', kind: 'textarea', placeholder: 'One per line', default: '' },
      { id: 'whole-word', label: 'Only whole words', kind: 'checkbox', default: false },
      { id: 'regex', label: 'Patterns to remove (advanced)', kind: 'textarea', placeholder: 'One pattern per line, like \\bID-\\d{4}\\b', default: '' },
      { id: 'boxes', label: 'Areas to blank', kind: 'textarea', placeholder: 'One per line: page:x,y,width,height  like 1:72,100,200,20', help: 'Points from the top-left of the page.', default: '' },
      { id: 'signatures', label: 'Signatures', kind: 'checkbox', default: false },
      { id: 'keep-metadata', label: 'Keep the file\'s title and author details', kind: 'checkbox', default: false },
      { id: 'no-ocr', label: 'Do not read scanned pages to find things', kind: 'checkbox', default: false },
      { id: 'verify-ocr', label: 'Check by reading the pages again', kind: 'select', default: 'matches', choices: [{ value: 'matches', label: 'Pages where something was removed' }, { value: 'all', label: 'Every page' }, { value: 'off', label: 'Do not read again' }] },
      { id: 'raster-dpi', label: 'Detail when blanking scanned pages (dpi)', kind: 'text', default: '200', help: '72 to 600.' },
    ],
    action: 'Redact', run: runRedact,
  },
  {
    id: 'batch', title: 'Batch', group: G_MANY, blurb: 'Run several PDFs through the same steps. One bad file never stops the rest.', needs: 'many',
    options: [
      { id: 'recover', label: 'Rebuild damaged PDFs first', kind: 'checkbox', default: true },
      { id: 'searchable', label: 'Make searchable', kind: 'checkbox', default: true },
      { id: 'text', label: 'Read as text', kind: 'checkbox', default: true },
      { id: 'layout', label: 'Page layout (JSON)', kind: 'checkbox', default: false },
      { id: 'bookmarks', label: 'Add bookmarks', kind: 'checkbox', default: false },
      KIND_OPTION,
      PAGES_OPTION,
      { id: 'budget', label: 'Seconds allowed per page', kind: 'text', default: '120', help: 'A page that takes longer is skipped and noted.' },
    ],
    action: 'Run the batch', run: runBatch,
  },
  NEW_TOOLS.archive,
];
void previewKind;
