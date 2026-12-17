import { normKey, similarity } from './lines';
import { detectFurniture } from './furniture';
import { buildLines } from './lines';
import { isBoilerplate } from './boilerplate';
import { bodyFilter } from './body';
import { BODY_MODEL_DEFAULT, blocksHeadingSource, detectHeadings, heuristicHeadingSource, type HeadingOptions } from './headings';
import type { HeadingCandidate, HeadingSource, StructurePage, TocEntry } from './types';

export interface TocOptions {
  source?: HeadingSource;
  /** Options of the built-in heading heuristic (the two opt-in rules). */
  headings?: HeadingOptions;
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

/** The headings of a document as the TOC and the DOCX both use them: repeats and running titles removed, a fallback title when nothing else is found. */
export function collectHeadings(pages: readonly StructurePage[], options: TocOptions = {}): { headings: HeadingCandidate[]; fallback: boolean; printed: (string | undefined)[] } {
  const maxLevel = options.maxLevel ?? 3;
  const lineSets = pages.map(p => buildLines(p));
  const printed = detectFurniture(pages, lineSets).printed;
  let headings = detectHeadings(pages, options.source ?? (options.headings ? blocksHeadingSource(heuristicHeadingSource(options.headings)) : undefined));
  // A title that shows up on four or more pages is a running header the matcher missed.
  const counts = new Map<string, number>();
  for (const h of headings) counts.set(normKey(h.text), (counts.get(normKey(h.text)) ?? 0) + 1);
  headings = headings.filter(h => (counts.get(normKey(h.text)) ?? 0) < 4 || pages.length < 8);
  // Running heads that change with the section: similar text at the same height on three or more pages, near the top or bottom edge.
  const edge = (h: HeadingCandidate) => { const H = pages[h.page - 1]?.height ?? 0; return H > 0 && (h.box.y < H * 0.15 || h.box.y > H * 0.85) ? Math.round((h.box.y / H) * 33) : undefined; };
  const headKeys = headings.map(h => ({ h, band: edge(h) }));
  const runningHeads = new Set<HeadingCandidate>();
  for (const a of headKeys) {
    if (a.band === undefined || runningHeads.has(a.h) || /^(chapter|part|book|section|article|appendix|lesson)\b/i.test(a.h.text.trim())) continue;
    const same = headKeys.filter(b => b.band !== undefined && Math.abs(b.band - a.band!) <= 1 && similarity(a.h.text, b.h.text) >= 0.8);
    if (new Set(same.map(b => b.h.page)).size >= 3) for (const b of same) runningHeads.add(b.h);
  }
  headings = headings.filter(h => !runningHeads.has(h));
  // Drop exact repeats on one page.
  const seen = new Set<string>();
  headings = headings.filter(h => { const k = `${h.page}|${normKey(h.text)}`; if (seen.has(k)) return false; seen.add(k); return true; });
  if (options.headings?.bodyModel ?? BODY_MODEL_DEFAULT) headings = bodyFilter(headings, pages);
  headings = headings.filter(h => h.level <= maxLevel);
  let fallback = false;
  if (!headings.length && pages.length) {
    const title = fallbackTitle(pages);
    if (title) { headings = [title]; fallback = true; }
  }
  return { headings, fallback, printed };
}

/** No headings at all: the document's title is the top block of the first page with readable text (a letterhead, a title line). */
export function fallbackTitle(pages: readonly StructurePage[]): HeadingCandidate | undefined {
  const first = pages.find(p => p.words.length > 0);
  if (!first) return undefined;
  const ls = buildLines(first).filter(l => normKey(l.text).length >= 3 && l.confidence >= 75 && !isBoilerplate(l.text) && !(first.kind === 'scan' && /^\p{Ll}/u.test(l.text.trim())));
  if (!ls.length) return undefined;
  // Start at the biggest line in the top third, then take the lines stacked right under it.
  const top = ls.filter(l => l.box.y < first.height * 0.4);
  const start = [...(top.length ? top : ls)].sort((a, b) => b.size - a.size || a.box.y - b.box.y)[0];
  const group = [start];
  for (const l of ls.filter(o => o.box.y > start.box.y).sort((a, b) => a.box.y - b.box.y)) {
    const last = group[group.length - 1];
    if (group.length >= 3 || l.words.length > 12) break;
    if (l.box.y - (last.box.y + last.box.h) > Math.max(last.height, l.height) * 1.2) break;
    group.push(l);
  }
  const text = group.map(l => l.text.trim()).join(' ').replace(/\s+/g, ' ').replace(/[,;:]+$/, '');
  const box = { x: Math.min(...group.map(l => l.box.x)), y: Math.min(...group.map(l => l.box.y)), w: Math.max(...group.map(l => l.box.x + l.box.w)) - Math.min(...group.map(l => l.box.x)), h: Math.max(...group.map(l => l.box.y + l.box.h)) - Math.min(...group.map(l => l.box.y)) };
  return { page: first.pageNumber, text, level: 1, box, confidence: 0.2, signals: ['fallback-title'] };
}

/** Headings -> nested TOC with printed page numbers. Same input, same output. */
export function buildToc(pages: readonly StructurePage[], options: TocOptions = {}): TocResult {
  const { headings, fallback, printed } = collectHeadings(pages, options);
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
