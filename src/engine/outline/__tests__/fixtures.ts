/**
 * Generated fixtures for the structure tests: a born-digital "book" PDF made
 * with pdf-lib, and hand-built StructurePages (words with boxes) for layout tests.
 */
import { PDFDocument, StandardFonts } from 'pdf-lib';
import type { Word } from '../../doc/model';
import type { StructurePage, StyleRun } from '../types';

const BODY = [
  'The committee met again on the first morning of the term to settle the',
  'long standing question of how the stores should be kept and counted by',
  'the clerks who had charge of them through the winter and the spring.',
  'Nothing was decided that day but every member agreed that the matter',
  'could not be left alone for another season without further loss to all.',
];

export interface BookSpec { pages: number }

/** Letter-size born-digital book: title page, contents, 2 chapters with sections, page numbers in the footer. */
export async function makeBookPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const reg = await doc.embedFont(StandardFonts.TimesRoman);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const ital = await doc.embedFont(StandardFonts.TimesRomanItalic);
  const W = 612, H = 792;
  const centered = (page: ReturnType<typeof doc.addPage>, text: string, y: number, size: number, font = bold) => {
    const w = font.widthOfTextAtSize(text, size);
    page.drawText(text, { x: (W - w) / 2, y: H - y, size, font });
  };
  const body = (page: ReturnType<typeof doc.addPage>, y0: number, extra?: string) => {
    let y = y0;
    for (const line of BODY) { page.drawText(line, { x: 72, y: H - y, size: 11, font: reg }); y += 15; }
    if (extra) { page.drawText(extra, { x: 72, y: H - y, size: 11, font: ital }); }
  };
  const footer = (page: ReturnType<typeof doc.addPage>, n: number) => centered(page, String(n), H - 40, 10, reg);
  // 1 title
  let p = doc.addPage([W, H]);
  centered(p, 'THE TEST BOOK', 300, 30);
  centered(p, 'A Generated Volume', 350, 16, reg);
  // 2 contents
  p = doc.addPage([W, H]);
  centered(p, 'CONTENTS', 100, 16);
  p.drawText('Chapter I ........ 3', { x: 100, y: H - 150, size: 11, font: reg });
  p.drawText('Chapter II ....... 5', { x: 100, y: H - 170, size: 11, font: reg });
  // 3 chapter I
  p = doc.addPage([W, H]);
  centered(p, 'CHAPTER I', 110, 22);
  centered(p, 'THE BEGINNING', 140, 16);
  body(p, 200, 'An italic closing line for the first page of the chapter');
  footer(p, 1);
  // 4 section heading + body
  p = doc.addPage([W, H]);
  p.drawText('The First Section', { x: 72, y: H - 100, size: 14, font: bold });
  body(p, 130);
  body(p, 250);
  footer(p, 2);
  // 5 chapter II
  p = doc.addPage([W, H]);
  centered(p, 'CHAPTER II', 110, 22);
  centered(p, 'THE MIDDLE', 140, 16);
  body(p, 200);
  footer(p, 3);
  // 6 body only
  p = doc.addPage([W, H]);
  body(p, 100);
  body(p, 220);
  footer(p, 4);
  return doc.save();
}

/** A text-layer word at an explicit place (points, top-left origin). */
export function word(text: string, x: number, y: number, h = 11, opts: { w?: number; baselineShift?: number; conf?: number } = {}): Word {
  const w = opts.w ?? text.length * h * 0.5;
  return { text, box: { x, y, w, h }, confidence: opts.conf ?? 100, baseline: y + h * 0.8 + (opts.baselineShift ?? 0), source: 'textLayer' };
}

/** Words for one line starting at x; each token separated by a normal space. */
export function lineWords(text: string, x: number, y: number, h = 11): Word[] {
  const out: Word[] = [];
  let cx = x;
  for (const tok of text.split(' ')) {
    const w = tok.length * h * 0.5;
    out.push(word(tok, cx, y, h, { w }));
    cx += w + h * 0.3;
  }
  return out;
}

export function makePage(pageNumber: number, words: Word[], opts: { width?: number; height?: number; styleRuns?: StyleRun[] } = {}): StructurePage {
  return {
    pageNumber, width: opts.width ?? 612, height: opts.height ?? 792, rotation: 0, hasTextLayer: true, words, blocks: [],
    kind: 'digital', styleRuns: opts.styleRuns ?? [],
  };
}

export const BODY_LINES = BODY;
