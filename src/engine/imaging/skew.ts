/**
 * Skew estimation by projection profile: rotate the ink points through a
 * range of angles and pick the angle whose row histogram is sharpest
 * (text lines make tall, narrow peaks when level).
 */
import { otsuThreshold, resizeGray, type GrayImage } from './gray';
import { boxMean } from './ops';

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
function profileScore(xs: Int32Array, ys: Int32Array, n: number, deg: number, bins: Float64Array, cx: number, cy: number, splat = false): number {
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
    if (splat) {
      // Linear splat into the two nearest rows: a point's position is not rounded to a whole row, so the score is smooth in the angle (0.01 deg is a fraction of a pixel on a page).
      const f = yr - b;
      if (b >= 0 && b + 1 < size) { bins[b] += 1 - f; bins[b + 1] += f; }
    } else if (b >= 0 && b < size) bins[b]++;
  }
  let score = 0;
  for (let i = 1; i < size; i++) {
    const d = bins[i] - bins[i - 1];
    score += d * d;
  }
  return score;
}

export interface SkewOptions {
  /**
   * How ink is told from paper. `global` (default): Otsu threshold. `local`: a pixel is ink when it is darker than its
   * own neighbourhood by a margin, and a margin of the page edge is ignored. `local` suits photographed covers and
   * dark boards, where one global threshold turns the whole page into ink and the rotated page outline into the strongest line.
   */
  ink?: 'global' | 'local';
}

/** Ink mask of an analysis copy. `local` also leaves a 4 % border of the copy empty (scanner shadow, rotated page outline). */
function inkMask(small: GrayImage, mode: 'global' | 'local'): { ink: Uint8Array; count: number } {
  const w = small.width;
  const h = small.height;
  const ink = new Uint8Array(w * h);
  let count = 0;
  if (mode === 'local') {
    const mean = boxMean(small, Math.max(4, Math.round(small.dpi * 0.11)));
    const m = Math.round(0.04 * Math.min(w, h));
    for (let y = m; y < h - m; y++) {
      for (let x = m; x < w - m; x++) {
        const i = y * w + x;
        if (small.data[i] < mean[i] - 12) { ink[i] = 1; count++; }
      }
    }
  } else {
    const thr = Math.min(200, otsuThreshold(small));
    for (let i = 0; i < ink.length; i++) if (small.data[i] <= thr) { ink[i] = 1; count++; }
  }
  return { ink, count };
}

/**
 * Clears 8-connected ink blobs that are too big to be text or a ruled line:
 * area over 1.2 % of the page, or touching the page edge with a box over 30 %
 * of the page in either direction (a dark scan border). Returns the remaining ink.
 */
function dropBigBlobs(ink: Uint8Array, w: number, h: number): { mask: Uint8Array; count: number } {
  const mask = ink.slice();
  const seen = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  const maxArea = w * h * 0.012;
  let count = 0;
  for (let start = 0; start < w * h; start++) {
    if (!mask[start] || seen[start]) continue;
    let sp = 0;
    stack[sp++] = start;
    seen[start] = 1;
    const members: number[] = [];
    let x0 = w, y0 = h, x1 = 0, y1 = 0;
    while (sp) {
      const p = stack[--sp];
      members.push(p);
      const px = p % w;
      const py = (p - px) / w;
      if (px < x0) x0 = px;
      if (px > x1) x1 = px;
      if (py < y0) y0 = py;
      if (py > y1) y1 = py;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = py + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = px + dx;
          if (xx < 0 || xx >= w) continue;
          const q = yy * w + xx;
          if (mask[q] && !seen[q]) { seen[q] = 1; stack[sp++] = q; }
        }
      }
    }
    const edge = x0 === 0 || y0 === 0 || x1 === w - 1 || y1 === h - 1;
    const big = members.length > maxArea || (edge && ((x1 - x0 + 1) > w * 0.3 || (y1 - y0 + 1) > h * 0.3) && members.length > (w + h) * 0.5);
    if (big) for (const p of members) mask[p] = 0;
    else count += members.length;
  }
  return { mask, count };
}

/**
 * Finds the page skew in degrees within +-`maxAngle`. Works on a copy
 * downscaled to about 100 dpi equivalent and at most ~400k ink points.
 * Accuracy is about 0.05 degrees on text pages with 15+ lines.
 */
export function estimateSkew(g: GrayImage, maxAngle = 6, options: SkewOptions = {}): SkewResult {
  const target = 110; // dpi of the analysis copy
  const small = g.dpi > target * 1.25 ? resizeGray(g, target / g.dpi) : g;
  const w = small.width;
  const h = small.height;
  // Ink mask without the big blobs (dark page edges, photographs, seals, solid boxes): they have no line structure and pull the estimate to their own outline.
  const { ink, count: inkCount } = inkMask(small, options.ink ?? 'global');
  const splat = options.ink === 'local';
  let count = inkCount;
  if (count < 200) return { angle: 0, confidence: 1 };
  const kept = dropBigBlobs(ink, w, h);
  if (kept.count >= 200) { ink.set(kept.mask); count = kept.count; }
  // Sample ink points on a stride so the count stays bounded and deterministic.
  const stride = Math.max(1, Math.ceil(count / 400000));
  const xs = new Int32Array(Math.ceil(count / stride) + 1);
  const ys = new Int32Array(xs.length);
  let n = 0;
  let seen = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (ink[y * w + x]) {
        if (seen++ % stride === 0) { xs[n] = x; ys[n] = y; n++; }
      }
    }
  }
  const cx = (w - 1) / 2;
  const cy = (h - 1) / 2;
  const bins = new Float64Array(Math.ceil(Math.hypot(w, h)) + 4);
  const base = profileScore(xs, ys, n, 0, bins, cx, cy, splat);
  let best = 0;
  let bestScore = base;
  for (let a = -maxAngle; a <= maxAngle + 1e-9; a += 0.25) {
    const s = profileScore(xs, ys, n, a, bins, cx, cy, splat);
    if (s > bestScore) { bestScore = s; best = a; }
  }
  let step = 0.1;
  for (let round = 0; round < 3; round++) {
    const center = best;
    for (let a = center - step * 2.5; a <= center + step * 2.5 + 1e-9; a += step) {
      const s = profileScore(xs, ys, n, a, bins, cx, cy, splat);
      if (s > bestScore) { bestScore = s; best = a; }
    }
    step /= 3;
  }
  // A peak on the edge of the search range means the content has no line structure to measure: no evidence.
  if (Math.abs(best) > maxAngle - 0.3) return { angle: 0, confidence: 1 };
  return { angle: Math.round(best * 1000) / 1000, confidence: base > 0 ? bestScore / base : 1 };
}

/**
 * Sharpens a rough skew estimate on a finer copy (about 220 dpi): searches
 * +-`range` degrees around `angle` in 0.02 steps, then 0.005, and fits a
 * parabola through the peak. Typically good to about 0.01 degrees. Returns the input if there is no ink to measure.
 */
export function refineSkew(g: GrayImage, angle: number, range = 0.25, options: SkewOptions = {}): number {
  const target = 220;
  const small = g.dpi > target * 1.2 ? resizeGray(g, target / g.dpi) : g;
  const w = small.width;
  const h = small.height;
  const { ink, count: inkCount } = inkMask(small, options.ink ?? 'global');
  const splat = options.ink === 'local';
  let count = inkCount;
  if (count < 400) return angle;
  const kept = dropBigBlobs(ink, w, h);
  if (kept.count >= 400) { ink.set(kept.mask); count = kept.count; }
  const stride = Math.max(1, Math.ceil(count / 600000));
  const xs = new Int32Array(Math.ceil(count / stride) + 1);
  const ys = new Int32Array(xs.length);
  let n = 0;
  let seen = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (ink[y * w + x] && seen++ % stride === 0) { xs[n] = x; ys[n] = y; n++; }
  const cx = (w - 1) / 2;
  const cy = (h - 1) / 2;
  const bins = new Float64Array(Math.ceil(Math.hypot(w, h)) + 4);
  let best = angle;
  let bestScore = -1;
  const scan = (center: number, half: number, step: number) => {
    for (let a = center - half; a <= center + half + 1e-9; a += step) {
      const sc = profileScore(xs, ys, n, a, bins, cx, cy, splat);
      if (sc > bestScore) { bestScore = sc; best = a; }
    }
  };
  scan(angle, range, 0.02);
  scan(best, 0.02, 0.005);
  const left = profileScore(xs, ys, n, best - 0.005, bins, cx, cy, splat);
  const right = profileScore(xs, ys, n, best + 0.005, bins, cx, cy, splat);
  const denom = left - 2 * bestScore + right;
  const shift = denom < 0 ? Math.max(-0.005, Math.min(0.005, (0.005 * (left - right)) / (2 * denom))) : 0;
  return Math.round((best + shift) * 10000) / 10000;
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
