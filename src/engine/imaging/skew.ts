/**
 * Skew estimation by projection profile: rotate the ink points through a
 * range of angles and pick the angle whose row histogram is sharpest
 * (text lines make tall, narrow peaks when level).
 */
import { otsuThreshold, resizeGray, type GrayImage } from './gray';

export interface SkewResult {
  /**
   * Degrees the content is rotated counter-clockwise on screen (positive =
   * right side of a text line sits higher). `rotateGray(img, -angle)` levels it.
   */
  angle: number;
  /** Sharpness gain over the unrotated profile (1 = no evidence of any skew). */
  confidence: number;
}

/** Sharpness of the row histogram of ink points rotated by `deg`. */
function profileScore(xs: Int32Array, ys: Int32Array, n: number, deg: number, bins: Float64Array, cx: number, cy: number): number {
  const rad = (deg * Math.PI) / 180;
  const sin = Math.sin(rad);
  const cos = Math.cos(rad);
  bins.fill(0);
  const size = bins.length;
  const off = size / 2;
  for (let i = 0; i < n; i++) {
    // Content skewed counter-clockwise by `deg` has points at dy0 - dx*tan(deg); this row formula levels them.
    const dx = xs[i] - cx;
    const dy = ys[i] - cy;
    const yr = sin * dx + cos * dy + off;
    const b = yr | 0;
    if (b >= 0 && b < size) bins[b]++;
  }
  let score = 0;
  for (let i = 1; i < size; i++) {
    const d = bins[i] - bins[i - 1];
    score += d * d;
  }
  return score;
}

/**
 * Finds the page skew in degrees within +-`maxAngle`. Works on a copy
 * downscaled to about 100 dpi equivalent and at most ~400k ink points.
 * Accuracy is about 0.05 degrees on text pages with 15+ lines.
 */
export function estimateSkew(g: GrayImage, maxAngle = 6): SkewResult {
  const target = 110; // dpi of the analysis copy
  const small = g.dpi > target * 1.25 ? resizeGray(g, target / g.dpi) : g;
  const thr = Math.min(200, otsuThreshold(small));
  const w = small.width;
  const h = small.height;
  // Sample ink points on a stride so the count stays bounded and deterministic.
  let count = 0;
  for (let i = 0; i < small.data.length; i++) if (small.data[i] <= thr) count++;
  if (count < 200) return { angle: 0, confidence: 1 };
  const stride = Math.max(1, Math.ceil(count / 400000));
  const xs = new Int32Array(Math.ceil(count / stride) + 1);
  const ys = new Int32Array(xs.length);
  let n = 0;
  let seen = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (small.data[y * w + x] <= thr) {
        if (seen++ % stride === 0) { xs[n] = x; ys[n] = y; n++; }
      }
    }
  }
  const cx = (w - 1) / 2;
  const cy = (h - 1) / 2;
  const bins = new Float64Array(Math.ceil(Math.hypot(w, h)) + 4);
  const base = profileScore(xs, ys, n, 0, bins, cx, cy);
  let best = 0;
  let bestScore = base;
  for (let a = -maxAngle; a <= maxAngle + 1e-9; a += 0.25) {
    const s = profileScore(xs, ys, n, a, bins, cx, cy);
    if (s > bestScore) { bestScore = s; best = a; }
  }
  let step = 0.1;
  for (let round = 0; round < 3; round++) {
    const center = best;
    for (let a = center - step * 2.5; a <= center + step * 2.5 + 1e-9; a += step) {
      const s = profileScore(xs, ys, n, a, bins, cx, cy);
      if (s > bestScore) { bestScore = s; best = a; }
    }
    step /= 3;
  }
  return { angle: Math.round(best * 1000) / 1000, confidence: base > 0 ? bestScore / base : 1 };
}

export interface ShearResult {
  /**
   * Slope (pixels sideways per pixel down) of the columns of the page: a
   * gutter at x0 on the middle row sits at x0 + slope * (y - cy). `shearGray(img, slope)` straightens it.
   */
  slope: number;
  /** Sharpness gain of the column histogram over the unsheared page (1 = none). */
  confidence: number;
}

function columnScore(xs: Int32Array, ys: Int32Array, n: number, slope: number, bins: Float64Array, cy: number, off: number): number {
  bins.fill(0);
  for (let i = 0; i < n; i++) {
    const b = (xs[i] - slope * (ys[i] - cy) + off) | 0;
    if (b >= 0 && b < bins.length) bins[b]++;
  }
  let score = 0;
  for (let i = 1; i < bins.length; i++) {
    const d = bins[i] - bins[i - 1];
    score += d * d;
  }
  return score;
}

/**
 * Finds a sideways drift of the page columns (scanner or paper shear that
 * rotation cannot remove because the text lines stay level) by maximising the
 * sharpness of the vertical ink histogram. Searches +-`maxDeg` degrees.
 */
export function estimateShear(g: GrayImage, maxDeg = 1.5): ShearResult {
  const target = 110;
  const small = g.dpi > target * 1.25 ? resizeGray(g, target / g.dpi) : g;
  const thr = Math.min(200, otsuThreshold(small));
  const w = small.width;
  const h = small.height;
  let count = 0;
  for (let i = 0; i < small.data.length; i++) if (small.data[i] <= thr) count++;
  if (count < 200) return { slope: 0, confidence: 1 };
  const stride = Math.max(1, Math.ceil(count / 400000));
  const xs = new Int32Array(Math.ceil(count / stride) + 1);
  const ys = new Int32Array(xs.length);
  let n = 0;
  let seen = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (small.data[y * w + x] <= thr && seen++ % stride === 0) { xs[n] = x; ys[n] = y; n++; }
  const cy = (h - 1) / 2;
  const off = Math.ceil(Math.tan((maxDeg * Math.PI) / 180) * h) + 2;
  const bins = new Float64Array(w + off * 2 + 2);
  const base = columnScore(xs, ys, n, 0, bins, cy, off);
  let best = 0;
  let bestScore = base;
  const maxSlope = Math.tan((maxDeg * Math.PI) / 180);
  const stepA = maxSlope / 15;
  for (let s = -maxSlope; s <= maxSlope + 1e-12; s += stepA) {
    const sc = columnScore(xs, ys, n, s, bins, cy, off);
    if (sc > bestScore) { bestScore = sc; best = s; }
  }
  let step = stepA / 2;
  for (let round = 0; round < 3; round++) {
    const center = best;
    for (let s = center - step * 2.5; s <= center + step * 2.5 + 1e-12; s += step) {
      const sc = columnScore(xs, ys, n, s, bins, cy, off);
      if (sc > bestScore) { bestScore = sc; best = s; }
    }
    step /= 3;
  }
  return { slope: Math.round(best * 1e5) / 1e5, confidence: base > 0 ? bestScore / base : 1 };
}
