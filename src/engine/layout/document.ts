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
import { detectRules, dropTextRules, findFrames, findInkRegions } from './rules';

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
  evidence: Pick<LayoutOptions, 'rules' | 'frames' | 'inkRegions'>;
}

/** Lays the pages out again with a different document kind (cheap: words and evidence are reused). */
export function relayout(pages: LaidOutPage[], kind: PageKind, extra: Pick<LayoutOptions, 'columnGrid'> = {}): LaidOutPage[] {
  return pages.map(p => {
    const layout = layoutPage(p.analysis, { ...p.evidence, kind, ...extra });
    p.analysis.blocks = layout.blocks;
    return { ...p, layout };
  });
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
    }
    const layout = layoutPage(analysis, { ...evidence, kind: options.kind ?? 'auto', ...(options.columnGrid ? { columnGrid: true } : {}) });
    analysis.blocks = layout.blocks;
    page.cleanup();
    out.push({ analysis, layout, fromOcr, hiddenTextIgnored: hidden, evidence });
    options.onPage?.({ pageNumber: n, scanned: fromOcr, words: analysis.words.length });
  }
  return out;
}

/** Guess the document kind from laid-out pages: newspaper (wide pages, many columns), manual (numbered paragraphs), paper (two columns), else book. */
export function guessKind(pages: readonly LaidOutPage[]): Exclude<PageKind, 'auto'> {
  if (pages.length === 0) return 'book';
  const widths = pages.map(p => p.analysis.width).sort((a, b) => a - b);
  const medianWidth = widths[widths.length >> 1];
  const tallBodies = (p: LaidOutPage) => p.layout.blocks.filter(b => b.type === 'body' && b.lines.length >= 12 && b.box.w < p.analysis.width * 0.3).length;
  const cols = pages.map(tallBodies).sort((a, b) => a - b)[pages.length >> 1];
  if (medianWidth >= 800 && cols >= 3) return 'newspaper';
  if (cols >= 4) return 'newspaper';
  let marker = 0;
  let lines = 0;
  for (const p of pages) {
    for (const b of p.layout.blocks) for (const l of b.lines) {
      lines++;
      if (/^(\d{1,2}\.|[a-z]\.|\(\d{1,2}\)|\([a-z]\))\s+[A-Z]/.test(l.text)) marker++;
    }
  }
  if (lines > 20 && marker / lines >= 0.04) return 'manual';
  const twoCol = pages.filter(p => tallBodies(p) >= 2 && p.analysis.width > p.analysis.height * 0.9).length;
  if (twoCol >= pages.length * 0.5 && medianWidth > 500) return 'paper';
  return 'book';
}
