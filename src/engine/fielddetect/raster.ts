/**
 * Fallback for scanned pages, which draw no vector lines: render the page and
 * find straight dark runs in the pixels (the Form Doctor's rule finder).
 */
import type { PDFPageProxy } from 'pdfjs-dist';
import { findRules } from '../formDoctor/layout';
import { renderPageToCanvas } from '../platform/render';
import type { Platform } from '../platform/types';
import type { PageVectors, Rule } from './vector';
import { analyseScan, rgbaToGray } from './rasterstruct';

/** Ruled lines found in the rendered pixels, page points, origin top-left. */
export async function rasterRules(platform: Platform, page: PDFPageProxy, dpi = 150): Promise<Rule[]> {
  const canvas = await renderPageToCanvas(platform, page, dpi);
  const image = platform.canvasToImage(canvas, dpi);
  const viewport = page.getViewport({ scale: 1 });
  const rules = findRules({ width: image.width, height: image.height, data: image.getData() }, dpi / 72, viewport.height);
  return rules.map(r => {
    // findRules returns PDF-style points (origin bottom-left); flip to top-left.
    if (Math.abs(r.y1 - r.y2) < 1e-6) return { dir: 'h' as const, at: viewport.height - r.y1, from: Math.min(r.x1, r.x2), to: Math.max(r.x1, r.x2), width: Math.max(r.thickness, 0.5) };
    return { dir: 'v' as const, at: r.x1, from: viewport.height - Math.max(r.y1, r.y2), to: viewport.height - Math.min(r.y1, r.y2), width: Math.max(r.thickness, 0.5) };
  });
}

/** True when a page has so few vector rules that it is probably a scan. */
export const looksScanned = (vec: PageVectors) => vec.images > 0 && vec.rules.length < 6;

/** Structure of a scanned page (levelled lines, short cell walls, tick boxes and circles), read from its pixels. */
export async function rasterStructure(platform: Platform, page: PDFPageProxy, dpi = 150) {
  const canvas = await renderPageToCanvas(platform, page, dpi);
  const image = platform.canvasToImage(canvas, dpi);
  const gray = rgbaToGray(image.getData(), image.width, image.height);
  const { structure } = analyseScan(gray, dpi / 72);
  const rects = structure.rings;
  const rules = [...structure.rules];
  for (const r of rects) {
    rules.push({ dir: 'h', at: r.y, from: r.x, to: r.x + r.w, width: r.lineWidth }, { dir: 'h', at: r.y + r.h, from: r.x, to: r.x + r.w, width: r.lineWidth },
      { dir: 'v', at: r.x, from: r.y, to: r.y + r.h, width: r.lineWidth }, { dir: 'v', at: r.x + r.w, from: r.y, to: r.y + r.h, width: r.lineWidth });
  }
  return { frame: structure.frame, rules, rings: rects, tiltDeg: structure.tiltDeg };
}
