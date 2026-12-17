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

/** Convenience: strip a canvas using the platform's reader. */
export function stripLeadersFromCanvas(platform: Platform, canvas: PlatformCanvas, dpi: number): LeaderStripResult {
  return stripLeaderDots(canvas, platform.canvasToImage(canvas, dpi), dpi);
}
