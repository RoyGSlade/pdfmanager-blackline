/**
 * Document-level layout: reads each page's words (text layer for born-digital
 * pages, OCR from the page image for scans), adds image evidence (rules, frames,
 * pictures), and lays the page out. Shared by the CLI commands and tests.
 */
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { analyzeDocument } from '../doc/analyze';
import type { PageAnalysis } from '../doc/model';
import type { OcrService } from '../ocr/service';
import { renderPageToCanvas } from '../platform/render';
import type { Platform } from '../platform/types';
import { layoutPage, type LayoutOptions, type PageKind, type PageLayout } from './page';
import { detectKind, type KindGuess } from './kind';
import { detectRules, dropTextRules, findFrames, findInkRegions } from './rules';
import { rgbaToGray } from '../imaging/gray';
import { segmentNewspaperPage } from './newspaperBlocks';
import type { ImageBlock } from './page';

/**
 * pdf.js operator codes (stable across builds of the same version; a unit test
 * compares them with the installed library so drift is noticed).
 */
export const PDFJS_OPS = { setTextRenderingMode: 38, paintImageXObject: 85, paintInlineImageXObject: 86, paintImageMaskXObject: 83, paintImageXObjectRepeat: 88 } as const;

/**
 * A scan with a hidden text layer (Internet Archive, Google Books): the page
 * paints an image and also shows text in rendering mode 3 (invisible). The
 * hidden text must not be used as the text source of a scored output.
 */
export async function pageHasHiddenText(page: PDFPageProxy): Promise<boolean> {
  const ops = await page.getOperatorList();
  let invisible = false;
  let image = false;
  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i];
    if (fn === PDFJS_OPS.setTextRenderingMode && ops.argsArray[i]?.[0] === 3) invisible = true;
    else if (fn === PDFJS_OPS.paintImageXObject || fn === PDFJS_OPS.paintInlineImageXObject || fn === PDFJS_OPS.paintImageMaskXObject || fn === PDFJS_OPS.paintImageXObjectRepeat) image = true;
    if (invisible && image) return true;
  }
  return false;
}

export type OcrChoice = 'auto' | 'force' | 'off';

export interface ReadPagesOptions {
  /** 1-based pages; default all. */
  pages?: number[];
  /** 'auto': OCR scans (also scans with a hidden layer, which is ignored) and text-less pages; 'force': always OCR; 'off': use whatever text layer exists. */
  ocr?: OcrChoice;
  dpi?: number;
  psm?: number;
  ocrService?: OcrService;
  /** Add image evidence (rules, frames, pictures). Default true. */
  imageEvidence?: boolean;
  /** Resolution of the evidence render. Default 100. */
  evidenceDpi?: number;
  kind?: PageKind;
  /**
   * Newspaper pages: cut broadsheet pages into blocks from the page image (default off). The block manifest (`layout`, Page layout)
   * asks for it; the reading order used to make text (`reflow`, Read as text) keeps growing blocks from the words, which read
   * measurably better (NEWS-03: Kendall tau 0.72 against 0.46).
   */
  imageBlocks?: boolean;
  /** Newspaper pages: join each printed column's running text by the detected column grid (see LayoutOptions.columnGrid). Default off. */
  columnGrid?: boolean;
  onPage?: (info: { pageNumber: number; scanned: boolean; words: number }) => void;
}

export interface LaidOutPage {
  analysis: PageAnalysis;
  layout: PageLayout;
  /** True when the words came from OCR of the page image. */
  fromOcr: boolean;
  /** The page had a hidden text layer that was ignored. */
  hiddenTextIgnored: boolean;
  /** Image evidence used for the layout, kept so the page can be laid out again with another kind. */
  evidence: Pick<LayoutOptions, 'rules' | 'frames' | 'inkRegions' | 'imageBlocks'>;
}

/** Lays the pages out again with a different document kind (cheap: words and evidence are reused). */
export function relayout(pages: LaidOutPage[], kind: PageKind, extra: Pick<LayoutOptions, 'columnGrid'> = {}): LaidOutPage[] {
  return pages.map(p => {
    const layout = layoutPage(p.analysis, { ...p.evidence, kind, ...extra });
    p.analysis.blocks = layout.blocks;
    return { ...p, layout };
  });
}

/** Broadsheet-sized pages are cut into blocks from the page image (columns, rules, headlines, boxed ads) before any word is read. */
export const BROADSHEET = { minWidth: 800, minHeight: 1000 } as const;

/**
 * Block boxes found on the page image by the newspaper segmenter, or undefined for a page that is not broadsheet-sized (or
 * when the render fails). The render is sized so the page is about 1200 pixels wide, whatever its point size.
 */
export async function newspaperImageBlocks(platform: Platform, page: PDFPageProxy, width: number, height: number): Promise<ImageBlock[] | undefined> {
  if (width < BROADSHEET.minWidth || height < BROADSHEET.minHeight) return undefined;
  try {
    const dpi = Math.max(60, Math.min(150, Math.round((72 * 1200) / width)));
    const canvas = await renderPageToCanvas(platform, page, dpi);
    const gray = rgbaToGray(platform.canvasToImage(canvas, dpi));
    return segmentNewspaperPage(gray).blocks.map(b => ({ type: b.label === 'pageNumber' ? 'pageNumber' : b.label, box: b.box }));
  } catch {
    return undefined;
  }
}

/** Reads and lays out pages. Pages are processed one at a time to bound memory. */
export async function layoutPages(doc: PDFDocumentProxy, platform: Platform, options: ReadPagesOptions = {}): Promise<LaidOutPage[]> {
  const mode = options.ocr ?? 'auto';
  const numbers = (options.pages ?? Array.from({ length: doc.numPages }, (_, i) => i + 1)).filter(n => n >= 1 && n <= doc.numPages);
  const out: LaidOutPage[] = [];
  for (const n of [...new Set(numbers)].sort((a, b) => a - b)) {
    const page = await doc.getPage(n);
    const hidden = mode === 'off' ? false : await pageHasHiddenText(page);
    const ocrMode = mode === 'off' ? 'off' : hidden || mode === 'force' ? 'force' : 'auto';
    const analysis = (await analyzeDocument(doc, { pages: [n], ocr: ocrMode, dpi: options.dpi ?? 300, psm: options.psm, ocrService: options.ocrService })).pages[0];
    if (hidden || mode === 'force') {
      analysis.words = analysis.words.filter(w => w.source === 'ocr');
      analysis.hasTextLayer = false;
    }
    const fromOcr = analysis.words.some(w => w.source === 'ocr');
    let evidence: LaidOutPage['evidence'] = {};
    if (options.imageEvidence !== false && analysis.words.length) {
      const dpi = options.evidenceDpi ?? 100;
      const canvas = await renderPageToCanvas(platform, page, dpi);
      const image = platform.canvasToImage(canvas, dpi);
      const rules = dropTextRules(detectRules(image), analysis.words);
      evidence = { rules, frames: findFrames(rules, analysis.width, analysis.height), inkRegions: findInkRegions(image, analysis.words) };
      if (options.imageBlocks === true) {
        const imageBlocks = await newspaperImageBlocks(platform, page, analysis.width, analysis.height);
        if (imageBlocks) evidence.imageBlocks = imageBlocks;
      }
    }
    const layout = layoutPage(analysis, { ...evidence, kind: options.kind ?? 'auto', ...(options.columnGrid ? { columnGrid: true } : {}) });
    analysis.blocks = layout.blocks;
    page.cleanup();
    out.push({ analysis, layout, fromOcr, hiddenTextIgnored: hidden, evidence });
    options.onPage?.({ pageNumber: n, scanned: fromOcr, words: analysis.words.length });
  }
  return out;
}

/** Guess the document kind from laid-out pages (page structure only). See kind.ts for what each answer means and why. */
export function guessKind(pages: readonly LaidOutPage[]): Exclude<PageKind, 'auto'> {
  return detectKind(pages).kind;
}

/** The same guess with a confidence (0 to 1), a label and a plain reason the app can show. */
export function guessKindDetailed(pages: readonly LaidOutPage[]): KindGuess {
  return detectKind(pages);
}
