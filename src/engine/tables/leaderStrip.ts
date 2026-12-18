/**
 * Removes dotted leaders from a rendered page before OCR. Rows of dots between
 * a name and its number make Tesseract invent letters and swallow the numbers;
 * erasing chains of small round marks (four or more in a line, evenly spaced)
 * keeps ordinary full stops, commas and the dots of "i" and "j".
 *
 * Works on any canvas with a 2D context (fillRect) and a PageImage reader.
 */
import type { PageImage } from '../doc/model';
import type { Platform, PlatformCanvas } from '../platform/types';

interface Blob {
  x0: number; y0: number; x1: number; y1: number; area: number;
}

/** Finds connected dark blobs (8-neighbour) in a luminance bitmap. */
function findBlobs(dark: Uint8Array, w: number, h: number, maxSize: number): Blob[] {
  const labels = new Int32Array(w * h);
  const parent: number[] = [0];
  const find = (a: number): number => {
    while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; }
    return a;
  };
  let next = 1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!dark[i]) continue;
      const neighbours = [
        x > 0 ? labels[i - 1] : 0,
        y > 0 && x > 0 ? labels[i - w - 1] : 0,
        y > 0 ? labels[i - w] : 0,
        y > 0 && x + 1 < w ? labels[i - w + 1] : 0,
      ].filter(v => v > 0);
      if (!neighbours.length) { parent.push(next); labels[i] = next++; continue; }
      const m = Math.min(...neighbours.map(find));
      labels[i] = m;
      for (const n of neighbours) parent[find(n)] = m;
    }
  }
  const map = new Map<number, Blob>();
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const l = labels[y * w + x];
      if (!l) continue;
      const r = find(l);
      const b = map.get(r);
      if (b) {
        if (x < b.x0) b.x0 = x; if (x > b.x1) b.x1 = x;
        if (y < b.y0) b.y0 = y; if (y > b.y1) b.y1 = y;
        b.area++;
      } else map.set(r, { x0: x, y0: y, x1: x, y1: y, area: 1 });
    }
  }
  return [...map.values()].filter(b => b.x1 - b.x0 + 1 <= maxSize && b.y1 - b.y0 + 1 <= maxSize);
}

export interface LeaderStripResult {
  /** Number of dots erased. */
  removedDots: number;
  /** Number of leader chains found. */
  chains: number;
}

/** Erases dotted leaders from `canvas` in place. `image` must be the same pixels (use platform.canvasToImage). */
export function stripLeaderDots(canvas: PlatformCanvas, image: PageImage, dpi: number): LeaderStripResult {
  const { width: w, height: h } = image;
  const data = image.getData();
  const dark = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < dark.length; i++, p += 4) {
    const lum = data[p] * 0.299 + data[p + 1] * 0.587 + data[p + 2] * 0.114;
    dark[i] = lum < 150 ? 1 : 0;
  }
  const dotMax = Math.max(4, Math.round(dpi * 0.04));
  const blobs = findBlobs(dark, w, h, dotMax).filter(b => {
    const bw = b.x1 - b.x0 + 1, bh = b.y1 - b.y0 + 1;
    const ratio = bw / bh;
    return bw >= 2 && bh >= 2 && ratio > 0.5 && ratio < 2 && b.area / (bw * bh) > 0.4;
  });
  // Group by baseline (y centre) and look for evenly spaced chains.
  blobs.sort((a, b) => (a.y0 + a.y1) / 2 - (b.y0 + b.y1) / 2);
  const rows: Blob[][] = [];
  for (const b of blobs) {
    const cy = (b.y0 + b.y1) / 2;
    const row = rows.find(r => Math.abs((r[0].y0 + r[0].y1) / 2 - cy) <= Math.max(2, dpi * 0.006));
    if (row) row.push(b); else rows.push([b]);
  }
  const doomed: Blob[] = [];
  let chains = 0;
  for (const row of rows) {
    row.sort((a, b) => a.x0 - b.x0);
    let chain: Blob[] = [];
    const flush = () => {
      if (chain.length >= 4) { doomed.push(...chain); chains++; }
      chain = [];
    };
    for (const b of row) {
      const prev = chain[chain.length - 1];
      if (!prev) { chain.push(b); continue; }
      const gap = b.x0 - prev.x1;
      const sizeOk = Math.abs((b.x1 - b.x0) - (prev.x1 - prev.x0)) <= Math.max(3, dpi * 0.01);
      if (gap >= 2 && gap <= dpi * 0.09 && sizeOk) chain.push(b); else { flush(); chain.push(b); }
    }
    flush();
  }
  const ctx = canvas.getContext('2d') as { fillStyle: string; fillRect(x: number, y: number, w: number, h: number): void };
  ctx.fillStyle = '#FFFFFF';
  for (const b of doomed) ctx.fillRect(b.x0 - 1, b.y0 - 1, b.x1 - b.x0 + 3, b.y1 - b.y0 + 3);
  return { removedDots: doomed.length, chains };
}

/**
 * Erases short typed underlines (the rule under a column of figures before a total). Tesseract reads a number
 * with a line through its feet as nothing at all. A band qualifies when it is a thin straight stroke between
 * 0.08 and 0.5 inch long, has ink touching its upper edge (the figure) and clear paper below it.
 */
export function stripUnderlines(canvas: PlatformCanvas, image: PageImage, dpi: number): { removed: number } {
  const { width: w, height: h } = image;
  const data = image.getData();
  const dark = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < dark.length; i++, p += 4) {
    const lum = data[p] * 0.299 + data[p + 1] * 0.587 + data[p + 2] * 0.114;
    dark[i] = lum < 140 ? 1 : 0;
  }
  const minRun = Math.round(dpi * 0.12);
  const maxRun = Math.round(dpi * 0.5);
  const maxThick = Math.max(3, Math.round(dpi * 0.016));
  const share = (y0: number, y1: number, x0: number, x1: number): number => {
    let on = 0, n = 0;
    for (let y = Math.max(0, y0); y <= Math.min(h - 1, y1); y++) for (let x = x0; x <= x1; x++) { n++; on += dark[y * w + x]; }
    return n ? on / n : 0;
  };
  // A page with a drawn table grid has short rule pieces everywhere; leave those alone.
  const longRun = Math.round(dpi * 0.9);
  let ruleRows = 0, prevRule = -10;
  for (let y = 0; y < h; y++) {
    let run = 0, best = 0;
    for (let x = 0; x < w; x++) { if (dark[y * w + x]) { run++; if (run > best) best = run; } else if (!(x < w - 2 && (dark[y * w + x + 1] || dark[y * w + x + 2]))) run = 0; }
    if (best >= longRun) { if (y - prevRule > 6) ruleRows++; prevRule = y; }
  }
  if (ruleRows >= 3) return { removed: 0 };
  type Run = { y: number; x0: number; x1: number };
  const runs: Run[] = [];
  for (let y = 0; y < h; y++) {
    let start = -1;
    for (let x = 0; x <= w; x++) {
      const on = x < w && dark[y * w + x] === 1;
      if (on && start < 0) start = x;
      if (!on && start >= 0) {
        if (x - start >= minRun && x - start <= maxRun) runs.push({ y, x0: start, x1: x - 1 });
        start = -1;
      }
    }
  }
  // stack runs of adjacent rows with the same span into bands
  const used = new Set<number>();
  const bands: Array<{ y0: number; y1: number; x0: number; x1: number }> = [];
  runs.forEach((r, i) => {
    if (used.has(i)) return;
    let y1 = r.y, x0 = r.x0, x1 = r.x1;
    used.add(i);
    for (let j = i + 1; j < runs.length; j++) {
      const q = runs[j];
      if (q.y > y1 + 1) break;
      if (q.y === y1 + 1 && !used.has(j) && Math.abs(q.x0 - x0) <= 8 && Math.abs(q.x1 - x1) <= 8) { y1 = q.y; used.add(j); x0 = Math.min(x0, q.x0); x1 = Math.max(x1, q.x1); }
    }
    bands.push({ y0: r.y, y1, x0, x1 });
  });
  const ctx = canvas.getContext('2d') as { fillStyle: string; fillRect(x: number, y: number, w: number, h: number): void };
  ctx.fillStyle = '#FFFFFF';
  let removed = 0;
  for (const b of bands) {
    if (b.y1 - b.y0 + 1 > maxThick) continue;
    const clearBelow = share(b.y1 + 4, b.y1 + 5, b.x0, b.x1) < 0.05;
    const inkAbove = share(b.y0 - 5, b.y0 - 1, b.x0, b.x1) >= 0.08;
    if (!clearBelow || !inkAbove) continue;
    ctx.fillRect(b.x0 - 1, b.y0 - 1, b.x1 - b.x0 + 3, b.y1 - b.y0 + 4);
    removed++;
  }
  return { removed };
}

/** Convenience: strip a canvas using the platform's reader. */
export function stripLeadersFromCanvas(platform: Platform, canvas: PlatformCanvas, dpi: number): LeaderStripResult {
  return stripLeaderDots(canvas, platform.canvasToImage(canvas, dpi), dpi);
}

// ---------------- ruling lines ----------------

export interface Rule {
  /** Horizontal rule: y centre and x span; vertical rule: x centre and y span. Page points, origin top-left. */
  at: number;
  from: number;
  to: number;
}

export interface RuleStripResult {
  horizontal: Rule[];
  vertical: Rule[];
}

/**
 * Finds long straight dark lines (table rules, borders) and erases them from
 * the canvas so OCR does not read them as bars and bracket characters. Returns
 * the lines in page points so a table finder can use them as column and row
 * separators. Lines shorter than `minLength` inches are left alone.
 */
export function stripRulingLines(canvas: PlatformCanvas, image: PageImage, dpi: number, minLength = 0.9): RuleStripResult {
  const { width: w, height: h } = image;
  const data = image.getData();
  const dark = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < dark.length; i++, p += 4) {
    const lum = data[p] * 0.299 + data[p + 1] * 0.587 + data[p + 2] * 0.114;
    dark[i] = lum < 140 ? 1 : 0;
  }
  const minRun = Math.round(dpi * minLength);
  const maxThick = Math.max(3, Math.round(dpi * 0.03));
  const k = 72 / dpi;
  const hRuns: Array<{ y: number; x0: number; x1: number }> = [];
  for (let y = 0; y < h; y++) {
    let start = -1;
    for (let x = 0; x <= w; x++) {
      const on = x < w && dark[y * w + x] === 1;
      if (on && start < 0) start = x;
      if (!on && start >= 0) {
        if (x - start >= minRun) hRuns.push({ y, x0: start, x1: x - 1 });
        start = -1;
      }
    }
  }
  const vRuns: Array<{ x: number; y0: number; y1: number }> = [];
  for (let x = 0; x < w; x++) {
    let start = -1;
    for (let y = 0; y <= h; y++) {
      const on = y < h && dark[y * w + x] === 1;
      if (on && start < 0) start = y;
      if (!on && start >= 0) {
        if (y - start >= minRun) vRuns.push({ x, y0: start, y1: y - 1 });
        start = -1;
      }
    }
  }
  // Merge neighbouring pixel rows/columns into one line, drop blocks thicker than a line (photos, solid fills).
  const mergeH = (runs: typeof hRuns): Rule[] => {
    const lines: Array<{ y0: number; y1: number; x0: number; x1: number }> = [];
    for (const r of runs) {
      const l = lines.find(q => r.y - q.y1 <= 1 && Math.abs(r.x0 - q.x0) < dpi * 0.1 && Math.abs(r.x1 - q.x1) < dpi * 0.1);
      if (l) { l.y1 = r.y; l.x0 = Math.min(l.x0, r.x0); l.x1 = Math.max(l.x1, r.x1); } else lines.push({ y0: r.y, y1: r.y, x0: r.x0, x1: r.x1 });
    }
    return lines.filter(l => l.y1 - l.y0 + 1 <= maxThick).map(l => ({ at: round1(((l.y0 + l.y1) / 2) * k), from: round1(l.x0 * k), to: round1(l.x1 * k) }));
  };
  const mergeV = (runs: typeof vRuns): Rule[] => {
    const lines: Array<{ x0: number; x1: number; y0: number; y1: number }> = [];
    for (const r of runs) {
      const l = lines.find(q => r.x - q.x1 <= 1 && Math.abs(r.y0 - q.y0) < dpi * 0.1 && Math.abs(r.y1 - q.y1) < dpi * 0.1);
      if (l) { l.x1 = r.x; l.y0 = Math.min(l.y0, r.y0); l.y1 = Math.max(l.y1, r.y1); } else lines.push({ x0: r.x, x1: r.x, y0: r.y0, y1: r.y1 });
    }
    return lines.filter(l => l.x1 - l.x0 + 1 <= maxThick).map(l => ({ at: round1(((l.x0 + l.x1) / 2) * k), from: round1(l.y0 * k), to: round1(l.y1 * k) }));
  };
  const horizontal = mergeH(hRuns);
  const vertical = mergeV(vRuns);
  const ctx = canvas.getContext('2d') as { fillStyle: string; fillRect(x: number, y: number, w: number, h: number): void };
  ctx.fillStyle = '#FFFFFF';
  const px = (v: number) => v / k;
  for (const r of horizontal) ctx.fillRect(px(r.from) - 1, px(r.at) - maxThick, px(r.to) - px(r.from) + 3, maxThick * 2);
  for (const r of vertical) ctx.fillRect(px(r.at) - maxThick, px(r.from) - 1, maxThick * 2, px(r.to) - px(r.from) + 3);
  return { horizontal, vertical };
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}
