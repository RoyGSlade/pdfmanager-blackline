/**
 * Reads a PDF into StructurePages: decides per page whether the words come from
 * the PDF's own text layer (born-digital) or from OCR (scans). A scan is a page
 * where one picture covers most of the page; its hidden text layer (Internet
 * Archive, Google Books) is deliberately ignored, the text comes from the pixels.
 */
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { Box, Word } from '../doc/model';
import { MIN_TEXT_LAYER_WORDS } from '../doc/analyze';
import { extractTextLayerWords } from '../ocr/textLayer';
import type { OcrService } from '../ocr/service';
import type { StructureDoc, StructurePage, StyleRun } from './types';

/** The pdf.js operator numbers used here (pass `pdfjs.OPS`). */
export interface PdfOps {
  save: number;
  restore: number;
  transform: number;
  paintImageXObject: number;
  paintInlineImageXObject: number;
  paintImageXObjectRepeat?: number;
  paintJpegXObject?: number;
}

export interface ReadStructureOptions {
  /** 1-based pages to read. Default all. */
  pages?: number[];
  /** Needed for scans. */
  ocrService?: OcrService;
  /** OCR render dpi. Default: chosen per page so the page renders about 1700 px wide (150 to 300 dpi); small book pages get more, letter pages 200. */
  dpi?: number;
  /** Tesseract page segmentation mode. Default 3. */
  psm?: number;
  /** pdf.js OPS table. Without it every page with a text layer counts as digital. */
  ops?: PdfOps;
  /** A page where one picture covers at least this share of the page counts as a scan. Default 0.6. */
  scanCoverage?: number;
  /** Treat every page as a scan (OCR everything). */
  forceOcr?: boolean;
  onPage?: (page: StructurePage) => void;
}

type M = [number, number, number, number, number, number];
const mul = (a: M, b: M): M => [
  a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
  a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
  a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5],
];

/** Boxes (page points, origin top-left) of every picture painted on the page. */
export async function pictureBoxes(page: PDFPageProxy, ops: PdfOps): Promise<Box[]> {
  const list = await page.getOperatorList();
  const viewport = page.getViewport({ scale: 1 });
  const base = viewport.transform as M;
  const stack: M[] = [];
  let ctm: M = [1, 0, 0, 1, 0, 0];
  const boxes: Box[] = [];
  const imageOps = new Set([ops.paintImageXObject, ops.paintInlineImageXObject, ops.paintImageXObjectRepeat, ops.paintJpegXObject].filter((n): n is number => typeof n === 'number'));
  for (let i = 0; i < list.fnArray.length; i++) {
    const fn = list.fnArray[i];
    if (fn === ops.save) stack.push(ctm);
    else if (fn === ops.restore) ctm = stack.pop() ?? ctm;
    else if (fn === ops.transform) ctm = mul(ctm, list.argsArray[i] as M);
    else if (imageOps.has(fn)) {
      const m = mul(base, ctm);
      // The picture occupies the unit square under m.
      const xs = [m[4], m[4] + m[0], m[4] + m[2], m[4] + m[0] + m[2]];
      const ys = [m[5], m[5] + m[1], m[5] + m[3], m[5] + m[1] + m[3]];
      const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
      boxes.push({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
    }
  }
  return boxes;
}

function boxArea(b: Box): number { return Math.max(0, b.w) * Math.max(0, b.h); }

/** Share of the page covered by its largest picture. */
export function largestPictureShare(boxes: Box[], width: number, height: number): number {
  const page = width * height;
  return page > 0 ? Math.max(0, ...boxes.map(b => Math.min(1, boxArea(b) / page))) : 0;
}

const BOLD = /bold|black|heavy|semibold|demi/i;
const ITALIC = /italic|oblique|slanted|-it\b|,it\b/i;

/** Font style per text item of a born-digital page. */
export async function extractStyleRuns(page: PDFPageProxy): Promise<StyleRun[]> {
  const viewport = page.getViewport({ scale: 1 });
  const vt = viewport.transform as number[];
  const content = await page.getTextContent();
  const styles = content.styles as Record<string, { fontFamily?: string }>;
  const runs: StyleRun[] = [];
  for (const item of content.items as Array<{ str?: string; fontName?: string; width: number; transform: number[] }>) {
    if (!item.str || !item.str.trim() || !item.transform) continue;
    const real = realFontName(page, item.fontName) ?? '';
    const family = styles[item.fontName ?? '']?.fontFamily ?? '';
    const name = `${real} ${family}`;
    const m = [
      vt[0] * item.transform[0] + vt[2] * item.transform[1], vt[1] * item.transform[0] + vt[3] * item.transform[1],
      vt[0] * item.transform[2] + vt[2] * item.transform[3], vt[1] * item.transform[2] + vt[3] * item.transform[3],
      vt[0] * item.transform[4] + vt[2] * item.transform[5] + vt[4], vt[1] * item.transform[4] + vt[3] * item.transform[5] + vt[5],
    ];
    const size = Math.hypot(m[2], m[3]) || 1;
    const dir = Math.hypot(m[0], m[1]) || 1;
    const w = item.width * (dir / (Math.hypot(item.transform[0], item.transform[1]) || 1));
    runs.push({
      box: { x: m[4], y: m[5] - size * 0.8, w, h: size },
      bold: BOLD.test(name),
      italic: ITALIC.test(name),
      size: Math.round(size * 100) / 100,
    });
  }
  return runs;
}

function realFontName(page: PDFPageProxy, id?: string): string | undefined {
  if (!id) return undefined;
  try {
    const objs = page.commonObjs as unknown as { has(id: string): boolean; get(id: string): { name?: string } | undefined };
    if (objs.has(id)) return objs.get(id)?.name;
  } catch { /* font object not loaded yet */ }
  return undefined;
}

/** Render dpi that gives a page about 1700 px across, within 150 to 300. */
export function autoDpi(widthPt: number): number {
  return Math.max(150, Math.min(300, Math.round((1700 * 72) / Math.max(1, widthPt) / 10) * 10));
}

/** Reads the whole document (or the chosen pages) into StructurePages. */
export async function readStructure(doc: PDFDocumentProxy, options: ReadStructureOptions = {}): Promise<StructureDoc> {
  const wanted = (options.pages ?? Array.from({ length: doc.numPages }, (_, i) => i + 1)).filter(n => n >= 1 && n <= doc.numPages);
  const coverage = options.scanCoverage ?? 0.6;
  const pages: StructurePage[] = [];
  for (const pageNumber of [...new Set(wanted)].sort((a, b) => a - b)) {
    const page = await doc.getPage(pageNumber);
    const viewport = page.getViewport({ scale: 1 });
    const width = Math.round(viewport.width * 100) / 100;
    const height = Math.round(viewport.height * 100) / 100;
    const textWords = await extractTextLayerWords(page);
    const hasText = textWords.length >= MIN_TEXT_LAYER_WORDS;
    const pics = options.ops ? await pictureBoxes(page, options.ops) : [];
    const isScan = options.forceOcr === true || (options.ops !== undefined && largestPictureShare(pics, width, height) >= coverage) || !hasText;
    const base = { pageNumber, width, height, rotation: ((page.rotate % 360) + 360) % 360, blocks: [] };
    let out: StructurePage;
    if (isScan) {
      if (!options.ocrService) throw new Error('This PDF has scanned pages; an OCR service is needed to read them.');
      const dpi = options.dpi ?? autoDpi(width);
      const result = await options.ocrService.ocrPage(page, { dpi, psm: options.psm });
      const words: Word[] = result.words.filter(w => /[\p{L}\p{N}]/u.test(w.text));
      out = { ...base, kind: words.length ? 'scan' : 'blank', hasTextLayer: false, words, ocrDpi: dpi, ocrPsm: result.psm };
      if (words.length) out.ocrMeanConfidence = Math.round(result.meanConfidence * 100) / 100;
    } else {
      const runs = await extractStyleRuns(page);
      const big = new Set(pics.filter(b => boxArea(b) / (width * height) >= coverage).map(b => b));
      out = {
        ...base, kind: 'digital', hasTextLayer: true, words: textWords, styleRuns: runs,
        imageBoxes: pics.filter(b => !big.has(b) && b.w > 20 && b.h > 20),
      };
    }
    page.cleanup();
    pages.push(out);
    options.onPage?.(out);
  }
  return { pageCount: doc.numPages, pages, units: 'pt-top-left' };
}
