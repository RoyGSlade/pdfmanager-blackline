/**
 * Whole-document table extraction: words from the right source per page,
 * tables per page, tables that are embedded as pictures inside born-digital
 * pages (read by OCR of the picture only), and tables continued across pages.
 */
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { Box, Word } from '../doc/model';
import { linesOf } from './geometry';
import { findTables, mergeContinued, type Table } from './finder';
import { findRuledTables } from './ruled';
import { findPairTables } from './pairs';
import { findNumberRowTables } from './stubRows';
import { findRecordTables } from '../records';
import { getPageWords, imageBoxes, type PageWordsOptions } from './pageWords';

export interface ExtractTablesOptions extends PageWordsOptions {
  /** 1-based pages to read. Default all. */
  pages?: number[];
  /** Read tables that are pictures inside born-digital pages (needs ocrService). Default true. */
  imageTables?: boolean;
  /** Join tables continued over pages. Default true. */
  joinContinued?: boolean;
  /** For scans with no table found, read the page again line by line (psm 6) for label -> value lists. Default true. */
  listPass?: boolean;
  /** Parse list-style blocks (entries split at full stops, fields at commas) into record tables. Default off. */
  records?: boolean;
  onPage?: (info: PageTableInfo) => void;
}

export interface PageTableInfo {
  page: number;
  source: 'textLayer' | 'ocr';
  isScan: boolean;
  wordCount: number;
  tableCount: number;
}

export interface TableExtraction {
  tables: Table[];
  pages: PageTableInfo[];
}

function overlap(a: Box, b: Box): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? (w * h) / Math.min(a.w * a.h, b.w * b.h) : 0;
}

const CAPTION = /^\s*(table|tab\.)\s+[\dIVXLC]+[A-Za-z]?[.:\s-]/i;

export async function extractTables(doc: PDFDocumentProxy, options: ExtractTablesOptions = {}): Promise<TableExtraction> {
  const pageNumbers = (options.pages ?? Array.from({ length: doc.numPages }, (_, i) => i + 1)).filter(n => n >= 1 && n <= doc.numPages);
  const tables: Table[] = [];
  const infos: PageTableInfo[] = [];
  const heights: Record<number, number> = {};
  for (const pageNumber of [...new Set(pageNumbers)].sort((a, b) => a - b)) {
    const pw = await getPageWords(doc, pageNumber, options.records && !options.newspaperColumns ? { ...options, newspaperColumns: true } : options);
    heights[pageNumber] = pw.height;
    let found = findTables(pw.words, { page: pageNumber, pageWidth: pw.width, pageHeight: pw.height, ...(pw.newspaper && options.newspaperColumns ? { gutters: pw.newspaper.gutters } : {}) });
    if (pw.rules) {
      // A grid of ruling lines beats word gaps: ruled tables replace gap-based ones that sit on the same spot.
      const ruled = findRuledTables(pw.words, pw.rules, { page: pageNumber, pageWidth: pw.width, pageHeight: pw.height });
      found = [...found.filter(t => !ruled.some(r => overlap(r.box, t.box) > 0.4)), ...ruled];
    }
    // Label -> value lists (leader contents lists, typed blocks, side-by-side month panels) the gap-based finder does not see.
    const dims = { page: pageNumber, pageWidth: pw.width, pageHeight: pw.height };
    const listTables = new Set<Table>();
    for (const t of findPairTables(pw.words, dims)) if (!found.some(f => overlap(f.box, t.box) > 0.3)) { found.push(t); listTables.add(t); }
    if ((!found.length || pw.words.length < 1500) && pw.source === 'ocr' && options.ocrService && options.listPass !== false) {
      // Lists read badly in Tesseract's page-layout mode (numbers at the end of leader lines are dropped): read the page line by line once more.
      const pw6 = await getPageWords(doc, pageNumber, { ...options, psm: 6, stripLeaders: true, stripRules: false });
      const dims6 = { page: pageNumber, pageWidth: pw6.width, pageHeight: pw6.height };
      const stubs = findNumberRowTables(pw6.words, dims6);
      for (const t of [...stubs, ...findPairTables(pw6.words, dims6)]) {
        const clash = found.filter(f => overlap(f.box, t.box) > 0.3);
        // the line-by-line read replaces a list read from the page-layout pass when it got more of it
        if (clash.every(f => listTables.has(f) && f.rows.length < t.rows.length)) {
          for (const f of clash) found.splice(found.indexOf(f), 1);
          found.push(t);
        }
      }
    }
    if (options.records) {
      const g = pw.newspaper?.gutters;
      const edges: number[] = g?.length ? [0, ...g, pw.width] : [];
      const columns = edges.slice(1).map((e, i) => [edges[i], e] as [number, number]);
      // record blocks replace gap-based tables that sit on the same spot (those are fragments of the same print)
      for (const t of findRecordTables(pw.words, { ...dims, ...(columns.length ? { columns } : {}) })) {
        for (let i = found.length - 1; i >= 0; i--) if (overlap(found[i].box, t.box) > 0.5) found.splice(i, 1);
        found.push(t);
      }
    }
    found.sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
    if (options.imageTables !== false && options.ocrService && pw.source === 'textLayer') {
      found.push(...(await imageTablesOnPage(doc, pageNumber, pw.words, pw.width, pw.height, options)));
      found.sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
    }
    tables.push(...found);
    const info = { page: pageNumber, source: pw.source, isScan: pw.isScan, wordCount: pw.words.length, tableCount: found.length };
    infos.push(info);
    options.onPage?.(info);
  }
  const joined = options.joinContinued === false ? tables : mergeContinued(tables, heights);
  return { tables: joined, pages: infos };
}

/** Pictures with a "Table N" caption right above or below them, no text of their own: read them with OCR. */
async function imageTablesOnPage(doc: PDFDocumentProxy, pageNumber: number, words: Word[], width: number, height: number, options: ExtractTablesOptions): Promise<Table[]> {
  const page = await doc.getPage(pageNumber);
  try {
    const boxes = (await imageBoxes(page)).filter(b => b.w >= 120 && b.h >= 50 && b.w * b.h < width * height * 0.9);
    if (!boxes.length) return [];
    const lines = linesOf(words);
    const out: Table[] = [];
    for (const box of boxes) {
      const inside = words.filter(w => w.box.x >= box.x - 2 && w.box.x + w.box.w <= box.x + box.w + 2 && w.box.y >= box.y - 2 && w.box.y + w.box.h <= box.y + box.h + 2);
      if (inside.length > 8) continue;
      const above = lines.filter(l => l.box.y + l.box.h <= box.y + 4 && box.y - (l.box.y + l.box.h) < 40).slice(-2);
      const below = lines.filter(l => l.box.y >= box.y + box.h - 4 && l.box.y - (box.y + box.h) < 40).slice(0, 2);
      const cap = [...above, ...below].find(l => CAPTION.test(l.text));
      if (!cap) continue;
      const pad = 6;
      const crop: Box = { x: Math.max(0, box.x - pad), y: Math.max(0, box.y - pad), w: Math.min(width, box.w + 2 * pad), h: Math.min(height, box.h + 2 * pad) };
      const r = await options.ocrService!.ocrPage(page, { dpi: Math.max(options.dpi ?? 300, 450), psm: 6, crop });
      const t = findTables(r.words, { page: pageNumber, pageWidth: width, pageHeight: height });
      if (!t.length) continue;
      // Take the largest table in the picture; the caption is the page-level one.
      const best = t.sort((a, b) => b.rows.length * b.columnCount - a.rows.length * a.columnCount)[0];
      best.title = cap.text.trim();
      out.push(best);
    }
    return out;
  } finally {
    page.cleanup();
  }
}
