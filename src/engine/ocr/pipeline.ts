/**
 * Full-page reading: the column-aware pass (src/engine/imaging) plus the
 * display-type (headline) pass of this folder, merged in reading order.
 */
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { groupWordsIntoLines, meanConfidence } from '../doc/model';
import { canvasToGray, histogram, type GrayImage } from '../imaging/gray';
import { normalizeBackground, suppressBleed } from '../imaging/ops';
import { ocrGrayEnhanced, type EnhancedOcrOptions, type EnhancedOcrResult } from '../imaging/ocr';
import { renderPageToCanvas } from '../platform/render';
import type { Platform } from '../platform/types';
import { mergeDisplayBlocks, readDisplayBlocks, type DisplayOptions } from './display';
import { buildVocabulary, correctWithVocabulary, type Vocabulary } from './lexicon';
import { sparseSweep, type SweepOptions } from './sweep';
import type { OcrService } from './service';

/** Options of the column pass plus the headline pass (`display: false` turns it off). */
export type FullOcrOptions = EnhancedOcrOptions & { display?: DisplayOptions | false; sweep?: SweepOptions | false };

function isNearlyBilevel(g: GrayImage): boolean {
  const h = histogram(g);
  let mid = 0;
  for (let i = 40; i < 215; i++) mid += h[i];
  return mid / g.data.length < 0.12;
}

/** Reads a rendered page: column pass, then headlines on their own, merged. */
export async function ocrGrayFull(service: OcrService, platform: Platform, gray: GrayImage, options: FullOcrOptions = {}): Promise<EnhancedOcrResult> {
  if (process.env.OCR_OPTS) options = { ...options, ...JSON.parse(process.env.OCR_OPTS) };
  let result = await ocrGrayEnhanced(service, platform, gray, options);
  const clean = isNearlyBilevel(gray) ? gray : suppressBleed(normalizeBackground(gray), 0.6);
  if (options.display !== false && !process.env.NODISP) {
    const vocab = buildVocabulary(result.words);
    const display = await readDisplayBlocks(service, platform, clean, (x, y) => [x, y], { bodyTargetGlyphPx: options.targetGlyphPx, ...(options.display ?? {}) }, result.words, vocab);
    if (display.length) result = withBlocks(result, mergeDisplayBlocks(result.blocks, display));
  }
  if (options.sweep !== false && !process.env.NOSWEEP) {
    const block = await sparseSweep(service, platform, clean, result.words, options.sweep ?? {});
    if (block) result = withBlocks(result, [...result.blocks, block]);
  }
  return result;
}

function withBlocks(base: EnhancedOcrResult, blocks: EnhancedOcrResult['blocks']): EnhancedOcrResult {
  const words = blocks.flatMap(b => b.words);
  return { ...base, blocks, words, meanConfidence: meanConfidence(words), text: blocks.map(b => b.text).join('\n\n') };
}

export async function ocrPageFull(service: OcrService, platform: Platform, page: PDFPageProxy, options: FullOcrOptions = {}): Promise<EnhancedOcrResult> {
  const vp = page.getViewport({ scale: 1 });
  let dpi = options.dpi ?? Math.max(100, Math.min(300, Math.round(3000 / (vp.width / 72) / 50) * 50));
  const maxPixels = options.maxPixels ?? 40_000_000;
  const px = vp.width * vp.height * (dpi / 72) ** 2;
  if (px > maxPixels) dpi = Math.floor(dpi * Math.sqrt(maxPixels / px));
  const canvas = await renderPageToCanvas(platform, page, dpi);
  const gray = canvasToGray(platform, canvas, dpi);
  return ocrGrayFull(service, platform, gray, options);
}

/** Corrects a page's words against a vocabulary: words, block words and texts. */
export function applyVocabulary(result: EnhancedOcrResult, vocab: Vocabulary): EnhancedOcrResult {
  const blocks = result.blocks.map(b => {
    const words = correctWithVocabulary(b.words, vocab);
    return { ...b, words, text: groupWordsIntoLines(words).map(l => l.text).join('\n') };
  });
  const words = blocks.flatMap(b => b.words);
  return { ...result, blocks, words, text: blocks.map(b => b.text).join('\n\n') };
}

/** Same contract as `ocrPages` in imaging/runOcr, with the headline pass added. */
export async function ocrPagesFull(
  platform: Platform,
  service: OcrService,
  doc: PDFDocumentProxy,
  pages: number[],
  options: FullOcrOptions = {},
  onPage?: (pageNumber: number, result: EnhancedOcrResult, ms: number) => void,
): Promise<Map<number, EnhancedOcrResult>> {
  const out = new Map<number, EnhancedOcrResult>();
  for (const n of pages) {
    const started = Date.now();
    const page = await doc.getPage(n);
    const result = await ocrPageFull(service, platform, page, options);
    page.cleanup();
    out.set(n, result);
    onPage?.(n, result, Date.now() - started);
  }
  // The document's own confidently-read words are its dictionary: fix one-letter misreads against it.
  if (options.postCorrect !== false && !process.env.NOLEX && out.size) {
    const vocab = buildVocabulary([...out.values()].flatMap(r => r.words));
    for (const [n, r] of out) out.set(n, applyVocabulary(r, vocab));
  }
  return out;
}
