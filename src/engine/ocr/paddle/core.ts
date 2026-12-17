/**
 * PaddleOCR (PP-OCR) text detection + recognition, runtime-neutral.
 * Pre- and post-processing live here; the neural nets are reached through the
 * small `Net` interface so Node (onnxruntime-web, wasm) and the browser can
 * share the code. No network, no files: the caller supplies the models.
 *
 * Output is the same shape the Tesseract worker produces (RawOcrLine[]), in
 * pixels of the image given, so the rest of the pipeline is unchanged.
 */
import type { RawOcrLine } from '../../platform/types';

/** One loaded network: takes a float32 NCHW tensor, returns the first output. */
export interface Net {
  run(input: Float32Array, dims: [number, number, number, number]): Promise<{ data: Float32Array; dims: readonly number[] }>;
}

export interface PaddleModels {
  det: Net;
  rec: Net;
  /** CTC character list, index i of the list is class i + 1 (class 0 is blank). A trailing space class is added by the decoder. */
  dict: string[];
}

export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray | Uint8Array;
}

export interface PaddleOptions {
  /** Treat the whole image as one text line (Tesseract psm 7, 8, 10, 13). Skips detection. */
  singleLine?: boolean;
  /** Longest side fed to the detector, pixels. Default 2560. */
  detMaxSide?: number;
  /** DB binarisation threshold on the probability map. Default 0.3. */
  detThresh?: number;
  /** Minimum mean probability of a detected box. Default 0.6. */
  boxThresh?: number;
  /** Box growth factor. Default 1.5. */
  unclipRatio?: number;
}

interface Rect { x0: number; y0: number; x1: number; y1: number }

const REC_HEIGHT = 48;
const REC_MAX_WIDTH = 3200;

// ---- image helpers -------------------------------------------------------------------------------------------

function lum(d: ArrayLike<number>, i: number): number {
  return 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
}

/** Bilinear resize of a rectangle of an RGBA image into a float BGR CHW tensor, normalised as (v/255 - mean)/std. */
function toTensor(img: RgbaImage, r: Rect, outW: number, outH: number, mean: number[], std: number[], padTo?: { w: number; h: number }): Float32Array {
  const W = padTo?.w ?? outW;
  const H = padTo?.h ?? outH;
  const out = new Float32Array(3 * W * H);
  const sw = r.x1 - r.x0;
  const sh = r.y1 - r.y0;
  const fx = sw / outW;
  const fy = sh / outH;
  const d = img.data;
  const plane = W * H;
  // Pad value: normalised zero, as the reference preprocessors pad with 0 after normalising.
  for (let y = 0; y < outH; y++) {
    const sy = Math.min(sh - 1, Math.max(0, (y + 0.5) * fy - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(sh - 1, y0 + 1);
    const wy = sy - y0;
    for (let x = 0; x < outW; x++) {
      const sx = Math.min(sw - 1, Math.max(0, (x + 0.5) * fx - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(sw - 1, x0 + 1);
      const wx = sx - x0;
      const i00 = ((r.y0 + y0) * img.width + r.x0 + x0) * 4;
      const i01 = ((r.y0 + y0) * img.width + r.x0 + x1) * 4;
      const i10 = ((r.y0 + y1) * img.width + r.x0 + x0) * 4;
      const i11 = ((r.y0 + y1) * img.width + r.x0 + x1) * 4;
      for (let c = 0; c < 3; c++) {
        const v = (d[i00 + c] * (1 - wx) + d[i01 + c] * wx) * (1 - wy) + (d[i10 + c] * (1 - wx) + d[i11 + c] * wx) * wy;
        // Output channel order is BGR (the reference models were trained on cv2 images).
        out[(2 - c) * plane + y * W + x] = (v / 255 - mean[2 - c]) / std[2 - c];
      }
    }
  }
  return out;
}

/** Otsu threshold of the luminance inside a rectangle. */
function otsu(img: RgbaImage, r: Rect): number {
  const hist = new Uint32Array(256);
  let n = 0;
  for (let y = r.y0; y < r.y1; y++) {
    for (let x = r.x0; x < r.x1; x++) {
      hist[Math.round(lum(img.data, (y * img.width + x) * 4))]++;
      n++;
    }
  }
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let wB = 0;
  let sumB = 0;
  let best = 0;
  let thr = 127;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = n - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) {
      best = between;
      thr = t;
    }
  }
  return thr;
}

/** Ink mask of a rectangle: the minority side of Otsu's split (text is the smaller class). */
function inkMask(img: RgbaImage, r: Rect): { mask: Uint8Array; w: number; h: number } {
  const w = r.x1 - r.x0;
  const h = r.y1 - r.y0;
  const thr = otsu(img, r);
  const mask = new Uint8Array(w * h);
  let dark = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = lum(img.data, ((r.y0 + y) * img.width + r.x0 + x) * 4) <= thr ? 1 : 0;
      mask[y * w + x] = v;
      dark += v;
    }
  }
  if (dark > (w * h) / 2) for (let i = 0; i < mask.length; i++) mask[i] ^= 1;
  return { mask, w, h };
}

/** Tight bounding box of the ink inside a rectangle (null when there is none). */
export function inkBounds(img: RgbaImage, r: Rect): Rect | null {
  if (r.x1 - r.x0 < 1 || r.y1 - r.y0 < 1) return null;
  const { mask, w, h } = inkMask(img, r);
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (mask[y * w + x]) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return null;
  return { x0: r.x0 + x0, y0: r.y0 + y0, x1: r.x0 + x1 + 1, y1: r.y0 + y1 + 1 };
}

// ---- detection ------------------------------------------------------------------------------------------------

/** Finds text boxes (axis-aligned, image pixels), reading order. */
export async function detectBoxes(det: Net, img: RgbaImage, options: PaddleOptions = {}): Promise<Rect[]> {
  const maxSide = options.detMaxSide ?? 2560;
  const thresh = options.detThresh ?? 0.3;
  const boxThresh = options.boxThresh ?? 0.6;
  const unclip = options.unclipRatio ?? 1.5;
  const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
  const rw = Math.max(32, Math.round((img.width * scale) / 32) * 32);
  const rh = Math.max(32, Math.round((img.height * scale) / 32) * 32);
  const input = toTensor(img, { x0: 0, y0: 0, x1: img.width, y1: img.height }, rw, rh, [0.485, 0.456, 0.406], [0.229, 0.224, 0.225]);
  const out = await det.run(input, [1, 3, rh, rw]);
  const prob = out.data;
  const ow = out.dims[out.dims.length - 1];
  const oh = out.dims[out.dims.length - 2];
  // Connected components (8-neighbour) of prob > thresh.
  const label = new Int32Array(ow * oh);
  const stack = new Int32Array(ow * oh);
  const boxes: Rect[] = [];
  let id = 0;
  for (let s = 0; s < ow * oh; s++) {
    if (label[s] || prob[s] <= thresh) continue;
    id++;
    let sp = 0;
    stack[sp++] = s;
    label[s] = id;
    let x0 = ow, y0 = oh, x1 = -1, y1 = -1, sum = 0, cnt = 0;
    while (sp) {
      const p = stack[--sp];
      const px = p % ow;
      const py = (p - px) / ow;
      if (px < x0) x0 = px;
      if (px > x1) x1 = px;
      if (py < y0) y0 = py;
      if (py > y1) y1 = py;
      sum += prob[p];
      cnt++;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = py + dy;
        if (ny < 0 || ny >= oh) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = px + dx;
          if (nx < 0 || nx >= ow || (!dx && !dy)) continue;
          const q = ny * ow + nx;
          if (!label[q] && prob[q] > thresh) {
            label[q] = id;
            stack[sp++] = q;
          }
        }
      }
    }
    const w = x1 - x0 + 1;
    const h = y1 - y0 + 1;
    if (Math.min(w, h) < 3 || sum / cnt < boxThresh) continue;
    // DB unclip: grow the shrunk kernel by area * ratio / perimeter.
    const d = (w * h * unclip) / (2 * (w + h));
    const sx = img.width / ow;
    const sy = img.height / oh;
    boxes.push({
      x0: Math.max(0, Math.floor((x0 - d) * sx)),
      y0: Math.max(0, Math.floor((y0 - d) * sy)),
      x1: Math.min(img.width, Math.ceil((x1 + 1 + d) * sx)),
      y1: Math.min(img.height, Math.ceil((y1 + 1 + d) * sy)),
    });
  }
  return sortReadingOrder(boxes);
}

/** Top-to-bottom, left-to-right within a row. */
export function sortReadingOrder(boxes: Rect[]): Rect[] {
  const b = boxes.slice().sort((p, q) => p.y0 - q.y0 || p.x0 - q.x0);
  for (let i = 0; i < b.length - 1; i++) {
    for (let j = i; j >= 0; j--) {
      const a = b[j];
      const c = b[j + 1];
      const sameRow = Math.abs(c.y0 - a.y0) < Math.min(a.y1 - a.y0, c.y1 - c.y0) * 0.5;
      if (sameRow && c.x0 < a.x0) {
        b[j] = c;
        b[j + 1] = a;
      } else break;
    }
  }
  return b;
}

// ---- recognition ----------------------------------------------------------------------------------------------

interface CharHit { ch: string; t: number; tEnd: number; p: number }

/** CTC greedy decode of a [1, T, C] probability tensor. Class 0 is blank; the last class is the space. */
export function ctcDecode(data: Float32Array, steps: number, classes: number, dict: string[]): CharHit[] {
  const hits: CharHit[] = [];
  let prev = 0;
  for (let t = 0; t < steps; t++) {
    let best = 0;
    let bp = -1;
    const base = t * classes;
    for (let c = 0; c < classes; c++) {
      const v = data[base + c];
      if (v > bp) {
        bp = v;
        best = c;
      }
    }
    if (best !== 0 && best === prev && hits.length) {
      const last = hits[hits.length - 1];
      last.tEnd = t;
      if (bp > last.p) last.p = bp;
    } else if (best !== 0) {
      const ch = best - 1 < dict.length ? dict[best - 1] : ' ';
      hits.push({ ch, t, tEnd: t, p: bp });
    }
    prev = best;
  }
  return hits;
}

export interface RecWord { text: string; x0: number; x1: number; confidence: number }

/** Splits decoded characters into words with x-extents inside a box of width `boxW` / height `boxH`. */
export function hitsToWords(hits: CharHit[], steps: number, boxW: number, boxH: number): RecWord[] {
  const stepPx = boxW / steps;
  const centre = (h: CharHit) => ((h.t + h.tEnd + 1) / 2) * stepPx;
  // Median spacing between consecutive non-space characters: the typical glyph advance.
  const sp: number[] = [];
  for (let i = 1; i < hits.length; i++) if (hits[i].ch !== ' ' && hits[i - 1].ch !== ' ') sp.push(centre(hits[i]) - centre(hits[i - 1]));
  sp.sort((a, b) => a - b);
  const adv = sp.length ? Math.max(1, sp[Math.floor(sp.length / 2)]) : boxH * 0.5;
  const groups: CharHit[][] = [];
  let cur: CharHit[] = [];
  for (let i = 0; i < hits.length; i++) {
    const h = hits[i];
    if (h.ch === ' ') {
      if (cur.length) groups.push(cur);
      cur = [];
      continue;
    }
    // The model sometimes forgets the space: a gap far wider than a glyph advance starts a new word.
    if (cur.length && centre(h) - centre(cur[cur.length - 1]) > Math.max(2.6 * adv, 1.1 * boxH)) {
      groups.push(cur);
      cur = [];
    }
    cur.push(h);
  }
  if (cur.length) groups.push(cur);
  const half = adv / 2;
  const words: RecWord[] = groups.map(g => ({
    text: g.map(h => h.ch).join(''),
    x0: Math.max(0, centre(g[0]) - half),
    x1: Math.min(boxW, centre(g[g.length - 1]) + half),
    confidence: (100 * g.reduce((s, h) => s + h.p, 0)) / g.length,
  }));
  // Neighbouring words must not overlap: meet in the middle of the overlap.
  for (let i = 1; i < words.length; i++) {
    if (words[i].x0 < words[i - 1].x1) {
      const m = (words[i].x0 + words[i - 1].x1) / 2;
      words[i - 1].x1 = m;
      words[i].x0 = m;
    }
  }
  return words;
}

export async function recognizeBox(rec: Net, dict: string[], img: RgbaImage, box: Rect): Promise<RawOcrLine | null> {
  const bw = box.x1 - box.x0;
  const bh = box.y1 - box.y0;
  if (bw < 2 || bh < 2) return null;
  const width = Math.max(16, Math.min(REC_MAX_WIDTH, Math.ceil((REC_HEIGHT * bw) / bh)));
  const input = toTensor(img, box, width, REC_HEIGHT, [0.5, 0.5, 0.5], [0.5, 0.5, 0.5]);
  const out = await rec.run(input, [1, 3, REC_HEIGHT, width]);
  const steps = out.dims[1];
  const classes = out.dims[2];
  const hits = ctcDecode(out.data, steps, classes, dict);
  const words = hitsToWords(hits, steps, bw, bh);
  if (!words.length) return null;
  const outWords: RawOcrLine['words'] = [];
  for (const w of words) {
    // Snap to the ink: look a little beyond the estimate, then keep the tight ink box.
    const pad = Math.max(2, Math.round(bh * 0.15));
    const sx0 = Math.max(box.x0, Math.floor(box.x0 + w.x0) - pad);
    const sx1 = Math.min(box.x1, Math.ceil(box.x0 + w.x1) + pad);
    const ink = inkBounds(img, { x0: sx0, y0: box.y0, x1: sx1, y1: box.y1 });
    const x0 = ink ? ink.x0 : box.x0 + w.x0;
    const x1 = ink ? ink.x1 : box.x0 + w.x1;
    const y0 = ink ? ink.y0 : box.y0;
    const y1 = ink ? ink.y1 : box.y1;
    outWords.push({ text: w.text, x0, y0, x1, y1, confidence: w.confidence });
  }
  return { words: outWords };
}

/** Reads one image: detection (unless `singleLine`) then recognition of each box. */
export async function recognizeImage(models: PaddleModels, img: RgbaImage, options: PaddleOptions = {}): Promise<RawOcrLine[]> {
  let boxes: Rect[];
  if (options.singleLine) {
    const ink = inkBounds(img, { x0: 0, y0: 0, x1: img.width, y1: img.height });
    if (!ink) return [];
    const m = Math.max(2, Math.round((ink.y1 - ink.y0) * 0.2));
    boxes = [{ x0: Math.max(0, ink.x0 - m), y0: Math.max(0, ink.y0 - m), x1: Math.min(img.width, ink.x1 + m), y1: Math.min(img.height, ink.y1 + m) }];
  } else {
    boxes = await detectBoxes(models.det, img, options);
  }
  const lines: RawOcrLine[] = [];
  for (const b of boxes) {
    const line = await recognizeBox(models.rec, models.dict, img, b);
    if (line) lines.push(line);
  }
  return lines;
}
