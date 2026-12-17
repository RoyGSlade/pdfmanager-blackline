/**
 * Column-aware, preprocessed OCR. The cleaned pixels feed Tesseract only; the
 * caller's page (and any PDF it came from) is never touched.
 *
 * Steps per page: render -> deskew -> background / bleed-through clean-up ->
 * despeckle -> split into column blocks -> per block: upscale tiny print to an
 * effective 300+ dpi, pick a page-segmentation mode, read -> map back to the
 * original page frame -> code-aware post-correction.
 */
import type { PDFPageProxy } from 'pdfjs-dist';
import { groupWordsIntoLines, iou, meanConfidence, unionBox, type Box, type Word } from '../doc/model';
import type { OcrService } from '../ocr/service';
import { PSM } from '../ocr/service';
import { renderPageToCanvas } from '../platform/render';
import type { Platform } from '../platform/types';
import { xyCutSplitter, type ColumnSplitter } from './columns';
import { canvasToGray, cropGray, grayToCanvas, histogram, padGray, resizeGray, type GrayImage, type Rect } from './gray';
import { despeckle, medianGlyphHeight, normalizeBackground, rotateGray, shearGray, speckleLimit, suppressBleed } from './ops';
import { correctWords } from './postcorrect';
import { estimateShear, estimateSkew } from './skew';

export interface EnhancedOcrOptions {
  /** Render resolution for the working image. Default: 300, lowered so the page is at most 3000 px wide (broadsheet scans are about 200 dpi at source; reading them at 200 measured better than 300). */
  dpi?: number;
  /** Largest working image in pixels; the render dpi is lowered to fit. Default 40 million. */
  maxPixels?: number;
  /** Straighten the page before reading. Default true. */
  deskew?: boolean;
  /** Skew smaller than this many degrees is left alone. Default 0.15. */
  minSkewDeg?: number;
  /** Column finder; false reads the whole page as one block. Default `xyCutSplitter()`. */
  columns?: ColumnSplitter | false;
  /** Straighten sideways drift of the columns before finding them. Default true. */
  deshear?: boolean;
  /** Smallest drift (pixels sideways per pixel down) that is corrected. Default 0.002. */
  minShear?: number;
  /** Median glyph height (px) the reader should see. Default 22; smaller print is scaled up. */
  targetGlyphPx?: number;
  /** Most the print is enlarged. Default 2.5. */
  maxUpscale?: number;
  /** Drop words below this confidence. Default 10. */
  minConfidence?: number;
  /** Apply the code-aware corrections. Default true. */
  postCorrect?: boolean;
  /** Force the page-segmentation mode of every block (default: chosen per block). */
  psm?: number;
  /** Remove specks before reading. Default false: it cost CER on thin 1-bit print (measured). */
  despeckle?: boolean;
  /** Tall blocks are read in stacked chunks of about this many inches, cut at the emptiest text row. Default 3 (round 4: 3 inches instead of 1.5 cut column reads by about a third and left NEWS-01 CER 0.0885 -> 0.0704 and every other OCR goal unchanged; 3.5 was measured worse earlier). */
  maxChunkIn?: number;
  /** Skip blocks darker than this share of ink (photos, solid ads). Default 0.5. */
  maxInkShare?: number;
}

export interface OcrBlock {
  /** Block rectangle in page points (original page frame, origin top-left). */
  box: Box;
  words: Word[];
  /** Text of the block, lines joined with newlines. */
  text: string;
  psm: number;
  /** Scale applied to this block's pixels before reading. */
  scale: number;
}

export interface EnhancedOcrResult {
  /** All words, block by block in reading order, in page points of the original (not deskewed) page. */
  words: Word[];
  blocks: OcrBlock[];
  /** Page skew found, degrees counter-clockwise on screen (0 when none/left alone). */
  skewDeg: number;
  /** Render resolution used. */
  dpi: number;
  meanConfidence: number;
  /** Plain text of the page: blocks in reading order, blank line between blocks. */
  text: string;
}

function inkShare(g: GrayImage, thr: number): number {
  let n = 0;
  for (let i = 0; i < g.data.length; i++) if (g.data[i] < thr) n++;
  return n / Math.max(1, g.data.length);
}

/** True for images that are already (nearly) black and white, e.g. CCITT / JBIG2 scans. */
function isNearlyBilevel(g: GrayImage): boolean {
  const h = histogram(g);
  let mid = 0;
  for (let i = 40; i < 215; i++) mid += h[i];
  return mid / g.data.length < 0.12;
}

/** Cuts a tall block into chunks at the row of least ink near each target boundary (never through a text line if a gap exists). */
export function chunkTall(g: GrayImage, rect: Rect, maxIn: number): Rect[] {
  const maxPx = Math.round(maxIn * g.dpi);
  if (rect.h <= maxPx * 1.25) return [rect];
  const x0 = Math.floor(rect.x);
  const x1 = Math.min(g.width, Math.ceil(rect.x + rect.w));
  const y0 = Math.floor(rect.y);
  const y1 = Math.min(g.height, Math.ceil(rect.y + rect.h));
  const rowInk = (y: number) => { let n = 0; for (let x = x0; x < x1; x++) if (g.data[y * g.width + x] < 110) n++; return n; };
  const out: Rect[] = [];
  let top = y0;
  while (y1 - top > maxPx * 1.25) {
    const target = top + maxPx;
    let best = target;
    let bestInk = Infinity;
    for (let y = target - Math.round(g.dpi * 0.4); y <= target + Math.round(g.dpi * 0.4) && y < y1; y++) {
      const n = rowInk(y);
      if (n < bestInk) { bestInk = n; best = y; }
    }
    out.push({ x: rect.x, y: top, w: rect.w, h: best - top });
    top = best;
  }
  out.push({ x: rect.x, y: top, w: rect.w, h: y1 - top });
  return out;
}

function pickPsm(crop: GrayImage, glyph: number): number {
  const lineHeight = Math.max(10, glyph * 1.9);
  if (crop.height <= lineHeight * 1.7) return PSM.SINGLE_LINE;
  return PSM.SINGLE_COLUMN; // measured: 4 beats 6 on newspaper columns (CER 6% vs 9%)
}

/**
 * Reads a rendered page image. `gray.dpi` must be the resolution it was
 * rendered at. Pure function of the pixels plus the OCR service.
 */
export async function ocrGrayEnhanced(service: OcrService, platform: Platform, gray: GrayImage, options: EnhancedOcrOptions = {}): Promise<EnhancedOcrResult> {
  const minSkew = options.minSkewDeg ?? 0.15;
  const targetGlyph = options.targetGlyphPx ?? 22;
  const maxUp = options.maxUpscale ?? 2.5;
  const minConf = options.minConfidence ?? 10;
  const maxInk = options.maxInkShare ?? 0.5;
  const dpi = gray.dpi;
  const k = 72 / dpi;

  // 1. straighten
  let work = gray;
  let skew = 0;
  if (options.deskew !== false) {
    const s = estimateSkew(gray);
    if (Math.abs(s.angle) >= minSkew && s.confidence > 1.3) {
      skew = s.angle;
      work = rotateGray(gray, -skew);
    }
  }
  // 2. clean paper
  if (!isNearlyBilevel(work)) work = suppressBleed(normalizeBackground(work), 0.6);
  else if (work === gray) work = { ...gray, data: new Uint8Array(gray.data) };
  if (options.despeckle) despeckle(work, speckleLimit(dpi));

  // 3. blocks. Scanned columns often drift sideways down the page while the lines stay level;
  // straighten that so the gutters line up (words are mapped back below).
  const splitter = options.columns === false ? undefined : options.columns ?? xyCutSplitter();
  let shear = 0;
  if (splitter && options.deshear !== false) {
    const sh = estimateShear(work);
    if (Math.abs(sh.slope) >= (options.minShear ?? 0.002) && sh.confidence > 1.15) {
      shear = sh.slope;
      work = shearGray(work, shear);
    }
  }
  const rects: Rect[] = (splitter ? splitter.split(work) : [{ x: 0, y: 0, w: work.width, h: work.height }]).flatMap(r => chunkTall(work, r, options.maxChunkIn ?? 3));

  // 4. read each block
  const cosA = Math.cos((skew * Math.PI) / 180);
  const sinA = Math.sin((skew * Math.PI) / 180);
  const cxPt = ((work.width - 1) / 2) * k;
  const cyPt = ((work.height - 1) / 2) * k;
  const shearCy = ((work.height - 1) / 2) * k;
  const toOriginal = (x0: number, y: number): [number, number] => {
    const x = x0 + shear * (y - shearCy);
    if (skew === 0) return [x, y];
    const dx = x - cxPt;
    const dy = y - cyPt;
    return [cxPt + cosA * dx + sinA * dy, cyPt - sinA * dx + cosA * dy];
  };

  const blocks: OcrBlock[] = await Promise.all(
    rects.map(async (rect): Promise<OcrBlock | undefined> => {
      const crop = cropGray(work, rect);
      if (crop.width < 8 || crop.height < 8) return undefined;
      if (inkShare(crop, 110) > maxInk) return undefined;
      const glyph = medianGlyphHeight(crop, 128);
      const scale = glyph > 0 ? Math.min(maxUp, Math.max(1, targetGlyph / glyph)) : 1;
      const scaled = scale > 1.04 ? resizeGray(crop, scale) : crop;
      const pad = 24;
      const padded = padGray(scaled, pad);
      const psm = options.psm ?? pickPsm(padded, glyph * scale);
      const canvas = grayToCanvas(platform, padded);
      const effDpi = dpi * (scaled === crop ? 1 : scaled.dpi / dpi);
      const raw = await service.recognizeCanvas(canvas, effDpi, { psm });
      const offX = (rect.x * 72) / dpi - (pad * 72) / effDpi;
      const offY = (rect.y * 72) / dpi - (pad * 72) / effDpi;
      let words: Word[] = raw
        .filter(w => w.confidence >= minConf && /[A-Za-z0-9]/.test(w.text))
        .map(w => {
          const cx = w.box.x + w.box.w / 2 + offX;
          const cy = w.box.y + w.box.h / 2 + offY;
          const [ox, oy] = toOriginal(cx, cy);
          const dyBase = w.baseline + offY - cy;
          return { ...w, box: { x: r3(ox - w.box.w / 2), y: r3(oy - w.box.h / 2), w: w.box.w, h: w.box.h }, baseline: r3(oy + dyBase) };
        });
      if (options.postCorrect !== false) words = correctWords(words);
      const lines = groupWordsIntoLines(words);
      const [bx, by] = toOriginal((rect.x + rect.w / 2) * k, (rect.y + rect.h / 2) * k);
      return {
        box: { x: r3(bx - (rect.w * k) / 2), y: r3(by - (rect.h * k) / 2), w: r3(rect.w * k), h: r3(rect.h * k) },
        words,
        text: lines.map(l => l.text).join('\n'),
        psm,
        scale,
      };
    }),
  );
  const done = blocks.filter((b): b is OcrBlock => !!b && b.words.length > 0);
  dedupeOverlaps(done);
  const words = done.flatMap(b => b.words);
  return {
    words,
    blocks: done,
    skewDeg: skew,
    dpi,
    meanConfidence: meanConfidence(words),
    text: done.map(b => b.text).join('\n\n'),
  };
}

/** Renders a PDF.js page (capped at `maxPixels`) and reads it with `ocrGrayEnhanced`. */
export async function ocrPageEnhanced(service: OcrService, platform: Platform, page: PDFPageProxy, options: EnhancedOcrOptions = {}): Promise<EnhancedOcrResult> {
  const vp = page.getViewport({ scale: 1 });
  let dpi = options.dpi ?? Math.max(100, Math.min(300, Math.round(3000 / (vp.width / 72) / 50) * 50));
  const maxPixels = options.maxPixels ?? 40_000_000;
  const px = vp.width * vp.height * (dpi / 72) ** 2;
  if (px > maxPixels) dpi = Math.floor(dpi * Math.sqrt(maxPixels / px));
  const canvas = await renderPageToCanvas(platform, page, dpi);
  const gray = canvasToGray(platform, canvas, dpi);
  return ocrGrayEnhanced(service, platform, gray, options);
}

/** Drops a word that sits mostly on top of an earlier, equal-or-better word (blocks that overlap by a pad read the same ink twice). */
function dedupeOverlaps(blocks: OcrBlock[]): void {
  const kept: Word[] = [];
  for (const b of blocks) {
    b.words = b.words.filter(w => {
      for (const k of kept) {
        if (k.box.x > w.box.x + w.box.w || k.box.x + k.box.w < w.box.x) continue;
        if (iou(k.box, w.box) > 0.5) return false;
      }
      kept.push(w);
      return true;
    });
    b.text = groupWordsIntoLines(b.words).map(l => l.text).join('\n');
  }
}

export { unionBox };

function r3(n: number): number {
  return Math.round(n * 1000) / 1000;
}
