/**
 * Vector geometry of a page: ruled lines and boxes, read from the PDF's own
 * drawing operators through PDF.js. Everything is in page points, origin
 * top-left, y down, after the page's /Rotate (the document model convention).
 * No form dictionary is read; this only sees what the page draws.
 */
import type { PDFPageProxy } from 'pdfjs-dist';

export interface Rgb { r: number; g: number; b: number }

/** A straight horizontal or vertical stroke or thin filled bar. */
export interface Rule {
  /** 'h' runs left to right at y; 'v' runs top to bottom at x. */
  dir: 'h' | 'v';
  /** The fixed coordinate: y for 'h', x for 'v'. */
  at: number;
  /** Start along the line. */
  from: number;
  /** End along the line. */
  to: number;
  /** Drawn thickness in points. */
  width: number;
}

/** A rectangle that was stroked, filled, or both. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
  stroked: boolean;
  /** Fill colour, or undefined when only stroked. */
  fill?: Rgb;
  /** Stroke width in points (0 when not stroked). */
  lineWidth: number;
  /** True when drawn inside a form XObject (flattened widget appearances live there). */
  inXObject: boolean;
}

export interface PageVectors {
  width: number;
  height: number;
  rules: Rule[];
  rects: Rect[];
  /** Rectangles filled white (entry boxes knocked out of a tinted form background). Never stroked. */
  whites: Rect[];
  /** Number of image paint operations (a scanned page has images and almost no rules). */
  images: number;
  /** Where each painted image sits on the page (its unit square under the placement matrix). */
  imageRects?: { x: number; y: number; w: number; h: number }[];
  /** Scans only: brightness of the inkless part of a box relative to the paper (255 = paper white). */
  shade?: (b: { x: number; y: number; w: number; h: number }) => number;
}

type M = [number, number, number, number, number, number];

function mul(a: M, b: M): M {
  return [
    a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}

function parseColour(value: unknown): Rgb | undefined {
  const text = Array.isArray(value) ? value[0] : value;
  if (typeof text !== 'string') return undefined;
  const m = /^#([0-9a-f]{6})$/i.exec(text);
  if (!m) return undefined;
  const n = parseInt(m[1], 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

const isWhite = (c: Rgb | undefined) => !!c && c.r > 245 && c.g > 245 && c.b > 245;

const OP = {
  save: 10, restore: 11, transform: 12, setLineWidth: 2, setStrokeRGBColor: 58, setFillRGBColor: 59,
  constructPath: 91, formBegin: 74, formEnd: 75,
  stroke: 20, closeStroke: 21, fill: 22, eoFill: 23, fillStroke: 24, eoFillStroke: 25, closeFillStroke: 26, closeEOFillStroke: 27,
  paintImageXObject: 85, paintInlineImageXObject: 86, paintImageMaskXObject: 83, paintImageXObjectRepeat: 88,
  setStrokeColorSpace: 56, setFillColorSpace: 57, setStrokeColor: 54, setFillColor: 55, setStrokeColorN: 56,
};
const STROKES = new Set([OP.stroke, OP.closeStroke, OP.fillStroke, OP.eoFillStroke, OP.closeFillStroke, OP.closeEOFillStroke]);
const FILLS = new Set([OP.fill, OP.eoFill, OP.fillStroke, OP.eoFillStroke, OP.closeFillStroke, OP.closeEOFillStroke]);

interface State { ctm: M; lineWidth: number; fill?: Rgb; stroke?: Rgb }

/** Reads every ruled line and box a page draws. */
export async function extractVectors(page: PDFPageProxy): Promise<PageVectors> {
  const viewport = page.getViewport({ scale: 1 });
  const vt = Array.from(viewport.transform as ArrayLike<number>) as M;
  const list = await page.getOperatorList({ annotationMode: 0 } as never);
  const rules: Rule[] = [];
  const rects: Rect[] = [];
  const whites: Rect[] = [];
  let images = 0;
  const imageRects: { x: number; y: number; w: number; h: number }[] = [];
  let state: State = { ctm: vt, lineWidth: 1, fill: { r: 0, g: 0, b: 0 }, stroke: { r: 0, g: 0, b: 0 } };
  const stack: State[] = [];
  let xobjectDepth = 0;
  const xobjectStack: State[] = [];

  const scaleOf = (m: M) => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
  const axisAligned = (m: M) => (Math.abs(m[1]) < 1e-6 && Math.abs(m[2]) < 1e-6) || (Math.abs(m[0]) < 1e-6 && Math.abs(m[3]) < 1e-6);

  const addRule = (dir: 'h' | 'v', at: number, a: number, b: number, width: number) => {
    const from = Math.min(a, b);
    const to = Math.max(a, b);
    if (to - from < 0.5) return;
    rules.push({ dir, at, from, to, width: Math.max(width, 0.1) });
  };

  const segment = (x0: number, y0: number, x1: number, y1: number, width: number) => {
    if (Math.abs(y0 - y1) < 0.05) addRule('h', (y0 + y1) / 2, x0, x1, width);
    else if (Math.abs(x0 - x1) < 0.05) addRule('v', (x0 + x1) / 2, y0, y1, width);
  };

  const paint = (op: number, data: ArrayLike<number>) => {
    const ctm = state.ctm;
    const strokes = STROKES.has(op);
    const fills = FILLS.has(op);
    if (!strokes && !fills) return;
    const lineWidth = state.lineWidth * scaleOf(ctm);
    const strokeVisible = strokes && !isWhite(state.stroke);
    const fillVisible = fills && !isWhite(state.fill);
    // Split the path into subpaths of device-space points.
    const subs: { pts: [number, number][]; closed: boolean }[] = [];
    let cur: { pts: [number, number][]; closed: boolean } | undefined;
    const pt = (x: number, y: number): [number, number] => [ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]];
    for (let i = 0; i < data.length;) {
      const code = data[i++];
      if (code === 0) { cur = { pts: [pt(data[i], data[i + 1])], closed: false }; subs.push(cur); i += 2; }
      else if (code === 1) { cur ??= (subs[subs.push({ pts: [], closed: false }) - 1]); cur.pts.push(pt(data[i], data[i + 1])); i += 2; }
      else if (code === 2) { cur?.pts.push(pt(data[i + 4], data[i + 5])); if (cur) cur.closed = false; i += 6; /* curve: mark as non-rectilinear */ if (cur) (cur as { curved?: boolean }).curved = true; }
      else if (code === 3) { cur?.pts.push(pt(data[i + 2], data[i + 3])); i += 4; if (cur) (cur as { curved?: boolean }).curved = true; }
      else if (code === 4) { if (cur) cur.closed = true; }
      else break;
    }
    if (!axisAligned(ctm)) return;
    for (const sub of subs) {
      if ((sub as { curved?: boolean }).curved) {
        // A small closed curve (a rating circle or a rounded tick box) stands in for its bounding square.
        if (strokeVisible && sub.pts.length >= 4) {
          const cx = sub.pts.map(c => c[0]), cy = sub.pts.map(c => c[1]);
          const x = Math.min(...cx), y = Math.min(...cy), w = Math.max(...cx) - x, h = Math.max(...cy) - y;
          if (w >= 5 && w <= 30 && h >= 5 && h <= 30 && w / h > 0.7 && w / h < 1.45) {
            rects.push({ x, y, w, h, stroked: true, fill: undefined, lineWidth, inXObject: xobjectDepth > 0 });
            addRule('h', y, x, x + w, lineWidth); addRule('h', y + h, x, x + w, lineWidth);
            addRule('v', x, y, y + h, lineWidth); addRule('v', x + w, y, y + h, lineWidth);
          }
        }
        continue;
      }
      const p = sub.pts;
      if (p.length < 2) continue;
      const first = p[0];
      const last = p[p.length - 1];
      const dupClose = p.length >= 5 && Math.abs(first[0] - last[0]) < 0.05 && Math.abs(first[1] - last[1]) < 0.05;
      const corners = dupClose ? p.slice(0, -1) : p;
      const isRect = corners.length === 4 && (sub.closed || dupClose || fills) &&
        ((Math.abs(corners[0][1] - corners[1][1]) < 0.05 && Math.abs(corners[1][0] - corners[2][0]) < 0.05 && Math.abs(corners[2][1] - corners[3][1]) < 0.05 && Math.abs(corners[3][0] - corners[0][0]) < 0.05) ||
         (Math.abs(corners[0][0] - corners[1][0]) < 0.05 && Math.abs(corners[1][1] - corners[2][1]) < 0.05 && Math.abs(corners[2][0] - corners[3][0]) < 0.05 && Math.abs(corners[3][1] - corners[0][1]) < 0.05));
      if (isRect) {
        const xs = corners.map(c => c[0]);
        const ys = corners.map(c => c[1]);
        const x = Math.min(...xs), y = Math.min(...ys), w = Math.max(...xs) - x, h = Math.max(...ys) - y;
        if (fills && !fillVisible && !strokeVisible && isWhite(state.fill) && w >= 4 && h >= 4) {
          whites.push({ x, y, w, h, stroked: false, fill: state.fill, lineWidth: 0, inXObject: xobjectDepth > 0 });
        } else if (fillVisible && Math.min(w, h) < 2.2 && !strokeVisible) {
          // A thin filled bar is a ruled line.
          if (w >= h) addRule('h', y + h / 2, x, x + w, h);
          else addRule('v', x + w / 2, y, y + h, w);
        } else if (fillVisible || strokeVisible) {
          if (w < 0.3 && h < 0.3) continue;
          rects.push({ x, y, w, h, stroked: strokeVisible, fill: fillVisible ? state.fill : undefined, lineWidth: strokeVisible ? lineWidth : 0, inXObject: xobjectDepth > 0 });
          if (strokeVisible) {
            addRule('h', y, x, x + w, lineWidth); addRule('h', y + h, x, x + w, lineWidth);
            addRule('v', x, y, y + h, lineWidth); addRule('v', x + w, y, y + h, lineWidth);
          }
        }
        continue;
      }
      if (strokeVisible) {
        for (let i = 0; i + 1 < p.length; i++) segment(p[i][0], p[i][1], p[i + 1][0], p[i + 1][1], lineWidth);
        if (sub.closed && p.length > 2) segment(p[p.length - 1][0], p[p.length - 1][1], p[0][0], p[0][1], lineWidth);
      }
    }
  };

  const { fnArray, argsArray } = list;
  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i];
    const args = argsArray[i] as unknown;
    switch (fn) {
      case OP.save: stack.push({ ...state }); break;
      case OP.restore: { const s = stack.pop(); if (s) state = s; break; }
      case OP.transform: state = { ...state, ctm: mul(state.ctm, Array.from(args as number[]) as M) }; break;
      case OP.setLineWidth: state = { ...state, lineWidth: (args as number[])[0] }; break;
      case OP.setFillRGBColor: state = { ...state, fill: parseColour(args) }; break;
      case OP.setStrokeRGBColor: state = { ...state, stroke: parseColour(args) }; break;
      case OP.formBegin: {
        xobjectStack.push({ ...state });
        xobjectDepth++;
        const matrix = (args as unknown[])[0];
        if (matrix) state = { ...state, ctm: mul(state.ctm, Array.from(matrix as ArrayLike<number>) as M) };
        break;
      }
      case OP.formEnd: { const s = xobjectStack.pop(); if (s) state = s; xobjectDepth = Math.max(0, xobjectDepth - 1); break; }
      case OP.constructPath: {
        const [op, dataList] = args as [number, ArrayLike<number>[]];
        const data = dataList?.[0];
        if (data) paint(op, data);
        break;
      }
      case OP.paintImageXObject: case OP.paintInlineImageXObject: case OP.paintImageMaskXObject: case OP.paintImageXObjectRepeat: {
        images++;
        const c = state.ctm;
        const xs = [c[4], c[0] + c[4], c[2] + c[4], c[0] + c[2] + c[4]], ys = [c[5], c[1] + c[5], c[3] + c[5], c[1] + c[3] + c[5]];
        imageRects.push({ x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) });
        break;
      }
      default: break;
    }
  }
  // A tiny image stretched into a thin strip is a drawn rule (some producers draw lines this way).
  for (const r of imageRects) {
    if (Math.min(r.w, r.h) < 2.5 && Math.max(r.w, r.h) >= 8) {
      if (r.w >= r.h) rules.push({ dir: 'h', at: r.y + r.h / 2, from: r.x, to: r.x + r.w, width: Math.max(r.h, 0.3) });
      else rules.push({ dir: 'v', at: r.x + r.w / 2, from: r.y, to: r.y + r.h, width: Math.max(r.w, 0.3) });
    }
  }
  return { width: viewport.width, height: viewport.height, rules: mergeRules(rules), rects, whites, images, imageRects };
}

/** Joins collinear overlapping or touching rules of similar thickness (a table border drawn in pieces). */
export function mergeRules(rules: Rule[], tol = 0.6): Rule[] {
  const out: Rule[] = [];
  const sorted = [...rules].sort((a, b) => (a.dir < b.dir ? -1 : a.dir > b.dir ? 1 : 0) || a.at - b.at || a.from - b.from);
  for (const r of sorted) {
    const prev = out.find(o => o.dir === r.dir && Math.abs(o.at - r.at) <= 0.25 && r.from <= o.to + tol && r.to >= o.from - tol);
    if (prev) {
      prev.from = Math.min(prev.from, r.from);
      prev.to = Math.max(prev.to, r.to);
      prev.width = Math.max(prev.width, r.width);
    } else out.push({ ...r });
  }
  return out;
}
