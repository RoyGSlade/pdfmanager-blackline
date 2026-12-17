import { detectFurniture } from '../outline/furniture';
import { buildLines } from '../outline/lines';
import type { StructurePage, TocEntry } from '../outline/types';
import { flattenToc } from '../outline/toc';

export type EntryKind = 'heading' | 'term' | 'line';

export interface IndexRef {
  /** The page number as printed in the entry ("34", "34-36"). */
  label: string;
  /** Physical PDF page it maps to, or null when that page is not in this document. */
  page: number | null;
}

export interface IndexEntry {
  text: string;
  /** Physical page the entry was read from (1-based). */
  page: number;
  kind: EntryKind;
  /** Heading level for headings. */
  level?: number;
  /** Page references at the end of an index line ("Smith, John, 34, 56"). */
  refs?: IndexRef[];
}

export interface IndexPage {
  page: number;
  printed?: string;
  text: string;
}

export interface IndexModel {
  title: string;
  pageCount: number;
  entries: IndexEntry[];
  pages: IndexPage[];
  /** Name of the PDF next to the viewer for "open in PDF" links; none when absent. */
  pdfName?: string;
}

const REFS = /^(.*?\p{L}.*?)[\s.,:;_\-–—]+((?:\d{1,4}(?:[-–]\d{1,4})?\s*[,;]?\s+)*\d{1,4}(?:[-–]\d{1,4})?)\s*$/u;

/** Index entries and page text from the document: headings, index-style lines with page references, and every other text line. */
export function buildIndexModel(pages: readonly StructurePage[], toc: readonly TocEntry[], printed: readonly (string | undefined)[], options: { title: string; pageCount: number; pdfName?: string }): IndexModel {
  const lineSets = pages.map(p => buildLines(p));
  const furniture = detectFurniture(pages, lineSets);
  const physByPrinted = new Map<string, number>();
  printed.forEach((p, i) => { if (p && !physByPrinted.has(p)) physByPrinted.set(p, pages[i].pageNumber); });
  const entries: IndexEntry[] = [];
  const headingKeys = new Set<string>();
  for (const e of flattenToc(toc)) {
    entries.push({ text: e.title, page: e.page, kind: 'heading', level: e.level });
    headingKeys.add(`${e.page}|${e.title.toLowerCase()}`);
  }
  const indexPages: IndexPage[] = [];
  pages.forEach((page, pi) => {
    const rows = new Map<number, string[]>();
    for (const line of lineSets[pi]) {
      if (furniture.skip[pi].has(line)) continue;
      const list = rows.get(line.row) ?? [];
      list.push(line.text);
      rows.set(line.row, list);
    }
    const texts = [...rows.values()].map(parts => parts.join('  ').replace(/\s+/g, ' ').trim());
    indexPages.push({ page: page.pageNumber, printed: printed[pi], text: texts.join('\n') });
    for (const text of texts) {
      if ((text.match(/\p{L}/gu) ?? []).length < 3) continue;
      if (headingKeys.has(`${page.pageNumber}|${text.toLowerCase()}`)) continue;
      const m = REFS.exec(text);
      if (m && m[1].length >= 3) {
        const refs: IndexRef[] = (m[2].match(/\d{1,4}(?:[-–]\d{1,4})?/g) ?? []).map(label => {
          const first = label.split(/[-–]/)[0];
          const phys = physByPrinted.get(first);
          return { label, page: phys !== undefined && phys >= 1 && phys <= options.pageCount ? phys : null };
        });
        entries.push({ text: m[1].replace(/[\s.,:;_\-–—]+$/, ''), page: page.pageNumber, kind: 'term', refs });
      } else entries.push({ text, page: page.pageNumber, kind: 'line' });
    }
  });
  return { title: options.title, pageCount: options.pageCount, entries, pages: indexPages, pdfName: options.pdfName };
}
