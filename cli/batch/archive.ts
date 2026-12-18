/**
 * MISC-05: merge, split and normalise a folder of mixed PDFs into searchable
 * archives with an exact manifest. Every input page is accounted for: it lands
 * in exactly one output page, and the outputs are read back from disk to prove
 * the page counts add up.
 */
import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import type { EnhancedOcrOptions } from '../../src/engine/imaging/ocr';
import { writeBookmarks } from '../../src/engine/outline/bookmarks';
import { extractTextLayerWords } from '../../src/engine/ocr/textLayer';
import { PdfOpenError } from '../../src/engine/platform/types';
import { recoverPdf } from '../../src/engine/recover';
import { makeSearchable } from '../../src/engine/searchable';
import { toolVersion } from '../lib/runlog';
import { CliError, type CommandContext } from '../lib/types';
import { BudgetExceeded, hashFile, needsRecovery, sha256Hex, stableJson, stemOf, toCsv, writeFileMkdir } from './common';
import { BudgetedOcr } from './read';

export interface ArchiveSettings {
  /** 'missing': OCR only pages with no text at all (default). 'all': also replace hidden text layers. 'off': never. */
  ocr: 'missing' | 'all' | 'off';
  recover: boolean;
  merge: boolean;
  /** Name of the merged archive (without .pdf). */
  mergeName: string;
  /** Split every output into parts of at most this many pages (0 = no split). */
  splitEvery: number;
  workers: number;
  budgetSeconds: number;
  ocrOptions: EnhancedOcrOptions;
  /** 1-based page limit per input for OCR (rest copied as is); 0 = all. */
  maxOcrPages: number;
}

export type TextSource = 'text layer' | 'ocr' | 'none' | 'ocr timed out';

interface PageRec { sourceFile: string; sourcePage: number; textSource: TextSource; words: number }

interface InputRec {
  file: string;
  sha256: string;
  bytes: number;
  status: 'ok' | 'error';
  error?: string;
  recovered: boolean;
  pagesIn: number;
  pagesOut: number;
  pages: PageRec[];
  normalized?: Uint8Array;
}

interface OutputRec {
  file: string;
  kind: 'normalized' | 'merged' | 'part';
  sources: string[];
  pages: PageRec[];
  bytes?: Uint8Array;
}

async function normaliseInput(ctx: CommandContext, input: string, s: ArchiveSettings, ocr: BudgetedOcr): Promise<InputRec> {
  const file = path.basename(input);
  const rec: InputRec = { file, sha256: '', bytes: 0, status: 'ok', recovered: false, pagesIn: 0, pagesOut: 0, pages: [] };
  try {
    let bytes = new Uint8Array(fs.readFileSync(input));
    if (!bytes.length) throw new CliError('The file is empty.');
    rec.sha256 = sha256Hex(bytes);
    rec.bytes = bytes.length;
    const damage = await needsRecovery(ctx.platform, bytes);
    if (damage.needed) {
      if (!s.recover) throw new PdfOpenError('damaged', `The PDF is damaged: ${damage.reason}.`);
      const r = await recoverPdf(bytes);
      if (!r.bytes) throw new CliError(`No complete page could be saved (${damage.reason}).`);
      bytes = r.bytes;
      rec.recovered = true;
    }
    const doc = await ctx.platform.loadPdf(bytes);
    try {
      rec.pagesIn = doc.numPages;
      const toOcr: number[] = [];
      for (let n = 1; n <= doc.numPages; n++) {
        const page = await doc.getPage(n);
        const words = await extractTextLayerWords(page);
        page.cleanup();
        const hasLayer = words.length >= 3;
        const wantOcr = s.ocr !== 'off' && (s.maxOcrPages === 0 || toOcr.length < s.maxOcrPages) && (s.ocr === 'all' || !hasLayer);
        rec.pages.push({ sourceFile: file, sourcePage: n, textSource: hasLayer ? 'text layer' : 'none', words: words.length });
        if (wantOcr) toOcr.push(n);
      }
      const results = [];
      for (const n of toOcr) {
        const page = await doc.getPage(n);
        try {
          const res = await ocr.page(page, s.ocrOptions);
          results.push({ pageNumber: n, words: res.words, groups: res.blocks.map(b => b.words), skewDeg: res.skewDeg });
          rec.pages[n - 1].textSource = res.words.length ? 'ocr' : rec.pages[n - 1].textSource;
          rec.pages[n - 1].words = res.words.length || rec.pages[n - 1].words;
          ctx.note(`  ${file} page ${n}: ocr, ${res.words.length} words`);
        } catch (e) {
          if (!(e instanceof BudgetExceeded)) throw e;
          rec.pages[n - 1].textSource = 'ocr timed out';
          ctx.note(`  ${file} page ${n}: over the time budget, left as it was`);
        }
        page.cleanup();
      }
      if (results.length) bytes = (await makeSearchable(bytes, results, { stripExisting: true })).bytes;
    } finally {
      await doc.loadingTask.destroy();
    }
    // Normalise: one rewrite with the same metadata convention for every file, no dates (stable bytes).
    const pdf = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });
    pdf.setTitle(stemOf(file));
    pdf.setProducer(`PDFManager ${toolVersion()}`);
    pdf.setCreator('PDFManager archive');
    rec.normalized = await pdf.save({ useObjectStreams: true, addDefaultPage: false });
    rec.pagesOut = pdf.getPageCount();
    if (rec.pagesOut !== rec.pagesIn) throw new CliError(`Page count changed while normalising (${rec.pagesIn} in, ${rec.pagesOut} out).`);
  } catch (e) {
    rec.status = 'error';
    rec.error = e instanceof CliError || e instanceof PdfOpenError ? e.message : `Unexpected problem: ${(e as Error).message}`;
    rec.normalized = undefined;
    rec.pages = [];
  }
  return rec;
}

async function sliceDoc(bytes: Uint8Array, from: number, to: number, title: string): Promise<Uint8Array> {
  const src = await PDFDocument.load(bytes, { updateMetadata: false });
  const out = await PDFDocument.create({ updateMetadata: false } as never);
  const pages = await out.copyPages(src, Array.from({ length: to - from + 1 }, (_, i) => from - 1 + i));
  pages.forEach(p => out.addPage(p));
  out.setTitle(title);
  out.setProducer(`PDFManager ${toolVersion()}`);
  out.setCreator('PDFManager archive');
  return out.save({ useObjectStreams: true, addDefaultPage: false });
}

export interface ArchiveRun { exitCode: number; summaryLine: string; failures: string[] }

export async function runArchive(ctx: CommandContext, dir: string, outDir: string, s: ArchiveSettings, names: string[]): Promise<ArchiveRun> {
  const pdfDir = path.join(outDir, 'pdf');
  fs.rmSync(pdfDir, { recursive: true, force: true });
  const ocr = new BudgetedOcr(ctx.platform, s.workers, s.budgetSeconds);
  const inputs: InputRec[] = [];
  try {
    for (const name of names) {
      ctx.note(`[${inputs.length + 1}/${names.length}] ${name}`);
      const rec = await normaliseInput(ctx, path.join(dir, name), s, ocr);
      ctx.note(`  ${rec.status}${rec.error ? `: ${rec.error}` : `, ${rec.pagesIn} page(s)${rec.recovered ? ', recovered' : ''}`}`);
      inputs.push(rec);
    }
  } finally {
    await ocr.close();
  }
  const good = inputs.filter(i => i.status === 'ok' && i.normalized);

  // Build the final output set.
  const units: OutputRec[] = [];
  let mergedBookmarks: { title: string; page: number }[] = [];
  if (s.merge && good.length) {
    const merged = await PDFDocument.create({ updateMetadata: false } as never);
    const pages: PageRec[] = [];
    for (const g of good) {
      const src = await PDFDocument.load(g.normalized!, { updateMetadata: false });
      mergedBookmarks.push({ title: stemOf(g.file), page: merged.getPageCount() + 1 });
      for (const p of await merged.copyPages(src, src.getPageIndices())) merged.addPage(p);
      pages.push(...g.pages);
    }
    merged.setTitle(s.mergeName);
    merged.setProducer(`PDFManager ${toolVersion()}`);
    merged.setCreator('PDFManager archive');
    let bytes = await merged.save({ useObjectStreams: true, addDefaultPage: false });
    bytes = (await writeBookmarks(bytes, mergedBookmarks.map(b => ({ title: b.title, level: 1, page: b.page, children: [] })))).bytes;
    units.push({ file: `${s.mergeName}.pdf`, kind: 'merged', sources: good.map(g => g.file), pages, bytes });
  } else {
    for (const g of good) units.push({ file: `${stemOf(g.file)}.pdf`, kind: 'normalized', sources: [g.file], pages: g.pages, bytes: g.normalized });
  }
  const finals: OutputRec[] = [];
  for (const u of units) {
    if (s.splitEvery > 0 && u.pages.length > s.splitEvery) {
      const total = Math.ceil(u.pages.length / s.splitEvery);
      for (let k = 0; k < total; k++) {
        const from = k * s.splitEvery + 1;
        const to = Math.min(u.pages.length, from + s.splitEvery - 1);
        const part = path.basename(u.file, '.pdf') + `.part${String(k + 1).padStart(2, '0')}.pdf`;
        const slice = u.pages.slice(from - 1, to);
        finals.push({ file: part, kind: 'part', sources: [...new Set(slice.map(p => p.sourceFile))], pages: slice, bytes: await sliceDoc(u.bytes!, from, to, path.basename(part, '.pdf')) });
      }
    } else finals.push(u);
  }

  // Write, then read every file back from disk and check it.
  const outRows: (string | number | boolean)[][] = [];
  const pageRows: (string | number | boolean)[][] = [];
  const failures: string[] = [];
  const outputsJson = [];
  let outputPageSum = 0;
  for (const f of finals) {
    const p = path.join(pdfDir, f.file);
    writeFileMkdir(p, f.bytes!);
    const onDisk = new Uint8Array(fs.readFileSync(p));
    let pagesRead = -1;
    let valid = true;
    try {
      pagesRead = (await PDFDocument.load(onDisk, { updateMetadata: false })).getPageCount();
      const doc = await ctx.platform.loadPdf(onDisk);
      if (doc.numPages !== pagesRead) valid = false;
      await doc.loadingTask.destroy();
    } catch { valid = false; }
    if (pagesRead !== f.pages.length) valid = false;
    if (!valid) failures.push(`${f.file}: ${pagesRead} page(s) on disk, ${f.pages.length} expected`);
    outputPageSum += Math.max(0, pagesRead);
    const withText = f.pages.filter(pg => pg.textSource === 'text layer' || pg.textSource === 'ocr').length;
    const ocrPages = f.pages.filter(pg => pg.textSource === 'ocr').length;
    const first = f.pages[0];
    const last = f.pages[f.pages.length - 1];
    outRows.push([`pdf/${f.file}`, f.kind, f.sources.join(';'), `${first.sourceFile}:${first.sourcePage}`, `${last.sourceFile}:${last.sourcePage}`, f.pages.length, pagesRead, withText, ocrPages, onDisk.length, hashFile(p), valid]);
    f.pages.forEach((pg, i) => pageRows.push([pg.sourceFile, pg.sourcePage, `pdf/${f.file}`, i + 1, pg.textSource, pg.words]));
    outputsJson.push({ file: `pdf/${f.file}`, kind: f.kind, sources: f.sources, pagesExpected: f.pages.length, pagesOnDisk: pagesRead, pagesWithText: withText, pagesOcr: ocrPages, bytes: onDisk.length, sha256: hashFile(p), valid });
  }
  const pagesInGood = good.reduce((n, g) => n + g.pagesIn, 0);
  const addsUp = pagesInGood === outputPageSum && pageRows.length === pagesInGood;
  if (!addsUp) failures.push(`pages in (${pagesInGood}) do not equal pages out (${outputPageSum}), page rows ${pageRows.length}`);
  for (const i of inputs) if (i.status === 'error') failures.push(`${i.file}: ${i.error}`);

  writeFileMkdir(path.join(outDir, 'manifest.csv'), toCsv(['output_file', 'kind', 'source_files', 'first_source_page', 'last_source_page', 'pages_expected', 'pages_on_disk', 'pages_with_text', 'pages_ocr', 'bytes', 'sha256', 'valid'], outRows));
  writeFileMkdir(path.join(outDir, 'pages.csv'), toCsv(['source_file', 'source_page', 'output_file', 'output_page', 'text_source', 'words'], pageRows));
  writeFileMkdir(path.join(outDir, 'inputs.csv'), toCsv(['source_file', 'sha256', 'bytes', 'status', 'pages_in', 'pages_out', 'recovered', 'error'], inputs.map(i => [i.file, i.sha256, i.bytes, i.status, i.pagesIn, i.pagesOut, i.recovered, i.error ?? ''])));
  writeFileMkdir(path.join(outDir, 'manifest.json'), stableJson({
    schema: 'pdfmanager.archive-manifest/1',
    tool: { name: 'pdfmanager', version: toolVersion() },
    settings: { ocr: s.ocr, recover: s.recover, merge: s.merge, mergeName: s.merge ? s.mergeName : undefined, splitEvery: s.splitEvery, maxOcrPages: s.maxOcrPages },
    inputs: inputs.map(i => ({ file: i.file, sha256: i.sha256, bytes: i.bytes, status: i.status, error: i.error, recovered: i.recovered, pagesIn: i.pagesIn, pagesOut: i.pagesOut })),
    outputs: outputsJson,
    totals: { inputs: inputs.length, inputsOk: good.length, inputPages: pagesInGood, outputs: finals.length, outputPages: outputPageSum, pageRows: pageRows.length },
    check: { pagesAddUp: addsUp, everyOutputValid: outputsJson.every(o => o.valid), ok: addsUp && outputsJson.every(o => o.valid) && inputs.every(i => i.status === 'ok'), failures },
  }));
  return {
    exitCode: failures.length ? 1 : 0,
    summaryLine: `${good.length} of ${inputs.length} input(s) archived into ${finals.length} PDF(s); ${pagesInGood} page(s) in, ${outputPageSum} page(s) out: ${addsUp ? 'exact' : 'MISMATCH'}`,
    failures,
  };
}
