/**
 * Reading the words in a page's pixels for redaction. A scan often has a small picture of the content in the middle of a
 * big page, and a page-wide read at a fixed size misses most of it. The page is rendered once, cropped to where the ink is,
 * and read in several layouts; every pass is kept, because each one finds words the others miss.
 */
import type { PDFPageProxy } from 'pdfjs-dist';
import type { Box, Word } from '../doc/model';
import type { OcrService } from '../ocr/service';
import { renderPageToCanvas } from '../platform/render';
import type { Platform, PlatformCanvas } from '../platform/types';

/** Tesseract layouts tried on every region: block of text, sparse text, automatic. */
export const PIXEL_PASSES = [6, 11, 3] as const;

/** Where the ink is on a rendered canvas, in canvas pixels (undefined: blank page). */
export function inkBox(canvas: PlatformCanvas, threshold = 215): { x: number; y: number; w: number; h: number } | undefined {
  const ctx = canvas.getContext('2d') as { getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray } };
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const W = canvas.width, H = canvas.height;
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  // A speck of dust is not content: a row or column counts when it has a few dark pixels.
  const rows = new Uint32Array(H), cols = new Uint32Array(W);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      if ((data[i] + data[i + 1] + data[i + 2]) / 3 < threshold) { rows[y]++; cols[x]++; }
    }
  }
  const need = 3;
  for (let y = 0; y < H; y++) if (rows[y] >= need) { y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  for (let x = 0; x < W; x++) if (cols[x] >= need) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); }
  if (x1 < 0 || y1 < 0) return undefined;
  const m = Math.round(Math.min(W, H) * 0.01) + 4;
  const x = Math.max(0, x0 - m), y = Math.max(0, y0 - m);
  return { x, y, w: Math.min(W, x1 + m) - x, h: Math.min(H, y1 + m) - y };
}

/**
 * Reads a page, or regions of it (`crops` in display points; undefined = the whole page), in several passes each.
 * Returns, per crop, the words of each pass in display points. The page is rendered once, capped to a size OCR can afford.
 */
export async function readPixels(platform: Platform, service: OcrService, page: PDFPageProxy, crops: (Box | undefined)[], dpiWanted = 300, extraDpis: number[] = []): Promise<Word[][][]> {
  const base = page.getViewport({ scale: 1 });
  const cap = (4500 * 72) / Math.max(base.width, base.height);
  const result: Word[][][] = crops.map(() => []);
  // Tesseract reads the same ink differently at different sizes (a low-resolution scan enlarged to 300 dpi can read worse than the page at its own
  // resolution), so each extra size adds its passes to the same lists.
  const sizes = [dpiWanted, ...extraDpis.filter(d => Math.abs(d - dpiWanted) > 0.15 * dpiWanted)];
  for (const wanted of sizes) {
    const dpi = Math.min(wanted, cap);
    const canvas = await renderPageToCanvas(platform, page, dpi);
    const k = dpi / 72;
    const ink = inkBox(canvas);
    for (let ci = 0; ci < crops.length; ci++) {
      const requested = crops[ci];
      if (!ink) continue;
      const area = requested ? { x: requested.x * k, y: requested.y * k, w: requested.w * k, h: requested.h * k } : { x: 0, y: 0, w: canvas.width, h: canvas.height };
      const x0 = Math.max(area.x, ink.x), y0 = Math.max(area.y, ink.y);
      const x1 = Math.min(area.x + area.w, ink.x + ink.w), y1 = Math.min(area.y + area.h, ink.y + ink.h);
      if (x1 - x0 < 4 || y1 - y0 < 4) continue;
      const crop: Box = { x: x0 / k, y: y0 / k, w: (x1 - x0) / k, h: (y1 - y0) / k };
      for (const psm of PIXEL_PASSES) result[ci].push(await service.recognizeCanvas(canvas, dpi, { psm, crop }));
    }
  }
  return result;
}
