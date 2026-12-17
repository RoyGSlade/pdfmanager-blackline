/**
 * "Clean" output: straighten and tidy scanned pages without damaging figures,
 * and leave everything else byte for byte as it was.
 *
 * Per page:
 *  - vector / born-digital page (visible text, or no image): untouched.
 *  - layered page (more than one image, e.g. MRC text mask + background): untouched.
 *  - single-image scan that is level (skew below `minSkewDeg`): untouched, original image bytes kept.
 *  - single-image scan that is skewed: rendered, rotated level, paper whitened
 *    (never thresholding halftones or line art: bilevel sources stay bilevel at
 *    the same resolution, gray sources stay 8-bit gray as JPEG), and written back
 *    as the page's only image, drawn over the whole page.
 */
import { PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef, PDFStream } from 'pdf-lib';
import type { Platform, PlatformCanvas } from '../platform/types';
import { renderPageToCanvas } from '../platform/render';
import { pagesWithVisibleText } from '../searchable';
import { dropUnreachable } from '../searchable';
import { canvasToGray, grayToCanvas, histogram, type GrayImage, type Rect } from './gray';
import { normalizeBackground, rotateGray } from './ops';
import { estimateSkew } from './skew';

export interface CleanOptions {
  /** Render resolution of re-rastered pages. Default 300. */
  dpi?: number;
  /** Pages straighter than this many degrees are left untouched. Default 1.5 (smaller skews are barely visible and every resample costs fidelity). */
  minSkewDeg?: number;
  /** Largest skew searched, degrees. Default 6. */
  maxSkewDeg?: number;
  /** JPEG quality 1-100 for gray pages. Default 80. */
  quality?: number;
  /** Re-raster every single-image scan even when level (whitens paper). Default false. */
  force?: boolean;
  /** Restrict to these 1-based pages (others untouched). Default all. */
  pages?: number[];
  /** JPEG encoder (platform specific). Required only when a gray/color page needs re-rastering. */
  encodeJpeg?: (canvas: PlatformCanvas, quality: number) => Promise<Uint8Array>;
}

export type CleanAction = 'untouched-vector' | 'untouched-layered' | 'untouched-level' | 'untouched-skipped' | 'rerastered-bilevel' | 'rerastered-gray' | 'failed';

export interface CleanPageReport {
  pageNumber: number;
  action: CleanAction;
  skewDeg: number;
  /** Sharpness gain behind the skew estimate (1 = no evidence). */
  skewConfidence?: number;
  /** Figure / continuous-tone regions found (they are never thresholded). */
  figures: number;
  note?: string;
}

export interface CleanResult {
  bytes: Uint8Array;
  pages: CleanPageReport[];
  bytesIn: number;
  bytesOut: number;
}

/**
 * Continuous-tone regions (photos, halftones, shaded plots): tiles whose pixels
 * are mostly mid-gray rather than black or white. Returned as merged boxes in pixels.
 */
export function findFigureRegions(g: GrayImage, minAreaIn = 0.6): Rect[] {
  const tile = Math.max(16, Math.round(g.dpi / 12));
  const tw = Math.ceil(g.width / tile);
  const th = Math.ceil(g.height / tile);
  const flag = new Uint8Array(tw * th);
  for (let ty = 0; ty < th; ty++) {
    for (let tx = 0; tx < tw; tx++) {
      let mid = 0, ink = 0, n = 0;
      for (let y = ty * tile; y < Math.min(g.height, (ty + 1) * tile); y++) {
        for (let x = tx * tile; x < Math.min(g.width, (tx + 1) * tile); x++) {
          const v = g.data[y * g.width + x];
          n++;
          if (v < 200) ink++;
          if (v > 45 && v < 210) mid++;
        }
      }
      if (n > 0 && ink / n > 0.25 && mid / n > 0.3) flag[ty * tw + tx] = 1;
    }
  }
  // Connected tile groups -> boxes
  const seen = new Uint8Array(flag.length);
  const boxes: Rect[] = [];
  for (let i = 0; i < flag.length; i++) {
    if (!flag[i] || seen[i]) continue;
    const stack = [i];
    seen[i] = 1;
    let x0 = tw, y0 = th, x1 = 0, y1 = 0, count = 0;
    while (stack.length) {
      const p = stack.pop()!;
      const px = p % tw, py = (p - px) / tw;
      count++;
      x0 = Math.min(x0, px); x1 = Math.max(x1, px); y0 = Math.min(y0, py); y1 = Math.max(y1, py);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const nx = px + dx, ny = py + dy;
        if (nx < 0 || ny < 0 || nx >= tw || ny >= th) continue;
        const q = ny * tw + nx;
        if (flag[q] && !seen[q]) { seen[q] = 1; stack.push(q); }
      }
    }
    const area = (count * tile * tile) / (g.dpi * g.dpi);
    if (area >= minAreaIn) boxes.push({ x: x0 * tile, y: y0 * tile, w: (x1 - x0 + 1) * tile, h: (y1 - y0 + 1) * tile });
  }
  return boxes;
}

function isNearlyBilevel(g: GrayImage): boolean {
  const h = histogram(g);
  let mid = 0;
  for (let i = 40; i < 215; i++) mid += h[i];
  return mid / g.data.length < 0.12;
}

function packBits(g: GrayImage, thr = 128): Uint8Array {
  const rowBytes = Math.ceil(g.width / 8);
  const out = new Uint8Array(rowBytes * g.height);
  for (let y = 0; y < g.height; y++) {
    for (let x = 0; x < g.width; x++) {
      if (g.data[y * g.width + x] >= thr) out[y * rowBytes + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  return out;
}

const N = (s: string) => PDFName.of(s);

function pageImages(doc: PDFDocument, pageIndex: number): number {
  const page = doc.getPage(pageIndex);
  const res = page.node.Resources();
  const xo = res?.lookup(N('XObject'));
  if (!(xo instanceof PDFDict)) return 0;
  let n = 0;
  for (const [, v] of xo.entries()) {
    const o = v instanceof PDFRef ? doc.context.lookup(v) : v;
    if (o instanceof PDFStream && o.dict.get(N('Subtype'))?.toString() === '/Image') n++;
    else if (o instanceof PDFStream) n += 2; // a form XObject: treat the page as layered
  }
  return n;
}

export async function cleanPdf(platform: Platform, pdfBytes: Uint8Array, options: CleanOptions = {}): Promise<CleanResult> {
  const dpi = options.dpi ?? 300;
  const minSkew = options.minSkewDeg ?? 1.5;
  const quality = options.quality ?? 80;
  const visible = await pagesWithVisibleText(pdfBytes);
  const doc = await PDFDocument.load(pdfBytes, { updateMetadata: false });
  const pdfjsDoc = await platform.loadPdf(pdfBytes);
  const reports: CleanPageReport[] = [];
  try {
    for (let i = 0; i < doc.getPageCount(); i++) {
      const n = i + 1;
      const rep: CleanPageReport = { pageNumber: n, action: 'untouched-skipped', skewDeg: 0, figures: 0 };
      reports.push(rep);
      if (options.pages && !options.pages.includes(n)) continue;
      try {
        const images = pageImages(doc, i);
        if (visible[i] || images === 0) { rep.action = 'untouched-vector'; continue; }
        if (images > 1) { rep.action = 'untouched-layered'; continue; }
        const page = await pdfjsDoc.getPage(n);
        const canvas = await renderPageToCanvas(platform, page, dpi);
        page.cleanup();
        let gray = canvasToGray(platform, canvas, dpi);
        const skew = estimateSkew(gray, options.maxSkewDeg ?? 6);
        rep.skewDeg = Math.abs(skew.angle) >= 0.05 && skew.confidence > 1.3 ? skew.angle : 0;
        rep.skewConfidence = Math.round(skew.confidence * 100) / 100;
        rep.figures = findFigureRegions(gray).length;
        if (Math.abs(rep.skewDeg) < minSkew && !options.force) { rep.action = 'untouched-level'; continue; }
        if (doc.getPage(i).getRotation().angle !== 0) { rep.action = 'untouched-skipped'; rep.note = 'rotated page (/Rotate) is not re-rastered'; continue; }
        const bilevel = isNearlyBilevel(gray);
        const angle = Math.abs(rep.skewDeg) < minSkew ? 0 : rep.skewDeg;
        if (angle !== 0) gray = rotateGray(gray, -angle);
        if (!bilevel) gray = normalizeBackground(gray);
        const { width, height } = gray;
        let imgRef: PDFRef;
        if (bilevel) {
          const stream = doc.context.flateStream(packBits(gray), { Type: 'XObject', Subtype: 'Image', Width: width, Height: height, ColorSpace: 'DeviceGray', BitsPerComponent: 1 });
          imgRef = doc.context.register(stream);
          rep.action = 'rerastered-bilevel';
        } else {
          if (!options.encodeJpeg) throw new Error('a JPEG encoder is needed for gray pages');
          const jpeg = await options.encodeJpeg(grayToCanvas(platform, gray), quality);
          imgRef = doc.context.register(PDFRawStream.of(doc.context.obj({ Type: 'XObject', Subtype: 'Image', Width: width, Height: height, ColorSpace: 'DeviceGray', BitsPerComponent: 8, Filter: 'DCTDecode', Length: jpeg.length }) as PDFDict, jpeg));
          rep.action = 'rerastered-gray';
        }
        const target = doc.getPage(i);
        const box = target.getCropBox();
        const pw = box.width;
        const ph = box.height;
        const content = doc.context.register(doc.context.flateStream(`q ${pw.toFixed(3)} 0 0 ${ph.toFixed(3)} ${box.x.toFixed(3)} ${box.y.toFixed(3)} cm /ImClean Do Q`));
        target.node.set(N('Contents'), content);
        target.node.set(N('Resources'), doc.context.obj({ XObject: { ImClean: imgRef }, ProcSet: ['PDF', 'ImageB', 'ImageC'] }));
      } catch (e) {
        rep.action = 'failed';
        rep.note = (e as Error).message;
      }
    }
  } finally {
    await pdfjsDoc.loadingTask.destroy();
  }
  dropUnreachable(doc);
  const bytes = await doc.save({ useObjectStreams: true, addDefaultPage: false });
  return { bytes, pages: reports, bytesIn: pdfBytes.length, bytesOut: bytes.length };
}
