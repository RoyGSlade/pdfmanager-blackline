/**
 * Structure of a scanned page read from its pixels: page tilt, ruled lines (including short cell walls),
 * and hollow tick boxes / rating circles. Works on greyscale only, so a clean scan, a tilted grey scan and a
 * scan on a darker scanner bed all give the same kind of answer. Pure TypeScript; no DOM.
 *
 * Frame: the page is first rotated by `-angle` (about the image centre) so its ruling is level. Everything
 * returned is in that levelled frame, in page points (origin top-left). `frame.toPage` maps a levelled point
 * back to the scan as it is stored; `frame.toLevel` goes the other way.
 */
import { findRules } from '../formDoctor/layout';
import type { Rect, Rule } from './vector';

export interface Gray { width: number; height: number; data: Uint8Array }

export interface LevelFrame {
  /** Tilt that was removed, radians (0 when the page is already level). */
  angle: number;
  /** Rotation centre, points. */
  cx: number;
  cy: number;
  toPage(x: number, y: number): [number, number];
  toLevel(x: number, y: number): [number, number];
}

export interface RasterStructure {
  frame: LevelFrame;
  /** Leaning strokes the height of print (the slashes of a written date). */
  slashes: { x: number; y: number; w: number; h: number }[];
  /** Paper-relative brightness (0 to 255, 255 = as bright as the paper) of the part of a box that holds no ink. */
  shade(b: { x: number; y: number; w: number; h: number }): number;
  rules: Rule[];
  /** Hollow boxes and circles (ring-shaped marks), as stroked rects. */
  rings: Rect[];
  /** Tilt in degrees (for reports). */
  tiltDeg: number;
}

export function rgbaToGray(rgba: ArrayLike<number>, width: number, height: number): Gray {
  const data = new Uint8Array(width * height);
  for (let i = 0; i < width * height; i++) data[i] = (rgba[i * 4] * 77 + rgba[i * 4 + 1] * 151 + rgba[i * 4 + 2] * 28) >> 8;
  return { width, height, data };
}

/** Box blur by running sums (radius r, clamped edges). */
function boxBlur(g: Gray, r: number): Float32Array {
  const { width: W, height: H, data } = g;
  const tmp = new Float32Array(W * H);
  const out = new Float32Array(W * H);
  const n = 2 * r + 1;
  for (let y = 0; y < H; y++) {
    let sum = 0;
    for (let k = -r; k <= r; k++) sum += data[y * W + Math.min(W - 1, Math.max(0, k))];
    for (let x = 0; x < W; x++) {
      tmp[y * W + x] = sum / n;
      sum += data[y * W + Math.min(W - 1, x + r + 1)] - data[y * W + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < W; x++) {
    let sum = 0;
    for (let k = -r; k <= r; k++) sum += tmp[Math.min(H - 1, Math.max(0, k)) * W + x];
    for (let y = 0; y < H; y++) {
      out[y * W + x] = sum / n;
      sum += tmp[Math.min(H - 1, y + r + 1) * W + x] - tmp[Math.max(0, y - r) * W + x];
    }
  }
  return out;
}

/** Brightness of the paper: the 90th percentile of the grey values. */
export function paperLevel(g: Gray, skip?: Uint8Array): number {
  const hist = new Uint32Array(256);
  let total = 0;
  for (let i = 0; i < g.data.length; i += 3) { if (skip?.[i]) continue; hist[g.data[i]]++; total++; }
  let acc = 0;
  for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc >= total * 0.1) return v; }
  return 255;
}

/**
 * Where the scanner bed shows around a page (a darker uniform border): 1 for bed pixels, grown a few pixels
 * so the page's own edge is not read as a ruled line. Returns undefined when the page fills the image.
 */
export function bedMask(g: Gray, margin: number): Uint8Array | undefined {
  const { width: W, height: H } = g;
  const blur = boxBlur(g, 3);
  // Mean of the outer strip versus the centre.
  let edge = 0, ne = 0, centre = 0, nc = 0;
  const m = Math.max(2, Math.round(Math.min(W, H) * 0.008));
  for (let y = 0; y < H; y += 2) for (let x = 0; x < W; x += 2) {
    const v = blur[y * W + x];
    if (x < m || y < m || x >= W - m || y >= H - m) { edge += v; ne++; }
    else if (x > W * 0.3 && x < W * 0.7 && y > H * 0.3 && y < H * 0.7) { centre += v; nc++; }
  }
  if (!ne || !nc) return undefined;
  edge /= ne; centre /= nc;
  if (centre - edge < 25) return undefined;
  // The paper is much brighter than the bed: half way between them separates the two.
  const paper = paperLevel(g);
  const cut = (edge + Math.max(paper, centre)) / 2;
  const outside = new Uint8Array(W * H);
  const stack: number[] = [];
  const push = (p: number) => { if (!outside[p] && blur[p] < cut) { outside[p] = 1; stack.push(p); } };
  for (let x = 0; x < W; x++) { push(x); push((H - 1) * W + x); }
  for (let y = 0; y < H; y++) { push(y * W); push(y * W + W - 1); }
  while (stack.length) {
    const p = stack.pop()!;
    const x = p % W, y = (p - x) / W;
    if (x > 0) push(p - 1);
    if (x < W - 1) push(p + 1);
    if (y > 0) push(p - W);
    if (y < H - 1) push(p + W);
  }
  // Grow by `margin` pixels (separable max filter).
  const grow = (src: Uint8Array, horizontal: boolean): Uint8Array => {
    const dst = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      if (!src[y * W + x]) continue;
      if (horizontal) for (let k = Math.max(0, x - margin); k <= Math.min(W - 1, x + margin); k++) dst[y * W + k] = 1;
      else for (let k = Math.max(0, y - margin); k <= Math.min(H - 1, y + margin); k++) dst[k * W + x] = 1;
    }
    return dst;
  };
  return grow(grow(outside, true), false);
}

/** Estimates the tilt (radians, positive = content runs down to the right) from where dark pixels line up in rows. */
export function estimateTilt(dark: Uint8Array, W: number, H: number, maxDeg = 3.5): number {
  const xs: number[] = [], ys: number[] = [];
  const stride = Math.max(1, Math.floor(dark.length / 400000));
  for (let i = 0; i < dark.length; i += stride) if (dark[i]) { const x = i % W; xs.push(x - W / 2); ys.push(Math.floor(i / W) - H / 2); }
  if (xs.length < 200) return 0;
  const bins = new Float64Array(H * 2 + 8);
  const score = (a: number) => {
    const s = Math.sin(a), c = Math.cos(a);
    bins.fill(0);
    for (let i = 0; i < xs.length; i++) bins[Math.round(ys[i] * c - xs[i] * s + H)]++;
    let t = 0;
    for (let i = 0; i < bins.length; i++) t += bins[i] * bins[i];
    return t;
  };
  let best = 0, bestScore = score(0);
  const step = 0.1 * Math.PI / 180;
  for (let a = -maxDeg * Math.PI / 180; a <= maxDeg * Math.PI / 180 + 1e-9; a += step) {
    const sc = score(a);
    if (sc > bestScore) { bestScore = sc; best = a; }
  }
  const fine = 0.025 * Math.PI / 180;
  const centre = best;
  for (let a = centre - 4 * step; a <= centre + 4 * step + 1e-9; a += fine) {
    const sc = score(a);
    if (sc > bestScore) { bestScore = sc; best = a; }
  }
  // Level pages (the common case) stay exactly as they are.
  return Math.abs(best) < 0.12 * Math.PI / 180 ? 0 : best;
}

/** Rotates the grey image so content tilted by `angle` becomes level (bilinear); pixels from outside the image are white. */
export function levelGray(g: Gray, angle: number, outside?: Uint8Array): Gray {
  if (angle === 0 && !outside) return g;
  const { width: W, height: H } = g;
  const src = g.data;
  const dst = new Uint8Array(W * H);
  const s = Math.sin(angle), c = Math.cos(angle);
  const cx = W / 2, cy = H / 2;
  const get = (x: number, y: number) => (x < 0 || y < 0 || x >= W || y >= H || outside?.[y * W + x] ? 255 : src[y * W + x]);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    // Source position of this level pixel: rotate by -angle... (inverse of estimateTilt's frame).
    const dx = x - cx, dy = y - cy;
    const sx = c * dx - s * dy + cx;
    const sy = s * dx + c * dy + cy;
    if (angle === 0) { dst[y * W + x] = get(x, y); continue; }
    const x0 = Math.floor(sx), y0 = Math.floor(sy);
    const fx = sx - x0, fy = sy - y0;
    const v = get(x0, y0) * (1 - fx) * (1 - fy) + get(x0 + 1, y0) * fx * (1 - fy) + get(x0, y0 + 1) * (1 - fx) * fy + get(x0 + 1, y0 + 1) * fx * fy;
    dst[y * W + x] = v;
  }
  return { width: W, height: H, data: dst };
}

export function makeFrame(angle: number, W: number, H: number, scale: number): LevelFrame {
  const s = Math.sin(angle), c = Math.cos(angle);
  const cx = W / 2 / scale, cy = H / 2 / scale;
  return {
    angle, cx, cy,
    // level -> page : the sampling map used by levelGray (x_page = c*dx - s*dy)
    toPage: (x, y) => { const dx = x - cx, dy = y - cy; return [c * dx - s * dy + cx, s * dx + c * dy + cy]; },
    toLevel: (x, y) => { const dx = x - cx, dy = y - cy; return [c * dx + s * dy + cx, -s * dx + c * dy + cy]; },
  };
}

/** Dark pixels: clearly darker than the paper. */
export function darkMask(g: Gray, paper: number): Uint8Array {
  const dark = new Uint8Array(g.data.length);
  const thr = Math.max(40, paper - 62);
  for (let i = 0; i < dark.length; i++) dark[i] = g.data[i] < thr ? 1 : 0;
  return dark;
}

/** Scan noise breaks one printed line into pieces a few points apart; join pieces on the same line that nearly touch. */
export function joinBrokenRules(rules: Rule[], gap = 4.5, offset = 1.2): Rule[] {
  const out: Rule[] = [];
  const sorted = [...rules].sort((a, b) => (a.dir < b.dir ? -1 : a.dir > b.dir ? 1 : 0) || a.at - b.at || a.from - b.from);
  for (const r of sorted) {
    const prev = [...out].reverse().find(o => o.dir === r.dir && Math.abs(o.at - r.at) <= offset && r.from <= o.to + gap && r.to >= o.from - gap);
    if (prev) {
      const wa = prev.to - prev.from, wb = r.to - r.from;
      prev.at = (prev.at * wa + r.at * wb) / (wa + wb);
      prev.from = Math.min(prev.from, r.from); prev.to = Math.max(prev.to, r.to); prev.width = Math.max(prev.width, r.width);
    } else out.push({ ...r });
  }
  return out;
}

/**
 * Short vertical walls (cell edges of combs, tick-box rows and table rows are shorter than the longest-line
 * finder looks for): between two level rules that sit one above the other, columns that are dark all the way.
 */
export function shortWalls(dark: Uint8Array, W: number, H: number, scale: number, rules: Rule[]): Rule[] {
  const hs = rules.filter(r => r.dir === 'h');
  const vs = rules.filter(r => r.dir === 'v');
  const out: Rule[] = [];
  for (const top of hs) {
    // the next rule below that overlaps it
    let bot: Rule | undefined;
    for (const o of hs) {
      if (o === top || o.at <= top.at + 4) continue;
      const ov = Math.min(o.to, top.to) - Math.max(o.from, top.from);
      if (ov < 0.5 * Math.min(o.to - o.from, top.to - top.from)) continue;
      if (!bot || o.at < bot.at) bot = o;
    }
    if (!bot || bot.at - top.at > 42) continue;
    const from = Math.max(top.from, bot.from), to = Math.min(top.to, bot.to);
    const y0 = Math.round((top.at + top.width / 2) * scale) + 1, y1 = Math.round((bot.at - bot.width / 2) * scale) - 1;
    if (y1 - y0 < 4) continue;
    const x0 = Math.max(0, Math.round(from * scale)), x1 = Math.min(W - 1, Math.round(to * scale));
    const cols: boolean[] = [];
    for (let x = x0; x <= x1; x++) {
      let n = 0;
      for (let y = y0; y <= y1; y++) n += dark[y * W + x];
      cols.push(n >= 0.88 * (y1 - y0 + 1));
    }
    for (let i = 0; i < cols.length; i++) {
      if (!cols[i]) continue;
      let j = i;
      while (j + 1 < cols.length && cols[j + 1]) j++;
      const centre = (x0 + (i + j) / 2 + 0.5) / scale;
      const thick = (j - i + 1) / scale;
      i = j;
      if (thick > 3.5) continue;
      if (vs.some(v => Math.abs(v.at - centre) < 1.6 && v.from <= top.at + 2 && v.to >= bot.at - 2)) continue;
      if (out.some(v => Math.abs(v.at - centre) < 1.6 && Math.abs(v.from - top.at) < 2)) continue;
      out.push({ dir: 'v', at: centre, from: top.at, to: bot.at, width: Math.max(0.4, thick * 0.6) });
    }
  }
  return out;
}

/**
 * Hollow marks the size of a tick box: a closed outline (square, rounded square or circle) with empty inside,
 * found as small ring-shaped connected components. Printed letters are smaller than this.
 */
export function findMarks(dark: Uint8Array, W: number, H: number, scale: number): { rings: Rect[]; slashes: { x: number; y: number; w: number; h: number }[] } {
  const label = new Int32Array(W * H);
  const rings: Rect[] = [];
  const slashes: { x: number; y: number; w: number; h: number }[] = [];
  const stack = new Int32Array(W * H);
  const lo = 8.5 * scale, hi = 30 * scale;
  let next = 0;
  for (let start = 0; start < W * H; start++) {
    if (!dark[start] || label[start]) continue;
    next++;
    let sp = 0; stack[sp++] = start; label[start] = next;
    let minX = W, maxX = 0, minY = H, maxY = 0, count = 0, tooBig = false;
    while (sp) {
      const p = stack[--sp];
      const x = p % W, y = (p - x) / W;
      count++;
      if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (maxX - minX > hi * 1.5 || maxY - minY > hi * 1.5) tooBig = true;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const q = ny * W + nx;
        if (dark[q] && !label[q]) { label[q] = next; stack[sp++] = q; }
      }
    }
    if (tooBig) continue;
    const w = maxX - minX + 1, h = maxY - minY + 1;
    // A slash: a thin stroke that leans (its top is right of its bottom), the height of a line of print.
    if (h >= 6 * scale && h <= 18 * scale && w >= 1.8 * scale && w <= 9 * scale && h > 1.5 * w) {
      let top = 0, topN = 0, bot = 0, botN = 0;
      for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) if (label[y * W + x] === next) { if (y < minY + h * 0.35) { top += x; topN++; } else if (y > maxY - h * 0.35) { bot += x; botN++; } }
      if (topN && botN && top / topN - bot / botN > 0.35 * w && count < w * h * 0.6) slashes.push({ x: minX / scale, y: minY / scale, w: w / scale, h: h / scale });
      continue;
    }
    if (w < lo || h < lo || w > hi || h > hi) continue;
    const ratio = w / h;
    if (ratio < 0.7 || ratio > 1.45) continue;
    const fill = count / (w * h);
    if (fill < 0.1 || fill > 0.6) continue;
    // Empty inside: the middle half holds (almost) nothing dark.
    let inner = 0, innerN = 0;
    for (let y = minY + Math.floor(h * 0.3); y <= maxY - Math.floor(h * 0.3); y++) for (let x = minX + Math.floor(w * 0.3); x <= maxX - Math.floor(w * 0.3); x++) { inner += dark[y * W + x]; innerN++; }
    if (innerN && inner / innerN > 0.08) continue;
    // The ring is closed all round: dark on every side of the middle row and column.
    const midY = Math.floor((minY + maxY) / 2), midX = Math.floor((minX + maxX) / 2);
    const hit = (x0: number, x1: number, y0: number, y1: number) => { for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (label[y * W + x] === next) return true; return false; };
    const t = Math.max(1, Math.round(scale * 0.6));
    if (!hit(minX, minX + t, midY - 1, midY + 1) || !hit(maxX - t, maxX, midY - 1, midY + 1) || !hit(midX - 1, midX + 1, minY, minY + t) || !hit(midX - 1, midX + 1, maxY - t, maxY)) continue;
    const lw = Math.max(0.5, (count / (2 * (w + h))) / scale);
    rings.push({ x: minX / scale, y: minY / scale, w: w / scale, h: h / scale, stroked: true, lineWidth: lw, inXObject: false });
  }
  return { rings, slashes };
}

/** Runs the whole analysis on one rendered page. `scale` is pixels per point. */
export function analyseScan(gray: Gray, scale: number): { structure: Omit<RasterStructure, 'frame'> & { frame: LevelFrame }; level: Gray; dark: Uint8Array } {
  const { width: W, height: H } = gray;
  const bed = bedMask(gray, Math.max(3, Math.round(2.2 * scale)));
  const paper = paperLevel(gray, bed);
  let dark0 = darkMask(gray, paper);
  if (bed) for (let i = 0; i < dark0.length; i++) if (bed[i]) dark0[i] = 0;
  const angle = estimateTilt(dark0, W, H);
  const level = levelGray(gray, angle, bed);
  const dark = angle === 0 && !bed ? dark0 : darkMask(level, paper);
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) { const v = dark[i] ? 0 : 255; rgba[i * 4] = v; rgba[i * 4 + 1] = v; rgba[i * 4 + 2] = v; rgba[i * 4 + 3] = 255; }
  const height = H / scale;
  const found = findRules({ width: W, height: H, data: rgba }, scale, height);
  // Blur and thresholding fatten a stroke by about a pixel each way; scale back to the width the page would have drawn.
  const drawn = (t: number) => Math.max(0.4, t * 0.6);
  const rules: Rule[] = found.map(r => {
    if (Math.abs(r.y1 - r.y2) < 1e-6) return { dir: 'h' as const, at: height - r.y1, from: Math.min(r.x1, r.x2), to: Math.max(r.x1, r.x2), width: drawn(r.thickness) };
    return { dir: 'v' as const, at: r.x1, from: height - Math.max(r.y1, r.y2), to: height - Math.min(r.y1, r.y2), width: drawn(r.thickness) };
  });
  const joined = joinBrokenRules(rules);
  rules.length = 0;
  rules.push(...joined);
  rules.push(...shortWalls(dark, W, H, scale, rules));
  const { rings, slashes } = findMarks(dark, W, H, scale);
  const shade = (b: { x: number; y: number; w: number; h: number }) => {
    let sum = 0, n = 0;
    const x0 = Math.max(0, Math.floor(b.x * scale) + 2), x1 = Math.min(W - 1, Math.ceil((b.x + b.w) * scale) - 2);
    const y0 = Math.max(0, Math.floor(b.y * scale) + 2), y1 = Math.min(H - 1, Math.ceil((b.y + b.h) * scale) - 2);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const i = y * W + x; if (!dark[i]) { sum += level.data[i]; n++; } }
    return n ? Math.min(255, (255 * sum) / n / paper) : 255;
  };
  return { structure: { frame: makeFrame(angle, W, H, scale), rules, rings, slashes, shade, tiltDeg: angle * 180 / Math.PI }, level, dark };
}
