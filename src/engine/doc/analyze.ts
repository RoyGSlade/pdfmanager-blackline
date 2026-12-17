import type { PDFDocumentProxy } from 'pdfjs-dist';
import { extractTextLayerWords } from '../ocr/textLayer';
import type { OcrService } from '../ocr/service';
import type { DocumentAnalysis, PageAnalysis, Word } from './model';
import { DOC_UNITS, groupWordsIntoLines } from './model';

export type OcrMode = 'auto' | 'force' | 'off';

export interface AnalyzeOptions {
  /** 1-based page numbers to analyse. Default: all. */
  pages?: number[];
  /** 'auto' OCRs pages with no text layer; 'force' always OCRs (text-layer words are kept too); 'off' never. */
  ocr?: OcrMode;
  /** OCR render DPI. Default 300. */
  dpi?: number;
  /** Tesseract page segmentation mode. Default 3. */
  psm?: number;
  /** Needed unless ocr is 'off'. */
  ocrService?: OcrService;
  /** Called after each page. */
  onPage?: (page: PageAnalysis) => void;
}

/** Minimum words for a text layer to count as real (guards against stray invisible glyphs). */
export const MIN_TEXT_LAYER_WORDS = 3;

/** Builds the document model for a PDF: text layer, OCR where needed. Layout `blocks` stay empty (WP2 fills them). */
export async function analyzeDocument(doc: PDFDocumentProxy, options: AnalyzeOptions = {}): Promise<DocumentAnalysis> {
  const mode = options.ocr ?? 'auto';
  const pageNumbers = (options.pages ?? Array.from({ length: doc.numPages }, (_, i) => i + 1))
    .filter(n => n >= 1 && n <= doc.numPages);
  const pages: PageAnalysis[] = [];
  for (const pageNumber of [...new Set(pageNumbers)].sort((a, b) => a - b)) {
    const page = await doc.getPage(pageNumber);
    const viewport = page.getViewport({ scale: 1 });
    const textWords = await extractTextLayerWords(page);
    const hasTextLayer = textWords.length >= MIN_TEXT_LAYER_WORDS;
    const analysis: PageAnalysis = {
      pageNumber,
      width: round(viewport.width),
      height: round(viewport.height),
      rotation: ((page.rotate % 360) + 360) % 360,
      hasTextLayer,
      words: textWords,
      blocks: [],
    };
    const wantOcr = mode === 'force' || (mode === 'auto' && !hasTextLayer);
    if (wantOcr) {
      if (!options.ocrService) throw new Error('OCR requested but no OCR service was given.');
      const result = await options.ocrService.ocrPage(page, { dpi: options.dpi ?? 300, psm: options.psm });
      analysis.words = [...textWords, ...result.words].sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
      analysis.ocrDpi = result.dpi;
      analysis.ocrPsm = result.psm;
      if (result.words.length) analysis.ocrMeanConfidence = round(result.meanConfidence);
    }
    page.cleanup();
    pages.push(analysis);
    options.onPage?.(analysis);
  }
  return { pageCount: doc.numPages, pages, units: DOC_UNITS };
}

/** Plain text of a page's words, line by line. */
export function pageText(page: PageAnalysis, source?: Word['source']): string {
  const words = source ? page.words.filter(w => w.source === source) : page.words;
  return groupWordsIntoLines(words).map(l => l.text).join('\n');
}


function round(n: number): number {
  return Math.round(n * 100) / 100;
}
