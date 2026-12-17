import { normKey } from './lines';
import { detectFurniture } from './furniture';
import { buildLines } from './lines';
import { detectHeadings } from './headings';
import type { HeadingCandidate, HeadingSource, StructurePage, TocEntry } from './types';

export interface TocOptions {
  source?: HeadingSource;
  /** Deepest level kept. Default 3. */
  maxLevel?: number;
}

export interface TocResult {
  /** Nested table of contents. */
  toc: TocEntry[];
  /** The flat, ordered headings behind it. */
  headings: HeadingCandidate[];
  /** Printed page number per page (index 0 = page 1), when read. */
  printed: (string | undefined)[];
  /** True when nothing looked like a heading and a single fallback entry stands in. */
  fallback: boolean;
}

/** Headings -> nested TOC with printed page numbers. Same input, same output. */
export function buildToc(pages: readonly StructurePage[], options: TocOptions = {}): TocResult {
  const maxLevel = options.maxLevel ?? 3;
  const lineSets = pages.map(p => buildLines(p));
  const printed = detectFurniture(pages, lineSets).printed;
  let headings = detectHeadings(pages, options.source);
  // A title that shows up on four or more pages is a running header the matcher missed.
  const counts = new Map<string, number>();
  for (const h of headings) counts.set(normKey(h.text), (counts.get(normKey(h.text)) ?? 0) + 1);
  headings = headings.filter(h => (counts.get(normKey(h.text)) ?? 0) < 4 || pages.length < 8);
  // Drop exact repeats on one page.
  const seen = new Set<string>();
  headings = headings.filter(h => { const k = `${h.page}|${normKey(h.text)}`; if (seen.has(k)) return false; seen.add(k); return true; });
  headings = headings.filter(h => h.level <= maxLevel);
  let fallback = false;
  if (!headings.length && pages.length) {
    // No headings at all: stand in with the document's title, its biggest line on the first page with text.
    const first = pages.find(p => p.words.length > 0);
    if (first) {
      const ls = buildLines(first);
      const best = [...ls].filter(l => normKey(l.text).length >= 4).sort((a, b) => b.height - a.height || a.box.y - b.box.y)[0];
      if (best) {
        headings = [{ page: first.pageNumber, text: best.text.trim(), level: 1, box: best.box, confidence: 0.2, signals: ['fallback-title'] }];
        fallback = true;
      }
    }
  }
  return { toc: nest(headings, pages, printed), headings, printed, fallback };
}

export function nest(headings: readonly HeadingCandidate[], pages: readonly StructurePage[], printed: readonly (string | undefined)[]): TocEntry[] {
  const roots: TocEntry[] = [];
  const stack: TocEntry[] = [];
  let prevLevel = 0;
  for (const h of headings) {
    const level = Math.max(1, Math.min(h.level, prevLevel + 1));
    const idx = pages.findIndex(p => p.pageNumber === h.page);
    const entry: TocEntry = { title: h.text, level, page: h.page, y: Math.round(h.box.y * 10) / 10, children: [] };
    const pr = idx >= 0 ? printed[idx] : undefined;
    if (pr) entry.printedPage = pr;
    while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
    if (stack.length) stack[stack.length - 1].children.push(entry); else roots.push(entry);
    stack.push(entry);
    prevLevel = level;
  }
  return roots;
}

/** Flat list in reading order. */
export function flattenToc(toc: readonly TocEntry[]): TocEntry[] {
  const out: TocEntry[] = [];
  const walk = (es: readonly TocEntry[]) => { for (const e of es) { out.push(e); walk(e.children); } };
  walk(toc);
  return out;
}
