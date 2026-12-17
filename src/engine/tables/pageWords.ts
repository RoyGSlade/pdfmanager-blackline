/**
 * Words for one page, from the right source. Born-digital pages use the PDF's
 * own text layer. Scans (a page-sized image under the text, e.g. the hidden
 * Internet Archive or Google Books layer) are read by OCR: the old hidden
 * layer is never used for them. Pure TypeScript, no DOM.
 */
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { Box, Word } from '../doc/model';
import type { OcrService } from '../ocr/service';
import { extractTextLayerWords } from '../ocr/textLayer';

export type WordSourceMode = 'auto' | 'text' | 'ocr';

export interface PageWordsOptions {
  /** auto: text layer for born-digital pages, OCR for scans; text: always the text layer; ocr: always OCR. */
  source?: WordSourceMode;
  ocrService?: OcrService;
  dpi?: number;
  psm?: number;
}

export interface PageWords {
  pageNumber: number;
  width: number;
  height: number;
  words: Word[];
  /** What the words were read from. */
  source: 'textLayer' | 'ocr';
  /** True when the page is mostly one big image. */
  isScan: boolean;
}

type OpsTable = Record<string, number>;
let opsPromise: Promise<OpsTable> | undefined;

/** pdf.js operator numbers (they differ between versions, so read them from the library). */
export async function loadOps(): Promise<OpsTable> {
  opsPromise ??= (async () => {
    const isNode = typeof process !== 'undefined' && !!process.versions?.node;
    const spec = isNode ? 'pdfjs-dist/legacy/build/pdf.mjs' : 'pdfjs-dist';
    const lib = (await import(/* @vite-ignore */ spec)) as { OPS: OpsTable };
    return lib.OPS;
  })();
  return opsPromise;
}

/** Boxes (page points, origin top-left) of every image painted on the page. */
export async function imageBoxes(page: PDFPageProxy): Promise<Box[]> {
  const ops = await loadOps();
  const list = await page.getOperatorList();
  const vt = page.getViewport({ scale: 1 }).transform as number[];
  let ctm = [1, 0, 0, 1, 0, 0];
  const stack: number[][] = [];
  const boxes: Box[] = [];
  const imageOps = new Set([ops.paintImageXObject, ops.paintInlineImageXObject, ops.paintImageMaskXObject, ops.paintJpegXObject].filter(v => v !== undefined));
  for (let i = 0; i < list.fnArray.length; i++) {
    const fn = list.fnArray[i];
    if (fn === ops.save) stack.push(ctm);
    else if (fn === ops.restore) ctm = stack.pop() ?? ctm;
    else if (fn === ops.transform) ctm = mul(ctm, list.argsArray[i] as number[]);
    else if (imageOps.has(fn)) {
      // The image fills the unit square under the current matrix.
      const m = mul(vt, ctm);
      const xs = [m[4], m[4] + m[0], m[4] + m[2], m[4] + m[0] + m[2]];
      const ys = [m[5], m[5] + m[1], m[5] + m[3], m[5] + m[1] + m[3]];
      const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
      boxes.push({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
    }
  }
  return boxes;
}

/** Fraction of the page covered by the largest painted image (0..1). */
export async function largestImageCoverage(page: PDFPageProxy): Promise<number> {
  const vp = page.getViewport({ scale: 1 });
  const boxes = await imageBoxes(page);
  return boxes.reduce((m, b) => Math.max(m, (b.w * b.h) / (vp.width * vp.height)), 0);
}

function mul(a: number[], b: number[]): number[] {
  return [
    a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}

/** Words for one page following the source rules above. */
export async function getPageWords(doc: PDFDocumentProxy, pageNumber: number, options: PageWordsOptions = {}): Promise<PageWords> {
  const mode = options.source ?? 'auto';
  const page = await doc.getPage(pageNumber);
  try {
    const vp = page.getViewport({ scale: 1 });
    const width = Math.round(vp.width * 100) / 100;
    const height = Math.round(vp.height * 100) / 100;
    const coverage = mode === 'text' ? 0 : await largestImageCoverage(page);
    const isScan = coverage >= 0.5;
    const useOcr = mode === 'ocr' || (mode === 'auto' && isScan);
    if (useOcr) {
      if (!options.ocrService) throw new Error('This page is a scan and needs OCR, but no OCR service was given.');
      const r = await options.ocrService.ocrPage(page, { dpi: options.dpi ?? 300, psm: options.psm });
      return { pageNumber, width, height, words: r.words, source: 'ocr', isScan };
    }
    const words = await extractTextLayerWords(page);
    return { pageNumber, width, height, words, source: 'textLayer', isScan };
  } finally {
    page.cleanup();
  }
}
