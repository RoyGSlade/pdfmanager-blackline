/**
 * One reading pass over a PDF for the batch pipelines: OCR (enhanced, column
 * aware) for scanned pages, the PDF's own text for born-digital pages, a
 * per-page time budget, then page layout. Every later step (searchable PDF,
 * text, block manifest) reuses this one pass, so OCR runs once per page.
 */
import os from 'node:os';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { PageAnalysis } from '../../src/engine/doc/model';
import { ocrPageEnhanced, type EnhancedOcrOptions, type EnhancedOcrResult } from '../../src/engine/imaging/ocr';
import { guessKind, newspaperImageBlocks, relayout, type LaidOutPage } from '../../src/engine/layout/document';
import { layoutPage, type PageKind } from '../../src/engine/layout/page';
import { detectRules, findFrames, findInkRegions } from '../../src/engine/layout/rules';
import { assessExistingText } from '../../src/engine/ocr/keepText';
import { extractTextLayerWords } from '../../src/engine/ocr/textLayer';
import { createOcrService, type OcrService } from '../../src/engine/ocr/service';
import { renderPageToCanvas } from '../../src/engine/platform/render';
import type { Platform } from '../../src/engine/platform/types';
import { pagesWithVisibleText } from '../../src/engine/searchable';
import { BudgetExceeded, withBudget } from './common';
import { OcrPagePool } from './ocr-pool';

export interface ReadOptions {
  /** 1-based pages to read; default all. */
  pages?: number[];
  workers: number;
  /** Seconds one page may take (0 = no limit). */
  budgetSeconds: number;
  kind: PageKind;
  imageEvidence: boolean;
  ocr: EnhancedOcrOptions;
  /** Read (OCR) pages again even when they carry a usable text layer of their own. Default false: such pages keep their layer. */
  readAgain?: boolean;
  note?: (message: string) => void;
}

export type PageSource = 'ocr' | 'textLayer' | 'timeout' | 'error';

export interface PageRead {
  pageNumber: number;
  source: PageSource;
  ms: number;
  words: number;
  /** OCR result, when the page was read by OCR. */
  ocr?: EnhancedOcrResult;
  laid: LaidOutPage;
  /** The page's own text was used (not read again). */
  kept: boolean;
  /** The page had text of its own (visible or hidden) before this run. */
  hadLayer: boolean;
  /** Why the page was read or kept, in plain words. */
  why: string;
  error?: string;
}

export interface ReadResult {
  pageCount: number;
  pages: PageRead[];
  kind: Exclude<PageKind, 'auto'>;
  /** Pages that went over the time budget. */
  timedOut: number[];
}

async function closeQuietly(service: OcrService): Promise<void> {
  await Promise.race([service.close().catch(() => {}), new Promise<void>(r => setTimeout(r, 10_000))]);
}


/**
 * An OCR service with a per-page time limit, shared by pages read at the same time. A page that goes over is abandoned
 * and later pages get fresh readers; the old readers are closed as soon as the pages still using them are done, so one
 * slow page does not break its neighbours.
 */
export class BudgetedOcr {
  private service?: OcrService;
  private readonly inflight = new Map<OcrService, number>();
  private readonly retired = new Set<OcrService>();
  constructor(private readonly platform: Platform, private readonly workers: number, private readonly seconds: number) {}

  private leave(service: OcrService): void {
    const n = (this.inflight.get(service) ?? 1) - 1;
    this.inflight.set(service, n);
    if (n <= 0 && this.retired.has(service)) { this.retired.delete(service); void closeQuietly(service); }
  }

  async page(page: Parameters<typeof ocrPageEnhanced>[2], options: EnhancedOcrOptions): Promise<EnhancedOcrResult> {
    const service = (this.service ??= createOcrService(this.platform, { maxWorkers: this.workers, cores: os.availableParallelism() }));
    this.inflight.set(service, (this.inflight.get(service) ?? 0) + 1);
    let left = false;
    const leaveOnce = () => { if (!left) { left = true; this.leave(service); } };
    try {
      return await withBudget(ocrPageEnhanced(service, this.platform, page, options).finally(leaveOnce), this.seconds);
    } catch (e) {
      if (e instanceof BudgetExceeded) {
        if (this.service === service) this.service = undefined;
        this.retired.add(service);
        leaveOnce();
        // The abandoned page may never finish: close the old readers after a grace period whatever is left.
        setTimeout(() => { if (this.retired.delete(service)) void closeQuietly(service); }, 60_000).unref();
      }
      throw e;
    }
  }

  async close(): Promise<void> {
    const all = new Set<OcrService>([...this.retired, ...(this.service ? [this.service] : [])]);
    this.retired.clear();
    this.service = undefined;
    for (const sv of all) await closeQuietly(sv);
  }
}

export async function readDocument(platform: Platform, bytes: Uint8Array, doc: PDFDocumentProxy, options: ReadOptions): Promise<ReadResult> {
  const numbers = (options.pages ?? Array.from({ length: doc.numPages }, (_, i) => i + 1)).filter(n => n >= 1 && n <= doc.numPages);
  const visible = await pagesWithVisibleText(bytes).catch(() => [] as boolean[]);
  // Several pages: read them in threads (page preparation is single-threaded JavaScript, so it is the limit with one thread).
  // A custom column finder cannot be sent to a thread: that case, and a single page, are read in this thread.
  const threads = numbers.length > 1 && OcrPagePool.canRun(options.ocr) && options.workers > 1 ? Math.min(numbers.length, 6, Math.max(2, Math.floor(options.workers / 2))) : 0;
  const pool = threads ? new OcrPagePool(bytes, threads, Math.max(1, Math.ceil(options.workers / threads)), options.budgetSeconds) : undefined;
  const concurrency = pool ? threads : 1;
  const ocrService = new BudgetedOcr(platform, options.workers, options.budgetSeconds);
  const pages: PageRead[] = new Array(numbers.length);
  const timedOut: number[] = [];
  const readOne = async (n: number, slot: number): Promise<void> => {
    {
      const started = Date.now();
      const page = await doc.getPage(n);
      const vp = page.getViewport({ scale: 1 });
      const analysis: PageAnalysis = {
        pageNumber: n, width: Math.round(vp.width * 100) / 100, height: Math.round(vp.height * 100) / 100,
        rotation: ((page.rotate % 360) + 360) % 360, hasTextLayer: false, words: [], blocks: [],
      };
      let source: PageSource = 'ocr';
      let ocr: EnhancedOcrResult | undefined;
      let error: string | undefined;
      let hadLayer = false;
      let why = '';
      try {
        if (visible[n - 1]) {
          analysis.words = await extractTextLayerWords(page);
          analysis.hasTextLayer = analysis.words.length > 0;
          source = 'textLayer';
          hadLayer = analysis.words.length > 0;
          why = 'the page shows real text';
        } else {
          // A scan may carry a hidden text layer of its own: keep it unless it is unusable or the user asked to read again.
          const existing = await extractTextLayerWords(page).catch(() => []);
          hadLayer = existing.length > 0;
          const verdict = assessExistingText(existing);
          if (!options.readAgain && verdict.usable) {
            analysis.words = existing;
            analysis.hasTextLayer = true;
            source = 'textLayer';
            why = 'kept its own hidden text';
          } else {
            why = options.readAgain && hadLayer ? 'read again on request' : `read: ${verdict.reason}`;
          }
        }
        if (source === 'ocr') {
          ocr = pool ? await pool.page(n, options.ocr) : await ocrService.page(page, options.ocr);
          analysis.words = ocr.words;
          analysis.ocrDpi = ocr.dpi;
          analysis.ocrMeanConfidence = ocr.meanConfidence;
        }
      } catch (e) {
        if (e instanceof BudgetExceeded) {
          source = 'timeout';
          timedOut.push(n);
          error = e.message;
        } else {
          source = 'error';
          error = (e as Error).message;
        }
        ocr = undefined;
        analysis.words = [];
      }
      let evidence: LaidOutPage['evidence'] = {};
      if (options.imageEvidence && analysis.words.length) {
        try {
          const dpi = 100;
          const canvas = await renderPageToCanvas(platform, page, dpi);
          const image = platform.canvasToImage(canvas, dpi);
          const rules = detectRules(image);
          evidence = { rules, frames: findFrames(rules, analysis.width, analysis.height), inkRegions: findInkRegions(image, analysis.words) };
          const imageBlocks = await newspaperImageBlocks(platform, page, analysis.width, analysis.height);
          if (imageBlocks) evidence.imageBlocks = imageBlocks;
        } catch { evidence = {}; }
      }
      const layout = layoutPage(analysis, { ...evidence, kind: options.kind });
      analysis.blocks = layout.blocks;
      page.cleanup();
      const laid: LaidOutPage = { analysis, layout, fromOcr: source === 'ocr', hiddenTextIgnored: false, evidence };
      const ms = Date.now() - started;
      pages[slot] = { pageNumber: n, source, ms, words: analysis.words.length, ocr, laid, kept: source === 'textLayer', hadLayer, why, error };
      options.note?.(`page ${n}: ${source}, ${analysis.words.length} words, ${(ms / 1000).toFixed(1)} s${error ? ` (${error})` : ''}`);
    }
  };
  try {
    // Pages are read side by side (their columns share the readers); results keep page order, so outputs do not depend on timing.
    let next = 0;
    const lanes = Array.from({ length: concurrency }, async () => {
      while (next < numbers.length) { const slot = next++; await readOne(numbers[slot], slot); }
    });
    await Promise.all(lanes);
    timedOut.sort((x, y) => x - y);
  } finally {
    await ocrService.close();
    await pool?.close();
  }
  const kind = options.kind !== 'auto' ? options.kind : guessKind(pages.map(p => p.laid));
  const relaid = relayout(pages.map(p => p.laid), kind);
  relaid.forEach((l, i) => { pages[i].laid = l; });
  return { pageCount: doc.numPages, pages, kind, timedOut };
}
