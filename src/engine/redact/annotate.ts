/**
 * Highlights and callout notes on matches (keywords, expressions, PII shapes).
 * Annotations get their own appearance streams so every viewer draws them.
 */
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRef, StandardFonts } from 'pdf-lib';
import { createOcrService, type OcrService } from '../ocr/service';
import type { Platform } from '../platform/types';
import { displayBoxToUser, viewBox, type UserRect } from './geometry';
import { lineBoxes, matchGlyphs, ocrMatches, pad } from './matching';
import { compileTargets, type TargetSpec } from './patterns';
import { readPage } from './textmap';

export type AnnotateMode = 'highlight' | 'callout' | 'both';

export interface AnnotateOptions {
  platform: Platform;
  mode?: AnnotateMode;
  /** Highlight colour: yellow (default), green, pink, blue or orange. */
  color?: string;
  /** Callout text. {match} is replaced by the matched text. Default "{target}". */
  note?: string;
  /** OCR scanned pages that have no text layer (default 'auto'). */
  ocr?: 'auto' | 'off';
  maxWorkers?: number;
}

export interface AnnotateReport {
  /** Matches found and marked, per target. */
  hits: Record<string, number>;
  total: number;
  highlights: number;
  callouts: number;
  pages: { page: number; hits: number }[];
}

const COLORS: Record<string, [number, number, number]> = {
  yellow: [1, 0.92, 0.1], green: [0.45, 0.9, 0.4], pink: [1, 0.55, 0.75], blue: [0.55, 0.8, 1], orange: [1, 0.7, 0.25],
};
const N = (n: string) => PDFName.of(n);
const r2 = (n: number) => String(Math.round(n * 100) / 100);

interface Mark { rects: UserRect[]; target: string; text: string }

export async function annotatePdf(bytes: Uint8Array, spec: TargetSpec, options: AnnotateOptions): Promise<{ bytes: Uint8Array; report: AnnotateReport }> {
  const targets = compileTargets(spec);
  if (!targets.length) throw new Error('Nothing to mark: give PII kinds, keywords or expressions.');
  const mode = options.mode ?? 'highlight';
  const color = COLORS[options.color ?? 'yellow'];
  if (!color) throw new Error(`Unknown colour "${options.color}". Use ${Object.keys(COLORS).join(', ')}.`);
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const ctx = doc.context;
  const hits: Record<string, number> = Object.fromEntries(targets.map(t => [t.id, 0]));
  const perPage: AnnotateReport['pages'] = [];
  let highlights = 0, callouts = 0;
  const service: OcrService | undefined = options.ocr === 'off' ? undefined : createOcrService(options.platform, { maxWorkers: options.maxWorkers ?? 2 });
  let pdfjs: Awaited<ReturnType<Platform['loadPdf']>> | undefined;
  try {
    for (let i = 0; i < doc.getPageCount(); i++) {
      const page = doc.getPages()[i];
      const pt = await readPage(doc, i);
      const marks: Mark[] = [];
      for (const m of matchGlyphs(pt.glyphs, targets)) marks.push({ rects: lineBoxes(m.glyphs).map(r => pad(r, -0.5)), target: m.target.id, text: m.text });
      const textual = pt.glyphs.filter(g => g.text.trim()).length;
      if (service && textual < 3 && pt.images.length > 0) {
        pdfjs ??= await options.platform.loadPdf(bytes);
        const jsPage = await pdfjs.getPage(i + 1);
        const { words } = await service.ocrPage(jsPage, { dpi: 200, psm: 11 });
        for (const m of ocrMatches(words, targets)) marks.push({ rects: m.words.map(w => displayBoxToUser(page, w.box)), target: m.target.id, text: m.text.trim() });
        jsPage.cleanup();
      }
      if (!marks.length) continue;
      const annots: PDFRef[] = [];
      const v = viewBox(page);
      // Callouts go in a margin column beyond the page's own text, stacked so they never overlap.
      const textRight = pt.glyphs.length ? Math.max(...pt.glyphs.map(g => g.box[2])) : v.x + v.w * 0.7;
      const textLeft = pt.glyphs.length ? Math.min(...pt.glyphs.map(g => g.box[0])) : v.x + v.w * 0.3;
      const taken: [number, number][] = [];
      marks.forEach((mark, k) => {
        hits[mark.target]++;
        const union: UserRect = mark.rects.reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])] as UserRect);
        const label = (options.note ?? '{target}').replace('{target}', mark.target.replace(/^[a-z]+:/, '')).replace('{match}', mark.text);
        if (mode === 'highlight' || mode === 'both') {
          const quads = mark.rects.flatMap(r => [r[0], r[3], r[2], r[3], r[0], r[1], r[2], r[1]]);
          const ap = ctx.flateStream(`/GS gs ${color.join(' ')} rg ${mark.rects.map(r => `${r2(r[0])} ${r2(r[1])} ${r2(r[2] - r[0])} ${r2(r[3] - r[1])} re`).join(' ')} f`, {
            Type: 'XObject', Subtype: 'Form', BBox: union, Resources: { ExtGState: { GS: { Type: 'ExtGState', BM: 'Multiply' } } },
          } as never);
          annots.push(ctx.register(ctx.obj({
            Type: 'Annot', Subtype: 'Highlight', Rect: union, QuadPoints: quads, C: color, F: 4, CA: 1, T: PDFHexString.fromText('PDFManager'),
            Contents: PDFHexString.fromText(label), NM: PDFHexString.fromText(`hl-${i + 1}-${k + 1}`), AP: { N: ctx.register(ap) },
          })));
          highlights++;
        }
        if (mode === 'callout' || mode === 'both') {
          // A note box in the nearer margin, joined to the match by a leader line.
          const size = 8;
          const width = Math.min(150, Math.max(60, font.widthOfTextAtSize(label, size) + 8));
          const boxH = 14;
          const rightRoom = v.x + v.w - textRight - 8;
          const leftRoom = textLeft - v.x - 8;
          const left = rightRoom >= width ? textRight + 8 : leftRoom >= width ? textLeft - 8 - width : Math.max(v.x + 4, v.x + v.w - width - 4);
          // The leader runs just under the line of text, so it never strikes through a word.
          const midY = union[1] - 1.5;
          let y0 = Math.min(Math.max(midY - boxH / 2, v.y + 4), v.y + v.h - boxH - 4);
          for (let guard = 0; guard < 40 && taken.some(([a, b]) => y0 < b + 2 && y0 + boxH > a - 2); guard++) y0 = y0 - boxH - 2 < v.y + 4 ? y0 + boxH + 2 : y0 - boxH - 2;
          taken.push([y0, y0 + boxH]);
          const rect: UserRect = [left, y0, left + width, y0 + boxH];
          const lineFrom: [number, number] = left > union[0] ? [left, y0 + boxH / 2] : [left + width, y0 + boxH / 2];
          const lineTo: [number, number] = left > union[0] ? [union[0], union[1] - 1.5] : [union[2], union[1] - 1.5];
          const fontRef = font.ref;
          const ap = ctx.flateStream(
            `q 1 1 0.8 rg 0.2 0.2 0.2 RG 0.6 w ${r2(rect[0])} ${r2(rect[1])} ${r2(width)} ${r2(boxH)} re B Q q 0.2 0.2 0.2 RG 0.6 w ${r2(lineFrom[0])} ${r2(lineFrom[1])} m ${r2(lineTo[0])} ${r2(lineTo[1])} l S Q BT /Helv ${size} Tf 0 g ${r2(rect[0] + 3)} ${r2(rect[1] + 4.5)} Td (${label.replace(/[()\\]/g, '\\$&').replace(/[^\x20-\x7e]/g, '?').slice(0, 40)}) Tj ET`,
            { Type: 'XObject', Subtype: 'Form', BBox: [Math.min(rect[0], lineTo[0]) - 1, Math.min(rect[1], lineTo[1]) - 1, Math.max(rect[2], lineTo[0]) + 1, Math.max(rect[3], lineTo[1]) + 1], Resources: { Font: { Helv: fontRef } } } as never,
          );
          const bb = [Math.min(rect[0], lineTo[0]) - 1, Math.min(rect[1], lineTo[1]) - 1, Math.max(rect[2], lineTo[0]) + 1, Math.max(rect[3], lineTo[1]) + 1];
          annots.push(ctx.register(ctx.obj({
            Type: 'Annot', Subtype: 'FreeText', IT: 'FreeTextCallout', Rect: bb, DA: '/Helv 8 Tf 0 g', Contents: PDFHexString.fromText(label), F: 4,
            CL: [...lineFrom, ...lineTo], LE: 'OpenArrow', C: [1, 1, 0.8], T: PDFHexString.fromText('PDFManager'), NM: PDFHexString.fromText(`co-${i + 1}-${k + 1}`),
            AP: { N: ctx.register(ap) },
          })));
          callouts++;
        }
      });
      const existing = page.node.Annots();
      if (existing instanceof PDFArray) annots.forEach(a => existing.push(a));
      else page.node.set(N('Annots'), ctx.obj(annots));
      perPage.push({ page: i + 1, hits: marks.length });
    }
  } finally {
    await pdfjs?.loadingTask.destroy();
    await service?.close();
  }
  const total = Object.values(hits).reduce((s, n) => s + n, 0);
  return { bytes: await doc.save({ useObjectStreams: false }), report: { hits, total, highlights, callouts, pages: perPage } };
}

export type { PDFDict };
