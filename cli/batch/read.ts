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
import { guessKind, relayout, type LaidOutPage } from '../../src/engine/layout/document';
import { layoutPage, type PageKind } from '../../src/engine/layout/page';
import { detectRules, findFrames, findInkRegions } from '../../src/engine/layout/rules';
import { extractTextLayerWords } from '../../src/engine/ocr/textLayer';
import { createOcrService, type OcrService } from '../../src/engine/ocr/service';
import { renderPageToCanvas } from '../../src/engine/platform/render';
import type { Platform } from '../../src/engine/platform/types';
import { pagesWithVisibleText } from '../../src/engine/searchable';
import { BudgetExceeded, withBudget } from './common';

export interface ReadOptions {
  /** 1-based pages to read; default all. */
  pages?: number[];
  workers: number;
  /** Seconds one page may take (0 = no limit). */
  budgetSeconds: number;
  kind: PageKind;
  imageEvidence: boolean;
  ocr: EnhancedOcrOptions;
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


/** An OCR service with a per-page time limit. A page that goes over is abandoned and the readers are replaced. */
export class BudgetedOcr {
  private service?: OcrService;
  constructor(private readonly platform: Platform, private readonly workers: number, private readonly seconds: number) {}

  async page(page: Parameters<typeof ocrPageEnhanced>[2], options: EnhancedOcrOptions): Promise<EnhancedOcrResult> {
    this.service ??= createOcrService(this.platform, { maxWorkers: this.workers, cores: os.availableParallelism() });
    try {
      return await withBudget(ocrPageEnhanced(this.service, this.platform, page, options), this.seconds);
    } catch (e) {
      if (e instanceof BudgetExceeded) {
        const stuck = this.service;
        this.service = undefined;
        if (stuck) void closeQuietly(stuck);
      }
      throw e;
    }
  }

  async close(): Promise<void> {
    if (this.service) await closeQuietly(this.service);
    this.service = undefined;
  }
}

export async function readDocument(platform: Platform, bytes: Uint8Array, doc: PDFDocumentProxy, options: ReadOptions): Promise<ReadResult> {
  const numbers = (options.pages ?? Array.from({ length: doc.numPages }, (_, i) => i + 1)).filter(n => n >= 1 && n <= doc.numPages);
  const visible = await pagesWithVisibleText(bytes).catch(() => [] as boolean[]);
  const ocrService = new BudgetedOcr(platform, options.workers, options.budgetSeconds);
  const pages: PageRead[] = [];
  const timedOut: number[] = [];
  try {
    for (const n of numbers) {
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
      try {
        if (visible[n - 1]) {
          analysis.words = await extractTextLayerWords(page);
          analysis.hasTextLayer = analysis.words.length > 0;
          source = 'textLayer';
        } else {
          ocr = await ocrService.page(page, options.ocr);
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
        } catch { evidence = {}; }
      }
      const layout = layoutPage(analysis, { ...evidence, kind: options.kind });
      analysis.blocks = layout.blocks;
      page.cleanup();
      const laid: LaidOutPage = { analysis, layout, fromOcr: source === 'ocr', hiddenTextIgnored: false, evidence };
      const ms = Date.now() - started;
      pages.push({ pageNumber: n, source, ms, words: analysis.words.length, ocr, laid, error });
      options.note?.(`page ${n}: ${source}, ${analysis.words.length} words, ${(ms / 1000).toFixed(1)} s${error ? ` (${error})` : ''}`);
    }
  } finally {
    await ocrService.close();
  }
  const kind = options.kind !== 'auto' ? options.kind : guessKind(pages.map(p => p.laid));
  const relaid = relayout(pages.map(p => p.laid), kind);
  relaid.forEach((l, i) => { pages[i].laid = l; });
  return { pageCount: doc.numPages, pages, kind, timedOut };
}
