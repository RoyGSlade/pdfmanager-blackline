/**
 * Pixel operations for OCR preparation: deskew, background normalisation,
 * adaptive threshold, despeckle. All pure TypeScript on GrayImage.
 */
import { createGray, otsuThreshold, resizeGray, type GrayImage } from './gray';

/** Mean of a rectangle window per pixel via a separable running sum (edges clamp). Returns Float32 means. */
export function boxMean(g: GrayImage, radius: number): Float32Array {
  const { width: w, height: h } = g;
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  const win = radius * 2 + 1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    for (let x = -radius; x <= radius; x++) sum += g.data[row + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum / win;
      sum += g.data[row + Math.min(w - 1, x + radius + 1)] - g.data[row + Math.max(0, x - radius)];
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let y = -radius; y <= radius; y++) sum += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum / win;
      sum += tmp[Math.min(h - 1, y + radius + 1) * w + x] - tmp[Math.max(0, y - radius) * w + x];
    }
  }
  return out;
}

/**
 * Sauvola adaptive threshold: ink where pixel < mean * (1 + k * (std / R - 1)).
 * Returns a bilevel image (0 ink, 255 paper). `radius` is the half window in pixels.
 */
export function sauvola(g: GrayImage, radius = 15, k = 0.2, R = 128): GrayImage {
  const mean = boxMean(g, radius);
  const w = g.width;
  const h = g.height;
  const sqMean = boxMeanOf(g, radius, v => v * v);
  const out = createGray(w, h, g.dpi, 255);
  for (let i = 0; i < w * h; i++) {
    const m = mean[i];
    const variance = Math.max(0, sqMean[i] - m * m);
    const std = Math.sqrt(variance);
    const t = m * (1 + k * (std / R - 1));
    out.data[i] = g.data[i] <= t ? 0 : 255;
  }
  return out;
}

function boxMeanOf(g: GrayImage, radius: number, f: (v: number) => number): Float32Array {
  const { width: w, height: h } = g;
  const mapped = new Float32Array(w * h);
  for (let i = 0; i < mapped.length; i++) mapped[i] = f(g.data[i]);
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  const win = radius * 2 + 1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    for (let x = -radius; x <= radius; x++) sum += mapped[row + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum / win;
      sum += mapped[row + Math.min(w - 1, x + radius + 1)] - mapped[row + Math.max(0, x - radius)];
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let y = -radius; y <= radius; y++) sum += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum / win;
      sum += tmp[Math.min(h - 1, y + radius + 1) * w + x] - tmp[Math.max(0, y - radius) * w + x];
    }
  }
  return out;
}

/**
 * Estimates the paper colour at every pixel (so stains and vignetting can be
 * divided out) as a smooth surface through the bright tile percentiles, then
 * sets paper to 255 and keeps ink contrast. Pure paper pages come out
 * unchanged; microfilm with a gray cast comes out white.
 */
export function normalizeBackground(g: GrayImage, tile = 64): GrayImage {
  const tw = Math.max(1, Math.ceil(g.width / tile));
  const th = Math.max(1, Math.ceil(g.height / tile));
  const bg = new Float32Array(tw * th);
  const hist = new Uint32Array(256);
  for (let ty = 0; ty < th; ty++) {
    for (let tx = 0; tx < tw; tx++) {
      hist.fill(0);
      const x0 = tx * tile;
      const y0 = ty * tile;
      const x1 = Math.min(g.width, x0 + tile);
      const y1 = Math.min(g.height, y0 + tile);
      let n = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { hist[g.data[y * g.width + x]]++; n++; }
      // 85th percentile: paper, even in a tile that is mostly ink.
      let acc = 0;
      let p = 255;
      const target = n * 0.85;
      for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= target) { p = v; break; } }
      bg[ty * tw + tx] = p;
    }
  }
  // Smooth the tile grid with one 3x3 max-then-mean pass so a tile of solid ink does not carve a dark hole.
  const smooth = new Float32Array(bg.length);
  for (let ty = 0; ty < th; ty++) {
    for (let tx = 0; tx < tw; tx++) {
      let mx = 0;
      let sum = 0;
      let c = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const yy = ty + dy;
        const xx = tx + dx;
        if (yy < 0 || xx < 0 || yy >= th || xx >= tw) continue;
        const v = bg[yy * tw + xx];
        mx = Math.max(mx, v);
        sum += v;
        c++;
      }
      smooth[ty * tw + tx] = (mx + sum / c) / 2;
    }
  }
  const out = createGray(g.width, g.height, g.dpi);
  for (let y = 0; y < g.height; y++) {
    const fy = Math.min(th - 1, Math.max(0, (y + 0.5) / tile - 0.5));
    const iy = Math.min(th - 1, Math.floor(fy));
    const wy = fy - iy;
    const iy2 = Math.min(th - 1, iy + 1);
    for (let x = 0; x < g.width; x++) {
      const fx = Math.min(tw - 1, Math.max(0, (x + 0.5) / tile - 0.5));
      const ix = Math.min(tw - 1, Math.floor(fx));
      const wx = fx - ix;
      const ix2 = Math.min(tw - 1, ix + 1);
      const b = (smooth[iy * tw + ix] * (1 - wx) + smooth[iy * tw + ix2] * wx) * (1 - wy) + (smooth[iy2 * tw + ix] * (1 - wx) + smooth[iy2 * tw + ix2] * wx) * wy;
      const v = (g.data[y * g.width + x] * 255) / Math.max(40, b);
      out.data[y * g.width + x] = v > 255 ? 255 : v;
    }
  }
  return out;
}

/**
 * Pulls faint marks (bleed-through, stains) to white and stretches real ink to
 * black. Finds the ink and paper levels from the histogram and applies a soft
 * S-curve around the Otsu split. `strength` 0..1: 0 only stretches levels,
 * 1 also whitens everything lighter than the split.
 */
export function suppressBleed(g: GrayImage, strength = 0.7): GrayImage {
  const t = otsuThreshold(g);
  const out = createGray(g.width, g.height, g.dpi);
  const lo = Math.max(0, t * 0.55);
  const hi = t + (255 - t) * (1 - 0.8 * strength) * 0.5 + 1;
  const span = Math.max(1, hi - lo);
  for (let i = 0; i < g.data.length; i++) {
    const v = g.data[i];
    if (v <= lo) out.data[i] = 0;
    else if (v >= hi) out.data[i] = 255;
    else {
      const s = (v - lo) / span;
      out.data[i] = Math.round(255 * s * s * (3 - 2 * s));
    }
  }
  return out;
}

export interface Component {
  /** Bounding box in pixels. */
  x: number;
  y: number;
  w: number;
  h: number;
  area: number;
}

/** 8-connected components of ink (pixels < thr). `labels` is optional output; returns components in scan order. */
export function connectedComponents(g: GrayImage, thr = 128): Component[] {
  const { width: w, height: h, data } = g;
  const seen = new Uint8Array(w * h);
  const comps: Component[] = [];
  const stack: number[] = [];
  for (let start = 0; start < w * h; start++) {
    if (seen[start] || data[start] >= thr) continue;
    let x0 = w, y0 = h, x1 = 0, y1 = 0, area = 0;
    stack.length = 0;
    stack.push(start);
    seen[start] = 1;
    while (stack.length) {
      const p = stack.pop()!;
      const px = p % w;
      const py = (p - px) / w;
      area++;
      if (px < x0) x0 = px;
      if (px > x1) x1 = px;
      if (py < y0) y0 = py;
      if (py > y1) y1 = py;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = py + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = px + dx;
          if (xx < 0 || xx >= w || (dx === 0 && dy === 0)) continue;
          const q = yy * w + xx;
          if (!seen[q] && data[q] < thr) { seen[q] = 1; stack.push(q); }
        }
      }
    }
    comps.push({ x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1, area });
  }
  return comps;
}

/**
 * Removes ink components of at most `maxArea` pixels whose bounding box is no
 * larger than `maxSide` in both directions (specks), painting them paper-white.
 * Mutates and returns `g`. Dots of i, periods and accents survive because
 * `maxArea` is chosen below them (see `speckleLimit`).
 */
export function despeckle(g: GrayImage, maxArea: number, thr = 128): GrayImage {
  if (maxArea < 1) return g;
  const { width: w, height: h, data } = g;
  const seen = new Uint8Array(w * h);
  const stack: number[] = [];
  const members: number[] = [];
  for (let start = 0; start < w * h; start++) {
    if (seen[start] || data[start] >= thr) continue;
    stack.length = 0;
    members.length = 0;
    stack.push(start);
    seen[start] = 1;
    let big = false;
    while (stack.length) {
      const p = stack.pop()!;
      if (!big) members.push(p);
      if (members.length > maxArea) big = true;
      const px = p % w;
      const py = (p - px) / w;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = py + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = px + dx;
          if (xx < 0 || xx >= w || (dx === 0 && dy === 0)) continue;
          const q = yy * w + xx;
          if (!seen[q] && data[q] < thr) { seen[q] = 1; stack.push(q); }
        }
      }
    }
    if (!big) for (const p of members) data[p] = 255;
  }
  return g;
}

/** Speckle area limit (pixels) for a render at `dpi`: about a 0.007 inch square, scaled. */
export function speckleLimit(dpi: number): number {
  const side = Math.max(1, (dpi * 0.011));
  return Math.floor(side * side * 0.55);
}

/**
 * Median height in pixels of the ink components that look like glyphs
 * (more than 6 px tall and at most a tenth of the image). Returns 0 when there are none.
 * Used to decide how far to upscale tiny print.
 */
export function medianGlyphHeight(g: GrayImage, thr = 128): number {
  const comps = connectedComponents(g, thr);
  const maxH = Math.max(12, g.height / 6);
  const hs: number[] = [];
  for (const c of comps) if (c.h >= 5 && c.h <= maxH && c.w <= maxH * 2 && c.area >= 8) hs.push(c.h);
  if (hs.length < 8) return 0;
  hs.sort((a, b) => a - b);
  return hs[Math.floor(hs.length / 2)];
}

/**
 * Erases long straight ink lines (column rules, borders) in place: any
 * horizontal or vertical run of ink at least `minRun` pixels long is painted
 * white. Used on the copy that is analysed for gutters, not on pixels that are OCR'd.
 */
export function eraseRules(g: GrayImage, minRun: number, thr = 128, vertical: { gap?: number; wobble?: number } = {}): GrayImage {
  const { width: w, height: h, data } = g;
  for (let y = 0; y < h; y++) {
    let run = 0;
    for (let x = 0; x <= w; x++) {
      if (x < w && data[y * w + x] < thr) run++;
      else {
        if (run >= minRun) for (let k = x - run; k < x; k++) data[y * w + k] = 255;
        run = 0;
      }
    }
  }
  // Scanned rules are not perfectly straight or unbroken: follow a rule that
  // wobbles by `wobble` pixels sideways and has gaps of up to `gap` pixels.
  const gap = vertical.gap ?? 0;
  const wobble = vertical.wobble ?? 0;
  const dark = (x: number, y: number) => {
    for (let dx = -wobble; dx <= wobble; dx++) {
      const xx = x + dx;
      if (xx >= 0 && xx < w && data[y * w + xx] < thr) return true;
    }
    return false;
  };
  for (let x = 0; x < w; x++) {
    let start = -1;
    let last = -1;
    for (let y = 0; y <= h; y++) {
      if (y < h && dark(x, y)) {
        if (start < 0) start = y;
        last = y;
      } else if (start >= 0 && (y >= h || y - last > gap + 1)) {
        if (last - start + 1 >= minRun) {
          for (let k = start; k <= last; k++) for (let dx = -wobble; dx <= wobble; dx++) {
            const xx = x + dx;
            if (xx >= 0 && xx < w && data[k * w + xx] < thr) data[k * w + xx] = 255;
          }
        }
        start = -1;
      }
    }
  }
  return g;
}

/**
 * Shears the page sideways: output pixel (x, y) reads the source at
 * (x + slope * (y - cy), y). Rows keep their height, so text lines stay level.
 */
export function shearGray(g: GrayImage, slope: number, fill = 255): GrayImage {
  if (Math.abs(slope) < 1e-6) return g;
  const { width: w, height: h } = g;
  const out = createGray(w, h, g.dpi, fill);
  const cy = (h - 1) / 2;
  for (let y = 0; y < h; y++) {
    const shift = slope * (y - cy);
    const base = Math.floor(shift);
    const fr = shift - base;
    for (let x = 0; x < w; x++) {
      const sx = x + base;
      if (sx < 0 || sx + 1 >= w) continue;
      out.data[y * w + x] = Math.round(g.data[y * w + sx] * (1 - fr) + g.data[y * w + sx + 1] * fr);
    }
  }
  return out;
}

/** Bilinear rotation about the centre, same canvas size, corners filled with `fill`. Positive `deg` turns the content counter-clockwise on screen. */
export function rotateGray(g: GrayImage, deg: number, fill = 255): GrayImage {
  if (Math.abs(deg) < 1e-4) return g;
  const rad = (deg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const { width: w, height: h } = g;
  const cx = (w - 1) / 2;
  const cy = (h - 1) / 2;
  const out = createGray(w, h, g.dpi, fill);
  for (let y = 0; y < h; y++) {
    const dy = y - cy;
    for (let x = 0; x < w; x++) {
      const dx = x - cx;
      // Inverse map: where in the source does this output pixel come from?
      const sx = cos * dx - sin * dy + cx;
      const sy = sin * dx + cos * dy + cy;
      if (sx < 0 || sy < 0 || sx > w - 1 || sy > h - 1) continue;
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const x1 = Math.min(w - 1, x0 + 1);
      const y1 = Math.min(h - 1, y0 + 1);
      const fx = sx - x0;
      const fy = sy - y0;
      const a = g.data[y0 * w + x0];
      const b = g.data[y0 * w + x1];
      const c = g.data[y1 * w + x0];
      const d = g.data[y1 * w + x1];
      out.data[y * w + x] = Math.round((a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy);
    }
  }
  return out;
}

export { resizeGray };
