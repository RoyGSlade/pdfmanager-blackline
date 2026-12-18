/**
 * Fallback for scanned pages, which draw no vector lines: render the page and
 * find straight dark runs in the pixels (the Form Doctor's rule finder).
 */
import type { PDFPageProxy } from 'pdfjs-dist';
import { findRules } from '../formDoctor/layout';
import { renderPageToCanvas } from '../platform/render';
import type { Platform } from '../platform/types';
import type { PageVectors, Rect, Rule } from './vector';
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

/** Structure of a scanned page (levelled lines, short cell walls, tick boxes and circles, slashes), read from its pixels. */
export async function rasterStructure(platform: Platform, page: PDFPageProxy, dpi = 150, pictures: { x: number; y: number; w: number; h: number }[] = []) {
  const canvas = await renderPageToCanvas(platform, page, dpi);
  const image = platform.canvasToImage(canvas, dpi);
  const gray = rgbaToGray(image.getData(), image.width, image.height);
  for (const p of pictures) stretchInk(gray, p, dpi / 72);
  return analyseScan(gray, dpi / 72).structure;
}

/**
 * Pale ink in a pasted picture (a light grey line is not "clearly darker than the paper") is stretched so its own darkest
 * level reads as dark ink. Only the picture's rectangle is touched.
 */
function stretchInk(g: { width: number; height: number; data: Uint8Array }, r: { x: number; y: number; w: number; h: number }, scale: number): void {
  const x0 = Math.max(0, Math.floor(r.x * scale)), x1 = Math.min(g.width, Math.ceil((r.x + r.w) * scale));
  const y0 = Math.max(0, Math.floor(r.y * scale)), y1 = Math.min(g.height, Math.ceil((r.y + r.h) * scale));
  const hist = new Uint32Array(256);
  let n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { hist[g.data[y * g.width + x]]++; n++; }
  if (!n) return;
  // The ink of the picture's lines: the darkest common level that is not black print (text laid over the picture is black).
  let mid = 0;
  for (let v = 90; v <= 235; v++) mid += hist[v];
  if (mid < n * 0.0015) return;
  let acc = 0, ink = 90;
  for (; ink < 235; ink++) { acc += hist[ink]; if (acc >= mid * 0.02) break; }
  const k = (255 - 40) / (255 - ink);
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const v = g.data[y * g.width + x]; g.data[y * g.width + x] = Math.max(0, Math.round(255 - (255 - v) * k)); }
}

/** The four sides of a ring as rules, the way a vector page draws a box. */
export function ringRules(r: Rect): Rule[] {
  return [
    { dir: 'h', at: r.y, from: r.x, to: r.x + r.w, width: r.lineWidth }, { dir: 'h', at: r.y + r.h, from: r.x, to: r.x + r.w, width: r.lineWidth },
    { dir: 'v', at: r.x, from: r.y, to: r.y + r.h, width: r.lineWidth }, { dir: 'v', at: r.x + r.w, from: r.y, to: r.y + r.h, width: r.lineWidth },
  ];
}
