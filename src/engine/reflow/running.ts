/**
 * Running headers, footers and page numbers, found by repetition across pages.
 * A line near the top or bottom of a page whose text (digits ignored) shows up
 * on several other pages at the same place is a running head, not prose.
 */
import type { Block, Line } from '../doc/model';

export interface ReflowPage {
  pageNumber: number;
  width: number;
  height: number;
  /** Blocks in reading order (layoutPage output). */
  blocks: Block[];
}

const ROMAN_ONLY = /^[\W_]*(?:[ivxlcdm]{1,7})[\W_]*$/i;
const NUMBER_ONLY = /^[\W_]*\d{1,4}[\W_]*$/;
const PAGE_WORD = /^[\W_]*(?:page|p\.|pp\.)\s*\d{1,4}[\W_]*$/i;

export function isPageNumberText(text: string): boolean {
  const t = text.trim();
  if (!t || t.length > 14) return false;
  return NUMBER_ONLY.test(t) || PAGE_WORD.test(t) || (ROMAN_ONLY.test(t) && /^[\W_]*[ivxlcdm]+[\W_]*$/i.test(t) && t.replace(/\W/g, '').length <= 7 && (t === t.toLowerCase() || t === t.toUpperCase()));
}

/** Key for comparing running heads: lower case letters only, digits and roman-looking tokens folded. */
export function headKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/\d+/g, '#')
    .replace(/\b[ivxlcdm]{1,6}\b/g, '#')
    .replace(/[^a-z#]+/g, ' ')
    .trim();
}

function levenshtein(a: string, b: string, cap: number): number {
  if (Math.abs(a.length - b.length) > cap) return cap + 1;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let last = prev[0];
    prev[0] = i;
    let rowMin = prev[0];
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, last + (a[i - 1] === b[j - 1] ? 0 : 1));
      last = tmp;
      rowMin = Math.min(rowMin, prev[j]);
    }
    if (rowMin > cap) return cap + 1;
  }
  return prev[b.length];
}

export function similarKeys(a: string, b: string): boolean {
  if (a === b) return true;
  const len = Math.max(a.length, b.length);
  if (len < 4) return false;
  return levenshtein(a, b, Math.floor(len * 0.25)) <= len * 0.25;
}

export interface RunningResult {
  /** Per page (index into `pages`): lines to drop. */
  drop: Array<Set<Line>>;
  /** Cluster summaries for reporting. */
  clusters: Array<{ zone: 'top' | 'bottom'; key: string; pages: number }>;
  /** Number of dropped lines that were bare page numbers. */
  pageNumbers: number;
}

interface Cand {
  page: number;
  line: Line;
  zone: 'top' | 'bottom';
  key: string;
  y: number;
}

/** Finds running heads/feet and page numbers. Works with any number of pages; repetition needs at least 3. */
export function detectRunningParts(pages: readonly ReflowPage[], options: { zoneFraction?: number; minPages?: number; pageNumberedHeads?: boolean } = {}): RunningResult {
  const zone = options.zoneFraction ?? 0.12;
  const drop: Array<Set<Line>> = pages.map(() => new Set<Line>());
  const cands: Cand[] = [];
  let pageNumbers = 0;
  pages.forEach((p, pi) => {
    const real = p.blocks.filter(b => b.type !== 'figure');
    const lines = real.flatMap(b => b.lines).sort((a, b) => a.box.y - b.box.y);
    if (!lines.length) return;
    // outside the edge zone only a line that stands alone (a slide footer) can be a running head
    const lone = new Set<Line>(real.filter(b => b.lines.length === 1).flatMap(b => b.lines));
    // repetition is looked for in a wide band (slides keep footers well above the edge); bare numbers only near the edge
    const wide = Math.max(zone, 0.22);
    const near = (l: Line) => l.box.y + l.box.h / 2 < p.height * zone || l.box.y + l.box.h / 2 > p.height * (1 - zone);
    // a numbered step or a sentence-final paragraph is content, even if it repeats
    const content = (l: Line) => /^(\d{1,3}[.)]|[a-z][.)]|\(\w{1,2}\))\s/.test(l.text.trim()) || /^(WARNING|CAUTION|NOTE)\b/.test(l.text.trim());
    const eligible = (l: Line) => (near(l) || lone.has(l)) && !(content(l) && !near(l));
    const top = lines.filter(l => l.box.y + l.box.h / 2 < p.height * wide && eligible(l)).slice(0, 3);
    const bottom = lines.filter(l => l.box.y + l.box.h / 2 > p.height * (1 - wide) && eligible(l)).slice(-3);
    for (const l of top) cands.push({ page: pi, line: l, zone: 'top', key: headKey(l.text), y: (l.box.y + l.box.h / 2) / p.height });
    for (const l of bottom) cands.push({ page: pi, line: l, zone: 'bottom', key: headKey(l.text), y: (l.box.y + l.box.h / 2) / p.height });
    // bare page numbers in either zone go regardless of repetition
    for (const l of [...top, ...bottom]) {
      if (near(l) && isPageNumberText(l.text)) { drop[pi].add(l); pageNumbers++; }
    }
  });

  // cluster by fuzzy key within each zone, similar vertical position
  const clusters: Array<{ zone: 'top' | 'bottom'; key: string; items: Cand[] }> = [];
  for (const c of cands) {
    if (c.key.length < 3 || /^#?$/.test(c.key)) continue;
    const hit = clusters.find(k => k.zone === c.zone && similarKeys(k.key, c.key) && Math.abs(k.items[0].y - c.y) < 0.05);
    if (hit) hit.items.push(c); else clusters.push({ zone: c.zone, key: c.key, items: [c] });
  }
  const n = pages.length;
  const need = Math.max(options.minPages ?? 3, Math.ceil(n * 0.15));
  const out: RunningResult['clusters'] = [];
  for (const k of clusters) {
    const distinct = new Set(k.items.map(i => i.page)).size;
    if (n >= 3 && distinct >= need) {
      for (const i of k.items) drop[i.page].add(i.line);
      out.push({ zone: k.zone, key: k.key, pages: distinct });
    }
  }
  // a line made of a page number plus a short caps head ("12  THE HISTORY") drops even if rare
  for (const c of options.pageNumberedHeads === false ? [] : cands) {
    const toks = c.line.text.trim().split(/\s+/);
    if (toks.length >= 2 && toks.length <= 8 && (/^\d{1,4}$/.test(toks[0]) || /^\d{1,4}$/.test(toks[toks.length - 1]))) {
      const rest = toks.filter(t => !/^\d{1,4}$/.test(t)).join(' ');
      if (rest.replace(/[^A-Za-z]/g, '').length >= 3 && rest === rest.toUpperCase() && c.line.words.length <= 8) drop[c.page].add(c.line);
    }
  }
  return { drop, clusters: out, pageNumbers };
}
