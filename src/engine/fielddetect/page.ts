import type { PDFPageProxy } from 'pdfjs-dist';
import type { Word } from '../doc/model';
import { createOcrService, type OcrService } from '../ocr/service';
import { extractTextLayerWords } from '../ocr/textLayer';
import type { Platform } from '../platform/types';
import { detectFields, type DetectedField, type DetectOptions } from './detect';
import { looksScanned, rasterStructure } from './raster';
import type { LevelFrame } from './rasterstruct';
import { extractVectors, mergeRules } from './vector';

export interface PageDetection {
  /** 1-based page number. */
  page: number;
  /** Page size in points after rotation. */
  width: number;
  height: number;
  /** 'vector' when the page's own lines were used, 'raster' when they were read from pixels. */
  lines: 'vector' | 'raster';
  /** 'textLayer' or 'ocr'. */
  words: 'textLayer' | 'ocr';
  fields: DetectedField[];
}

export interface DetectPageOptions extends DetectOptions {
  /** OCR for pages without a text layer: 'auto' (default) or 'off'. */
  ocr?: 'auto' | 'off';
  ocrService?: OcrService;
  /** OCR resolution (default 200). */
  ocrDpi?: number;
}

/** PDF user-space rectangle [x1, y1, x2, y2] (origin bottom-left, unrotated) for a top-left page box. */
export function toPdfRect(page: PDFPageProxy, box: { x: number; y: number; w: number; h: number }): [number, number, number, number] {
  const viewport = page.getViewport({ scale: 1 });
  const [ax, ay] = viewport.convertToPdfPoint(box.x, box.y) as [number, number];
  const [bx, by] = viewport.convertToPdfPoint(box.x + box.w, box.y + box.h) as [number, number];
  return [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)];
}

/** A box found in the levelled frame, as the axis-aligned bounds of its corners in the stored scan. */
function boxToPage(frame: LevelFrame, b: { x: number; y: number; w: number; h: number }) {
  const pts = [frame.toPage(b.x, b.y), frame.toPage(b.x + b.w, b.y), frame.toPage(b.x, b.y + b.h), frame.toPage(b.x + b.w, b.y + b.h)];
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/** Finds the slots on one page. Works from the page's drawing and text only. */
export async function detectPage(platform: Platform, page: PDFPageProxy, pageNumber: number, options: DetectPageOptions = {}): Promise<PageDetection> {
  const vec = await extractVectors(page);
  let linesFrom: PageDetection['lines'] = 'vector';
  let frame: LevelFrame | undefined;
  if (looksScanned(vec)) {
    const st = await rasterStructure(platform, page);
    vec.rules = mergeRules([...vec.rules, ...st.rules]);
    vec.rects.push(...st.rings);
    frame = st.frame.angle === 0 ? undefined : st.frame;
    linesFrom = 'raster';
  }
  let words: Word[] = await extractTextLayerWords(page);
  let wordsFrom: PageDetection['words'] = 'textLayer';
  if (words.length < 3 && (options.ocr ?? 'auto') === 'auto') {
    const service = options.ocrService ?? createOcrService(platform, { maxWorkers: 2 });
    try {
      words = (await service.ocrPage(page, { dpi: options.ocrDpi ?? 200, psm: 11 })).words;
      wordsFrom = 'ocr';
    } finally {
      if (!options.ocrService) await service.close();
    }
  }
  // A tilted scan is read in its levelled frame; the words move with it.
  if (frame) words = words.map(w => { const [x, y] = frame!.toLevel(w.box.x + w.box.w / 2, w.box.y + w.box.h / 2); return { ...w, box: { x: x - w.box.w / 2, y: y - w.box.h / 2, w: w.box.w, h: w.box.h } }; });
  // OCR reads empty tick boxes and circles as stray letters; a mark inside a ring is the ring's own ink.
  if (linesFrom === 'raster') words = words.filter(w => !vec.rects.some(r => r.stroked && r.w <= 30 && w.box.w <= r.w * 1.4 && w.box.h <= r.h * 1.4 && w.box.x + w.box.w / 2 > r.x && w.box.x + w.box.w / 2 < r.x + r.w && w.box.y + w.box.h / 2 > r.y && w.box.y + w.box.h / 2 < r.y + r.h));
  const fields = detectFields(vec, words, pageNumber, options);
  if (frame) for (const f of fields) { f.box = boxToPage(frame, f.box); if (f.cell) f.cell = boxToPage(frame, f.cell); }
  for (const f of fields) f.pdfRect = toPdfRect(page, f.box);
  return { page: pageNumber, width: vec.width, height: vec.height, lines: linesFrom, words: wordsFrom, fields };
}
