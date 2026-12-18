import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { OcrService } from '../ocr/service';
import type { Platform } from '../platform/types';
import { ocrPageEnhanced, type EnhancedOcrOptions, type EnhancedOcrResult } from './ocr';

/** Reads the given 1-based pages one after the other (blocks within a page run in parallel on the service's workers). */
export async function ocrPages(
  platform: Platform,
  service: OcrService,
  doc: PDFDocumentProxy,
  pages: number[],
  options: EnhancedOcrOptions = {},
  onPage?: (pageNumber: number, result: EnhancedOcrResult, ms: number) => void,
): Promise<Map<number, EnhancedOcrResult>> {
  const out = new Map<number, EnhancedOcrResult>();
  for (const n of pages) {
    const started = Date.now();
    const page = await doc.getPage(n);
    const result = await ocrPageEnhanced(service, platform, page, options);
    page.cleanup();
    out.set(n, result);
    onPage?.(n, result, Date.now() - started);
  }
  return out;
}
