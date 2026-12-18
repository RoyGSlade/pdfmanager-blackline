import { flattenToc } from '../outline/toc';
import type { TocEntry } from '../outline/types';

export interface Section {
  /** 1-based, in page order. */
  index: number;
  title: string;
  /** Heading level of the entry that opens the section (0 for front matter or a whole-document section). */
  level: number;
  /** First and last physical page (1-based, inclusive). */
  startPage: number;
  endPage: number;
  pageCount: number;
  /** Page number printed on the first and last page, when known. */
  printedStart?: string;
  printedEnd?: string;
  /** Titles of the lower-level headings inside this section, in order. */
  contains: string[];
}

export interface SectionPlanOptions {
  /** Deepest heading level that starts a section. Default: 1, going deeper while the split is too coarse (under 3 sections or one holding over half the pages). */
  level?: number;
  /** Printed page numbers per page (index 0 = page 1). */
  printed?: readonly (string | undefined)[];
}

/**
 * Plans sections from a TOC so that page ranges are contiguous, never overlap
 * and add up to every page of the document (no orphan pages).
 */
export function planSections(toc: readonly TocEntry[], pageCount: number, options: SectionPlanOptions = {}): Section[] {
  const flat = flattenToc(toc).filter(e => e.page >= 1 && e.page <= pageCount);
  const pick = (level: number) => {
    const starts: TocEntry[] = [];
    for (const e of [...flat].filter(x => x.level <= level).sort((a, b) => a.page - b.page || (a.y ?? 0) - (b.y ?? 0))) {
      if (starts.length && starts[starts.length - 1].page === e.page) continue; // one section per page start
      starts.push(e);
    }
    return starts;
  };
  let level = options.level ?? 1;
  let starts = pick(level);
  if (options.level === undefined) {
    // Go one level deeper while the split is too coarse: fewer than three sections, or one section holding over half the pages.
    const share = (st: TocEntry[]) => st.reduce((m, e, i) => Math.max(m, ((i + 1 < st.length ? st[i + 1].page : pageCount + 1) - e.page) / pageCount), st.length ? (st[0].page - 1) / pageCount : 1);
    const coarse = (st: TocEntry[]) => st.length < 3 || share(st) > 0.5;
    for (const l of [2, 3]) {
      if (!coarse(starts)) break;
      const more = pick(l);
      if (more.length > starts.length) { starts = more; level = l; }
    }
  }
  const sections: Section[] = [];
  const add = (title: string, lvl: number, start: number, end: number, contains: string[]) => {
    sections.push({
      index: sections.length + 1, title, level: lvl, startPage: start, endPage: end, pageCount: end - start + 1,
      printedStart: options.printed?.[start - 1], printedEnd: options.printed?.[end - 1], contains,
    });
  };
  if (!starts.length) { add('Document', 0, 1, pageCount, []); return sections; }
  if (starts[0].page > 1) add('Front matter', 0, 1, starts[0].page - 1, []);
  starts.forEach((e, i) => {
    const end = i + 1 < starts.length ? starts[i + 1].page - 1 : pageCount;
    const inside = flat.filter(x => !starts.includes(x) && x.page >= e.page && x.page <= end && x.level > e.level).map(x => x.title);
    add(e.title, e.level, e.page, Math.max(e.page, end), inside);
  });
  return sections;
}

/** The checks the harness runs: contiguous, no overlap, no orphan pages, counts add up. */
export function checkCoverage(sections: readonly Section[], pageCount: number) {
  const seen = new Array<number>(pageCount + 1).fill(0);
  for (const s of sections) for (let p = s.startPage; p <= s.endPage; p++) if (p >= 1 && p <= pageCount) seen[p]++;
  const orphanPages: number[] = [];
  const overlappingPages: number[] = [];
  for (let p = 1; p <= pageCount; p++) { if (seen[p] === 0) orphanPages.push(p); if (seen[p] > 1) overlappingPages.push(p); }
  const sum = sections.reduce((n, s) => n + s.pageCount, 0);
  return { totalPages: pageCount, sumOfSectionPages: sum, orphanPages, overlappingPages, ok: orphanPages.length === 0 && overlappingPages.length === 0 && sum === pageCount };
}

/** File-system safe, stable slug from a title. */
export function slugify(title: string, max = 48): string {
  const s = title.normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').toLowerCase().slice(0, max).replace(/-+$/g, '');
  return s || 'section';
}
