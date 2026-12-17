/**
 * Sparse-text sweep for pages the column pass leaves nearly empty (covers,
 * plates, labels, stamps on textured paper). The column finder works on
 * ruled-up text; a label on a dark marbled board, a library stamp or a bar-code
 * caption has no columns, so the sweep reads the whole page in Tesseract's
 * sparse-text mode at an enlarged scale and keeps only confident words that
 * the column pass did not already read.
 */
import type { Box, Word } from '../doc/model';
import { iou } from '../doc/model';
import { grayToCanvas, resizeGray, type GrayImage } from '../imaging/gray';
import type { OcrBlock } from '../imaging/ocr';
import type { Platform } from '../platform/types';
import { PSM, type OcrService } from './service';

export interface SweepOptions {
  /** Run only when the column pass found fewer words than this. Default 40. */
  maxExistingWords?: number;
  /** Keep words at or above this confidence. Default 85. */
  minConfidence?: number;
  /** Shortest word kept (letters). Default 3. */
  minLetters?: number;
  /** Largest enlarged image, pixels. Default 40 million. */
  maxPixels?: number;
}

/** Share of dark pixels (below 110) in the page. */
function inkShare(g: GrayImage): number {
  let n = 0;
  for (let i = 0; i < g.data.length; i += 3) if (g.data[i] < 110) n++;
  return n / Math.max(1, g.data.length / 3);
}

function centerIn(w: Word, b: Box): boolean {
  const cx = w.box.x + w.box.w / 2, cy = w.box.y + w.box.h / 2;
  return cx >= b.x && cx <= b.x + b.w && cy >= b.y && cy <= b.y + b.h;
}

/** Words read by the sweep that the column pass did not find. Returns a block (possibly with no words). */
export async function sparseSweep(
  service: OcrService,
  platform: Platform,
  page: GrayImage,
  existing: readonly Word[],
  options: SweepOptions = {},
): Promise<OcrBlock | undefined> {
  if (existing.length >= (options.maxExistingWords ?? 40)) return undefined;
  if (inkShare(page) < 0.0005) return undefined; // blank page
  const minConf = options.minConfidence ?? 85;
  const minLetters = options.minLetters ?? 3;
  const cap = Math.sqrt((options.maxPixels ?? 40_000_000) / (page.width * page.height));
  const scales = [...new Set([Math.min(2.2, cap), Math.min(2.2, cap) * 0.6].map(s => Math.round(s * 100) / 100))].filter(s => s >= 0.5);
  const found: Word[] = [];
  for (const scale of scales) {
    const img = Math.abs(scale - 1) < 0.04 ? page : resizeGray(page, scale);
    const effDpi = page.dpi * (img.dpi / page.dpi);
    const raw = await service.recognizeCanvas(grayToCanvas(platform, img), effDpi, { psm: PSM.SPARSE_TEXT });
    for (const w of raw) {
      if (w.confidence < minConf) continue;
      const letters = (w.text.match(/[A-Za-z]/g) ?? []).length;
      if (letters < minLetters || letters < w.text.length * 0.8) continue;
      if (existing.some(e => centerIn(w, e.box) || iou(w.box, e.box) > 0.2)) continue;
      const dup = found.findIndex(f => iou(f.box, w.box) > 0.3);
      if (dup >= 0) { if (found[dup].confidence < w.confidence) found[dup] = w; continue; }
      found.push(w);
    }
  }
  if (!found.length) return undefined;
  const x0 = Math.min(...found.map(w => w.box.x)), y0 = Math.min(...found.map(w => w.box.y));
  const x1 = Math.max(...found.map(w => w.box.x + w.box.w)), y1 = Math.max(...found.map(w => w.box.y + w.box.h));
  found.sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
  return { box: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, words: found, text: found.map(w => w.text).join(' '), psm: PSM.SPARSE_TEXT, scale: scales[0] };
}
