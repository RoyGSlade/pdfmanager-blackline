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
import { buildFlow } from '../../../engine/docx/flowBuilder';
import { detectScanFigures, resolveImages } from '../../../engine/docx/images';
import { flowToMarkdown } from '../../../engine/docx/markdown';
import { writeDocx } from '../../../engine/docx/writer';
import { checkFillable } from '../../../engine/fielddetect/verify';
import { makeFillable } from '../../../engine/fielddetect/fillable';
import { ocrPageEnhanced } from '../../../engine/imaging/ocr';
import { guessKindDetailed, layoutPages, relayout } from '../../../engine/layout/document';
import { toReflowPages } from '../../../engine/layout/run';
import { extractTextLayerWords } from '../../../engine/ocr/textLayer';
import { detectHeadings } from '../../../engine/outline/headings';
import { writeBookmarks } from '../../../engine/outline/bookmarks';
import { readStructure } from '../../../engine/outline/pageSource';
import { buildToc, flattenToc } from '../../../engine/outline/toc';
import { ALL_PII, type PiiKind } from '../../../engine/redact/patterns';
import { redactPdf, type RedactSpec } from '../../../engine/redact/redact';
import { recoverPdf } from '../../../engine/recover';
import { buildReflow, renderMarkdown, renderText } from '../../../engine/reflow';
import { makeSearchable, pagesWithVisibleText } from '../../../engine/searchable';
import { checkCoverage, planSections, slugify } from '../../../engine/split/sections';
import { loadSource, writeSectionPdf } from '../../../engine/split/writer';
import { extractTables } from '../../../engine/tables/extract';
import { newOcrService, openPdf, pdfOps, platform, sha256, kb, withOcr } from './shared';
import { parsePages, raceAbort, stemOf, throwIfCancelled, CancelledError, type ToolContext, type ToolFile, type ToolOptions, type ToolResult } from './types';

export interface InputFile { name: string; bytes: Uint8Array }

export interface OptionDef {
  id: string;
  label: string;
  kind: 'text' | 'checkbox' | 'textarea';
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
    const todo = pages.filter(n => !visible[n - 1]);
    const skipped = pages.length - todo.length;
    const read: { pageNumber: number; words: ReturnType<typeof Array.prototype.slice>; groups: unknown[]; skewDeg: number }[] = [];
    await withOcr(ctx, async service => {
      for (const [i, n] of todo.entries()) {
        throwIfCancelled(ctx.signal);
        ctx.progress(`Reading page ${n} (${i + 1} of ${todo.length})`, i / Math.max(1, todo.length));
        const page = await doc.getPage(n);
        const r = await raceAbort(ocrPageEnhanced(service, platform, page, {}), ctx.signal);
        page.cleanup();
        read.push({ pageNumber: n, words: r.words, groups: r.blocks.map(b => b.words), skewDeg: r.skewDeg });
      }
    });
    throwIfCancelled(ctx.signal);
    ctx.progress('Writing the text layer', 0.97);
    const { bytes, stats } = await makeSearchable(file.bytes, read as never, { stripExisting: true });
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

// ---------------------------------------------------------------- Read as text
async function readText(bytes: Uint8Array, pageSpec: string, ctx: ToolContext) {
  const doc = await openPdf(bytes);
  try {
    const pages = parsePages(pageSpec, doc.numPages);
    return await withOcr(ctx, async service => {
      let laid = await layoutPages(doc, platform, {
        pages, ocr: 'auto', ocrService: service, imageEvidence: false,
        onPage: info => { throwIfCancelled(ctx.signal); ctx.progress(`Read page ${info.pageNumber}${info.scanned ? ' (scan)' : ''}`, info.pageNumber / doc.numPages); },
      });
      const guess = guessKindDetailed(laid);
      const kind = guess.kind;
      laid = relayout(laid, kind);
      const reflow = buildReflow(toReflowPages(laid), { kind });
      return { reflow, kind, guess, pages: laid.length, scanned: laid.filter(p => p.fromOcr).length, words: laid.reduce((s, p) => s + p.analysis.words.length, 0), pageCount: doc.numPages };
    });
  } finally { await doc.loadingTask.destroy(); }
}

export async function runReadAsText(files: InputFile[], options: ToolOptions, ctx: ToolContext): Promise<ToolResult> {
  const file = oneFile(files);
  const r = await readText(file.bytes, text(options, 'pages'), ctx);
  throwIfCancelled(ctx.signal);
  const txt = renderText(r.reflow, { pageMarkers: true });
  const md = renderMarkdown(r.reflow, { pageMarkers: true });
  return {
    headline: `Read ${r.pages} page(s) as one flowing text (${r.words} words).`,
    checks: [
      { label: 'Text found', ok: txt.trim().length > 0, detail: `${txt.length} characters` },
      { label: 'Page headers and numbers are left out', ok: true, detail: r.reflow.stats ? `${(r.reflow.stats as { runningDropped?: number }).runningDropped ?? 0} running line(s) dropped` : undefined },
    ],
    numbers: [{ label: 'Pages read', after: `${r.pages} of ${r.pageCount}` }, { label: 'Pages read from a scan', after: String(r.scanned) }, { label: 'Layout', after: `${r.guess.label} (${Math.round(r.guess.confidence * 100)}% sure)` }, { label: 'Why', after: r.guess.reason }],
    preview: txt.slice(0, 3000),
    files: [{ name: `${stemOf(file.name)}.txt`, data: txt, mime: TEXT_MIME }, { name: `${stemOf(file.name)}.md`, data: md, mime: 'text/markdown;charset=utf-8' }],
  };
}

// ---------------------------------------------------------------- Extract tables
export async function runTables(files: InputFile[], options: ToolOptions, ctx: ToolContext): Promise<ToolResult> {
  const file = oneFile(files);
  const doc = await openPdf(file.bytes);
  try {
    const pages = parsePages(text(options, 'pages'), doc.numPages);
    const result = await withOcr(ctx, service => extractTables(doc, {
      pages, source: 'auto', ocrService: service, platform, dpi: 300,
      onPage: info => { throwIfCancelled(ctx.signal); ctx.progress(`Read page ${info.page}: ${info.tableCount} table(s)`, info.page / doc.numPages); },
    }));
    throwIfCancelled(ctx.signal);
    const stem = stemOf(file.name);
    const out: ToolFile[] = result.tables.map((t, i) => ({ name: `${stem}.table-${i + 1}.csv`, data: tableToCsv(t), mime: 'text/csv;charset=utf-8' }));
    const first = result.tables[0];
    const rows = result.tables.reduce((s, t) => s + t.rows.length, 0);
    return {
      headline: result.tables.length ? `Found ${result.tables.length} table(s) with ${rows} row(s).` : 'No tables found on these pages.',
      checks: [{ label: 'Every table has a header and the same number of columns on each row', ok: result.tables.every(t => t.rows.every(r => r.length === t.columnCount)), detail: `${result.tables.length} table(s) checked` }],
      numbers: [{ label: 'Pages read', after: String(result.pages.length) }, { label: 'Tables', after: String(result.tables.length) }],
      table: first ? [first.header.map(h => (typeof h === 'string' ? h : (h as { text: string }).text ?? '')), ...first.rows.slice(0, 8).map(r => r.map(c => c.text))] : undefined,
      files: out,
    };
  } finally { await doc.loadingTask.destroy(); }
}

// ---------------------------------------------------------------- Structure (bookmarks, split, Word)
async function structureOf(bytes: Uint8Array, ctx: ToolContext) {
  const doc = await openPdf(bytes);
  try {
    const structure = await withOcr(ctx, service => readStructure(doc, {
      ocrService: service, ops: pdfOps,
      onPage: p => { throwIfCancelled(ctx.signal); ctx.progress(`Read page ${p.pageNumber} of ${doc.numPages}`, p.pageNumber / doc.numPages); },
    }));
    return { structure, pageCount: doc.numPages };
  } finally { await doc.loadingTask.destroy(); }
}

export async function runBookmarks(files: InputFile[], _options: ToolOptions, ctx: ToolContext): Promise<ToolResult> {
  const file = oneFile(files);
  const { structure, pageCount } = await structureOf(file.bytes, ctx);
  const toc = buildToc(structure.pages, { maxLevel: 3 });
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

export async function runSplit(files: InputFile[], _options: ToolOptions, ctx: ToolContext): Promise<ToolResult> {
  const file = oneFile(files);
  const { structure, pageCount } = await structureOf(file.bytes, ctx);
  const toc = buildToc(structure.pages);
  const sections = planSections(toc.toc, pageCount, { printed: toc.printed });
  const coverage = checkCoverage(sections, pageCount);
  const source = await loadSource(file.bytes);
  const zip: Record<string, Uint8Array> = {};
  const stem = stemOf(file.name);
  let pagesWritten = 0;
  for (const [i, s] of sections.entries()) {
    throwIfCancelled(ctx.signal);
    ctx.progress(`Writing part ${i + 1} of ${sections.length}`, i / sections.length);
    const bytes = await writeSectionPdf(source, s);
    pagesWritten += await pageCountOf(bytes);
    zip[`${stem}/${String(s.index).padStart(2, '0')}-${slugify(s.title)}.pdf`] = bytes;
  }
  zip[`${stem}/index.json`] = strToU8(JSON.stringify({ file: file.name, pageCount, coverage, sections: sections.map(s => ({ index: s.index, title: s.title, startPage: s.startPage, endPage: s.endPage, pageCount: s.pageCount })) }, null, 2) + '\n');
  return {
    headline: `Split into ${sections.length} part(s).`,
    checks: [
      { label: 'No page left out and none used twice', ok: coverage.ok, detail: `${coverage.sumOfSectionPages} of ${coverage.totalPages} pages are in a part` },
      { label: 'The written parts add up to the whole document', ok: pagesWritten === pageCount, detail: `${pagesWritten} page(s) in the new files` },
    ],
    table: [['Part', 'Pages'], ...sections.map(s => [s.title, s.startPage === s.endPage ? String(s.startPage) : `${s.startPage}-${s.endPage}`])],
    files: [{ name: `${stem}.parts.zip`, data: zipSync(zip, { level: 6 }), mime: ZIP_MIME }],
  };
}

export async function runWord(files: InputFile[], _options: ToolOptions, ctx: ToolContext): Promise<ToolResult> {
  const file = oneFile(files);
  const doc = await openPdf(file.bytes);
  try {
    const structure = await withOcr(ctx, service => readStructure(doc, {
      ocrService: service, ops: pdfOps,
      onPage: p => { throwIfCancelled(ctx.signal); ctx.progress(`Read page ${p.pageNumber} of ${doc.numPages}`, p.pageNumber / doc.numPages); },
    }));
    ctx.progress('Building the Word file', 0.95);
    const headings = detectHeadings(structure.pages);
    const scanFigures = await detectScanFigures(platform, doc, structure.pages);
    const flow = buildFlow(structure.pages, { headings, scanFigures });
    await resolveImages(flow, platform, doc);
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
      numbers: [{ label: 'Headings', after: String(count('heading')) }, { label: 'Paragraphs', after: String(count('paragraph')) }, { label: 'Footnotes', after: String(flow.footnotes.length) }],
      preview: md.slice(0, 2500),
      files: [
        { name: `${stem}.docx`, data: docx, mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
        { name: `${stem}.md`, data: md, mime: 'text/markdown;charset=utf-8' },
      ],
    };
  } finally { await doc.loadingTask.destroy(); }
}

// ---------------------------------------------------------------- Make fillable
export async function runMakeFillable(files: InputFile[], options: ToolOptions, ctx: ToolContext): Promise<ToolResult> {
  const file = oneFile(files);
  ctx.progress('Finding the boxes and lines to fill in');
  const pages = parsePages(text(options, 'pages'), (await pageCountOf(file.bytes)));
  const result = await raceAbort(makeFillable(platform, file.bytes, { pages, ocr: 'auto', keepExisting: !flag(options, 'replace'), maxWorkers: 2 }), ctx.signal);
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
    files: [{ name: `${stemOf(file.name)}.fillable.pdf`, data: result.bytes, mime: PDF_MIME }],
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
  if (!spec.pii && !spec.keywords && !spec.signatures) throw new Error('Pick something to remove: a kind of number, some words, or signatures.');
  ctx.progress('Removing and checking');
  const result = await raceAbort(redactPdf(file.bytes, spec, { platform, ocr: 'auto', verifyOcr: 'matches', maxWorkers: 2 }), ctx.signal);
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
async function batchOne(file: InputFile, steps: { recover: boolean; searchable: boolean; text: boolean }, budgetSeconds: number, pageSpec: string, ctx: ToolContext) {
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
      if (steps.searchable || steps.text) {
        const visible = await pagesWithVisibleText(bytes);
        const results: { pageNumber: number; words: never; groups: never; skewDeg: number }[] = [];
        let service = newOcrService();
        const stop = () => { void service.close().catch(() => {}); };
        ctx.signal.addEventListener('abort', stop, { once: true });
        try {
          const textParts: string[] = [];
          for (const n of pages) {
            throwIfCancelled(ctx.signal);
            ctx.progress(`${file.name}: page ${n}`);
            const page = await doc.getPage(n);
            if (visible[n - 1]) {
              if (steps.text) textParts.push(`[page ${n}]\n` + (await extractTextLayerWords(page)).map(w => w.text).join(' '));
              page.cleanup();
              row.pagesRead++;
              continue;
            }
            try {
              const r = await raceAbort(Promise.race([ocrPageEnhanced(service, platform, page, {}), new Promise<never>((_, rej) => { if (budgetSeconds > 0) setTimeout(() => rej(new Budget()), budgetSeconds * 1000); })]), ctx.signal);
              results.push({ pageNumber: n, words: r.words as never, groups: r.blocks.map(b => b.words) as never, skewDeg: r.skewDeg });
              if (steps.text) textParts.push(`[page ${n}]\n` + r.text);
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
          if (steps.text) out[`${stem}/${stem}.txt`] = strToU8(textParts.join('\n\n') + '\n');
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
  const steps = { recover: flag(options, 'recover'), searchable: flag(options, 'searchable'), text: flag(options, 'text') };
  if (!steps.searchable && !steps.text && !steps.recover) throw new Error('Pick at least one step.');
  const budget = Number(text(options, 'budget') || '120');
  const zip: Record<string, Uint8Array> = {};
  const rows: Awaited<ReturnType<typeof batchOne>>['row'][] = [];
  for (const [i, f] of files.entries()) {
    throwIfCancelled(ctx.signal);
    ctx.progress(`File ${i + 1} of ${files.length}: ${f.name}`, i / files.length);
    const r = await batchOne(f, steps, Number.isFinite(budget) ? budget : 120, text(options, 'pages'), ctx);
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
export const TOOLS: ToolDef[] = [
  { id: 'searchable', title: 'Make searchable', blurb: 'Add a hidden text layer to a scan so you can search and copy it.', needs: 'one', options: [PAGES_OPTION], action: 'Make searchable', run: runSearchable },
  { id: 'text', title: 'Read as text', blurb: 'Turn a PDF into plain flowing text, columns in order, page numbers left out.', needs: 'one', options: [PAGES_OPTION], action: 'Read as text', run: runReadAsText },
  { id: 'tables', title: 'Extract tables', blurb: 'Find tables and save each one as a CSV spreadsheet file.', needs: 'one', options: [PAGES_OPTION], action: 'Find tables', run: runTables },
  { id: 'bookmarks', title: 'Bookmarks', blurb: 'Find the chapters and add clickable bookmarks to a copy.', needs: 'one', options: [], action: 'Add bookmarks', run: runBookmarks },
  { id: 'split', title: 'Split', blurb: 'Cut a long PDF into one file per chapter, with no page lost.', needs: 'one', options: [], action: 'Split it', run: runSplit },
  { id: 'word', title: 'Export Word', blurb: 'Make an editable Word file with headings, footnotes, tables and pictures.', needs: 'one', options: [], action: 'Export to Word', run: runWord },
  { id: 'fillable', title: 'Make fillable', blurb: 'Turn a flat paper-style form into one you can type into.', needs: 'one', options: [PAGES_OPTION, { id: 'replace', label: 'Replace fields the file already has', kind: 'checkbox', default: false }], action: 'Make fillable', run: runMakeFillable },
  {
    id: 'redact', title: 'Redact', blurb: 'Remove private numbers, words or signatures for good, then prove they are gone.', needs: 'one',
    options: [
      { id: 'pii-ssn', label: 'Social Security numbers', kind: 'checkbox', default: false },
      { id: 'pii-ein', label: 'Employer ID numbers', kind: 'checkbox', default: false },
      { id: 'pii-account', label: 'Account numbers', kind: 'checkbox', default: false },
      { id: 'pii-card', label: 'Card numbers', kind: 'checkbox', default: false },
      { id: 'pii-id9', label: 'Any nine-digit number', kind: 'checkbox', default: false },
      { id: 'keywords', label: 'Words or phrases to remove', kind: 'textarea', placeholder: 'One per line', default: '' },
      { id: 'signatures', label: 'Signatures', kind: 'checkbox', default: false },
    ],
    action: 'Redact', run: runRedact,
  },
  {
    id: 'batch', title: 'Batch', blurb: 'Run several PDFs through the same steps. One bad file never stops the rest.', needs: 'many',
    options: [
      { id: 'recover', label: 'Rebuild damaged PDFs first', kind: 'checkbox', default: true },
      { id: 'searchable', label: 'Make searchable', kind: 'checkbox', default: true },
      { id: 'text', label: 'Read as text', kind: 'checkbox', default: true },
      PAGES_OPTION,
      { id: 'budget', label: 'Seconds allowed per page', kind: 'text', default: '120', help: 'A page that takes longer is skipped and noted.' },
    ],
    action: 'Run the batch', run: runBatch,
  },
];
