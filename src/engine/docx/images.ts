/**
 * Pictures for the flow document: finds figures on scanned pages (text-free
 * bands with ink in them) and crops pictures and unreadable equations out of
 * rendered pages as PNG.
 */
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { Box } from '../doc/model';
import { buildLines, median } from '../outline/lines';
import type { StructurePage } from '../outline/types';
import { renderPageToCanvas } from '../platform/render';
import type { Platform } from '../platform/types';
import type { FlowBlock, FlowDoc } from './flow';

const INK_DPI = 60;

/** Finds figure boxes on scan pages. Page number -> boxes in page points. */
export async function detectScanFigures(platform: Platform, doc: PDFDocumentProxy, pages: readonly StructurePage[]): Promise<Map<number, Box[]>> {
  const out = new Map<number, Box[]>();
  for (const sp of pages) {
    if (sp.kind === 'digital') continue;
    const page = await doc.getPage(sp.pageNumber);
    const canvas = await renderPageToCanvas(platform, page, INK_DPI);
    page.cleanup();
    const img = platform.canvasToImage(canvas, INK_DPI);
    const data = img.getData();
    const k = INK_DPI / 72;
    const W = img.width, H = img.height;
    const dark = (x: number, y: number) => {
      const i = (y * W + x) * 4;
      return (data[i] * 0.3 + data[i + 1] * 0.59 + data[i + 2] * 0.11) < 100;
    };
    const lines = buildLines(sp);
    const long = lines.filter(l => l.words.length >= 5);
    const body = median(long.map(l => l.height)) || 10;
    const x0 = Math.max(sp.width * 0.06, long.length ? median(long.map(l => l.box.x)) - 10 : sp.width * 0.08);
    const x1 = Math.min(sp.width * 0.94, long.length ? median(long.map(l => l.box.x + l.box.w)) + 10 : sp.width * 0.92);
    const top = sp.height * 0.05, bottom = sp.height * 0.95;
    const inkIn = (bx0: number, by0: number, bx1: number, by1: number) => {
      let n = 0, total = 0;
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      const px0 = Math.max(0, Math.floor(bx0 * k)), px1 = Math.min(W, Math.ceil(bx1 * k));
      const py0 = Math.max(0, Math.floor(by0 * k)), py1 = Math.min(H, Math.ceil(by1 * k));
      for (let y = py0; y < py1; y++) {
        for (let x = px0; x < px1; x++) {
          total++;
          if (dark(x, y)) { n++; if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
        }
      }
      return { frac: total ? n / total : 0, box: n ? { x: minX / k, y: minY / k, w: (maxX - minX) / k, h: (maxY - minY) / k } : undefined };
    };
    const found: Box[] = [];
    if (sp.words.length < 15) {
      const r = inkIn(x0 - 20, top, x1 + 20, bottom);
      if (r.frac >= 0.04 && r.box && r.box.w > 80 && r.box.h > 80) found.push(r.box);
    } else {
      const ys = [top, ...lines.flatMap(l => [l.box.y, l.box.y + l.box.h]).filter(y => y > top && y < bottom), bottom].sort((a, b) => a - b);
      for (let i = 0; i + 1 < ys.length; i += 2) {
        const gapTop = ys[i], gapBottom = ys[i + 1];
        if (gapBottom - gapTop < Math.max(body * 6, 70)) continue;
        const r = inkIn(x0, gapTop + 2, x1, gapBottom - 2);
        if (r.frac >= 0.03 && r.box && r.box.w > 50 && r.box.h > 40) found.push(r.box);
      }
    }
    if (found.length) out.set(sp.pageNumber, found);
  }
  return out;
}

export interface CropOptions { dpi?: number; margin?: number }

type Pending = Extract<FlowBlock, { kind: 'image' | 'equation' }>;

/** Fills `image` on every picture block and every equation block that could not be read as text. Mutates the flow. */
export async function resolveImages(flow: FlowDoc, platform: Platform, doc: PDFDocumentProxy, options: CropOptions = {}): Promise<void> {
  const dpi = options.dpi ?? 150;
  const margin = options.margin ?? 4;
  const need = flow.blocks.filter((b): b is Pending => (b.kind === 'image' && !b.image) || (b.kind === 'equation' && !b.runs && !b.image));
  const byPage = new Map<number, Pending[]>();
  for (const b of need) {
    const list = byPage.get(b.page) ?? [];
    list.push(b);
    byPage.set(b.page, list);
  }
  let figNo = 0;
  const names = new Map<Pending, string>();
  for (const b of need) names.set(b, b.kind === 'image' ? `figure-${++figNo}.png` : `equation-${b.number}.png`);
  for (const pageNumber of [...byPage.keys()].sort((a, b) => a - b)) {
    const page = await doc.getPage(pageNumber);
    const canvas = await renderPageToCanvas(platform, page, dpi);
    page.cleanup();
    const k = dpi / 72;
    for (const b of byPage.get(pageNumber)!) {
      const bx = b.box;
      const x = Math.max(0, Math.floor((bx.x - margin) * k));
      const y = Math.max(0, Math.floor((bx.y - margin) * k));
      const w = Math.min(canvas.width - x, Math.ceil((bx.w + margin * 2) * k));
      const h = Math.min(canvas.height - y, Math.ceil((bx.h + margin * 2) * k));
      if (w < 4 || h < 4) continue;
      const crop = platform.cropCanvas(canvas, { x, y, w, h });
      b.image = { png: await platform.canvasToPng(crop), widthPx: w, heightPx: h, widthPt: w / k, heightPt: h / k, name: names.get(b)! };
    }
  }
}
