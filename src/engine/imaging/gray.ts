/**
 * Plain 8-bit grayscale images and the conversions around them. Pure
 * TypeScript: no canvas, no DOM. Pixel (x, y) is data[y * width + x];
 * 0 is black ink, 255 is white paper.
 */
import type { PageImage } from '../doc/model';
import type { Platform, PlatformCanvas } from '../platform/types';

export interface GrayImage {
  width: number;
  height: number;
  /** Pixels per inch of the render this came from (the scale to points is 72 / dpi). */
  dpi: number;
  data: Uint8Array;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function createGray(width: number, height: number, dpi: number, fill = 255): GrayImage {
  const data = new Uint8Array(width * height);
  if (fill !== 0) data.fill(fill);
  return { width, height, dpi, data };
}

/** RGBA page image to luma gray (Rec. 601 weights, integer maths). */
export function rgbaToGray(image: PageImage): GrayImage {
  const src = image.getData();
  const n = image.width * image.height;
  const data = new Uint8Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    data[i] = (src[j] * 77 + src[j + 1] * 150 + src[j + 2] * 29) >> 8;
  }
  return { width: image.width, height: image.height, dpi: image.dpi, data };
}

export function canvasToGray(platform: Platform, canvas: PlatformCanvas, dpi: number): GrayImage {
  return rgbaToGray(platform.canvasToImage(canvas, dpi));
}

interface PutImageContext {
  createImageData(w: number, h: number): { data: Uint8ClampedArray };
  putImageData(data: unknown, x: number, y: number): void;
}

const littleEndian = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

/** Draws a gray image onto a fresh platform canvas. */
export function grayToCanvas(platform: Platform, gray: GrayImage): PlatformCanvas {
  const canvas = platform.createCanvas(gray.width, gray.height);
  const ctx = canvas.getContext('2d') as PutImageContext;
  const img = ctx.createImageData(gray.width, gray.height);
  const out = img.data;
  const n = gray.width * gray.height;
  if (littleEndian && out.byteOffset % 4 === 0) {
    // One 32-bit store per pixel (RGBA bytes 0xv v v ff read as a little-endian word).
    const out32 = new Uint32Array(out.buffer, out.byteOffset, n);
    const src = gray.data;
    for (let i = 0; i < n; i++) out32[i] = 0xff000000 | (src[i] * 0x010101);
  } else {
    for (let i = 0, j = 0; i < n; i++, j += 4) {
      const v = gray.data[i];
      out[j] = v;
      out[j + 1] = v;
      out[j + 2] = v;
      out[j + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/** Copies a rectangle (clamped to the image) into a new image. */
export function cropGray(g: GrayImage, rect: Rect): GrayImage {
  const x0 = Math.max(0, Math.floor(rect.x));
  const y0 = Math.max(0, Math.floor(rect.y));
  const x1 = Math.min(g.width, Math.ceil(rect.x + rect.w));
  const y1 = Math.min(g.height, Math.ceil(rect.y + rect.h));
  const w = Math.max(0, x1 - x0);
  const h = Math.max(0, y1 - y0);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    out.set(g.data.subarray((y0 + y) * g.width + x0, (y0 + y) * g.width + x0 + w), y * w);
  }
  return { width: w, height: h, dpi: g.dpi, data: out };
}

/** Adds a white (or `fill`) border of `pad` pixels on every side. Tesseract reads edge text better with a margin. */
export function padGray(g: GrayImage, pad: number, fill = 255): GrayImage {
  const w = g.width + pad * 2;
  const h = g.height + pad * 2;
  const out = new Uint8Array(w * h);
  out.fill(fill);
  for (let y = 0; y < g.height; y++) out.set(g.data.subarray(y * g.width, (y + 1) * g.width), (y + pad) * w + pad);
  return { width: w, height: h, dpi: g.dpi, data: out };
}

/**
 * Resamples by `scale` (> 0). Upscaling uses bicubic (Catmull-Rom, a = -0.5)
 * to keep thin strokes crisp; downscaling averages the covered source box.
 * `dpi` of the result is scaled too, so effective resolution stays correct.
 */
export function resizeGray(g: GrayImage, scale: number): GrayImage {
  if (Math.abs(scale - 1) < 1e-6) return g;
  const w = Math.max(1, Math.round(g.width * scale));
  const h = Math.max(1, Math.round(g.height * scale));
  const out = new Uint8Array(w * h);
  const sx = g.width / w;
  const sy = g.height / h;
  if (scale < 1) {
    for (let y = 0; y < h; y++) {
      const y0 = Math.floor(y * sy);
      const y1 = Math.min(g.height, Math.max(y0 + 1, Math.floor((y + 1) * sy)));
      for (let x = 0; x < w; x++) {
        const x0 = Math.floor(x * sx);
        const x1 = Math.min(g.width, Math.max(x0 + 1, Math.floor((x + 1) * sx)));
        let sum = 0;
        for (let yy = y0; yy < y1; yy++) {
          const row = yy * g.width;
          for (let xx = x0; xx < x1; xx++) sum += g.data[row + xx];
        }
        out[y * w + x] = Math.round(sum / ((y1 - y0) * (x1 - x0)));
      }
    }
  } else {
    // Separable Catmull-Rom (identical arithmetic to the 4x4 form, 8 instead of 16 reads per pixel, no closures).
    const W = g.width;
    const H = g.height;
    const src = g.data;
    const wxs = new Float64Array(w * 4);
    const ixs = new Int32Array(w * 4);
    for (let x = 0; x < w; x++) {
      const fx = (x + 0.5) * sx - 0.5;
      const ix = Math.floor(fx);
      const t = fx - ix;
      const t2 = t * t;
      const t3 = t2 * t;
      wxs[x * 4] = (-t3 + 2 * t2 - t) / 2;
      wxs[x * 4 + 1] = (3 * t3 - 5 * t2 + 2) / 2;
      wxs[x * 4 + 2] = (-3 * t3 + 4 * t2 + t) / 2;
      wxs[x * 4 + 3] = (t3 - t2) / 2;
      for (let i = 0; i < 4; i++) ixs[x * 4 + i] = Math.min(W - 1, Math.max(0, ix - 1 + i));
    }
    // Pass 1: every source row resampled to the new width.
    const rows = new Float64Array(w * H);
    for (let y = 0; y < H; y++) {
      const rb = y * W;
      const ob = y * w;
      for (let x = 0; x < w; x++) {
        const k = x * 4;
        let row = 0;
        row += wxs[k] * src[rb + ixs[k]];
        row += wxs[k + 1] * src[rb + ixs[k + 1]];
        row += wxs[k + 2] * src[rb + ixs[k + 2]];
        row += wxs[k + 3] * src[rb + ixs[k + 3]];
        rows[ob + x] = row;
      }
    }
    // Pass 2: vertical.
    for (let y = 0; y < h; y++) {
      const fy = (y + 0.5) * sy - 0.5;
      const iy = Math.floor(fy);
      const t = fy - iy;
      const t2 = t * t;
      const t3 = t2 * t;
      const wy0 = (-t3 + 2 * t2 - t) / 2, wy1 = (3 * t3 - 5 * t2 + 2) / 2, wy2 = (-3 * t3 + 4 * t2 + t) / 2, wy3 = (t3 - t2) / 2;
      const r0 = Math.min(H - 1, Math.max(0, iy - 1)) * w;
      const r1 = Math.min(H - 1, Math.max(0, iy)) * w;
      const r2 = Math.min(H - 1, Math.max(0, iy + 1)) * w;
      const r3 = Math.min(H - 1, Math.max(0, iy + 2)) * w;
      const ob = y * w;
      for (let x = 0; x < w; x++) {
        let acc = 0;
        acc += wy0 * rows[r0 + x];
        acc += wy1 * rows[r1 + x];
        acc += wy2 * rows[r2 + x];
        acc += wy3 * rows[r3 + x];
        out[ob + x] = acc < 0 ? 0 : acc > 255 ? 255 : Math.round(acc);
      }
    }
  }
  return { width: w, height: h, dpi: g.dpi * scale, data: out };
}

/** Histogram of 256 bins. */
export function histogram(g: GrayImage): Uint32Array {
  const h = new Uint32Array(256);
  for (let i = 0; i < g.data.length; i++) h[g.data[i]]++;
  return h;
}

/** Otsu's threshold (pixels <= t are ink). */
export function otsuThreshold(g: GrayImage): number {
  const hist = histogram(g);
  const total = g.data.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let wB = 0;
  let sumB = 0;
  let best = 0;
  let bestVar = -1;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > bestVar) {
      bestVar = between;
      best = t;
    }
  }
  return best;
}
