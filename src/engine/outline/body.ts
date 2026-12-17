/**
 * Body-versus-heading decision from structure alone (no word lists): does a candidate line behave like a line of a paragraph, a table
 * row or a run-in label, or like a line that stands on its own? Used as a veto on lines the scorer accepted, and for the page- and
 * document-level checks (contents lists, running heads that echo a heading, one-word lines without a series).
 * Ships behind `HeadingOptions.bodyModel` (see headings.ts): fitted on a handful of files, not yet checked on files nobody opened.
 */
import { capsRatio, letters, normKey, type StructLine } from './lines';
import type { HeadingCandidate, StructurePage } from './types';

const TERMINAL = /[.!?:]["'”’)]*$/;

export interface BodyContext {
  /** Lines of the page (after furniture and trimming), the candidate's neighbours. */
  ls: readonly StructLine[];
  /** True when the candidate has a keyword, a number or a structural word (those are decided elsewhere). */
  anchored: boolean;
  col: number;
  sameCol: (o: StructLine) => boolean;
  blockW: number;
  gapAbove: number;
  gapBelow: number;
  prev?: StructLine;
  next?: StructLine;
  /** All segments of the page, for row sharing. */
  all: readonly StructLine[];
  /** The candidate is several stacked lines joined (its row number is the first line's). */
  stacked: boolean;
  signals: readonly string[];
}

/** Reason a candidate line is body text, or undefined when it stands as a heading. */
export function bodyReason(line: StructLine, c: BodyContext): string | undefined {
  const text = line.text.replace(/\s+/g, ' ').trim();
  const w = line.words.length;
  const caps = capsRatio(text);
  // 1. Shares its row with other text: a table row (two or more other cells), or a run-in label / broken body line (text close beside it).
  const display = (o: StructLine) => capsRatio(o.text) >= 0.85 && Math.abs(o.size - line.size) <= line.size * 0.3;
  const others = c.stacked ? [] : c.all.filter(o => o !== line && o.row === line.row && /[\p{L}\p{N}]/u.test(o.text) && !(caps >= 0.85 && display(o)));
  if (!c.anchored && others.length >= 2) return 'table-row';
  if (others.length >= 1) {
    const near = others.find(o => {
      const gap = o.box.x >= line.box.x + line.box.w ? o.box.x - (line.box.x + line.box.w) : line.box.x - (o.box.x + o.box.w);
      return gap <= line.height * 3 && (o.words.length >= 2 || letters(o.text).length >= 8);
    });
    if (near) return 'shares-row';
  }
  // A row made of several pieces that together fill the column is one line of a paragraph read in fragments.
  if (!c.stacked) {
    const row = c.all.filter(o => o.row === line.row && letters(o.text).length >= 2 && o.confidence >= 70);
    if (row.length >= 3) {
      const l0 = Math.min(...row.map(o => o.box.x)), r0 = Math.max(...row.map(o => o.box.x + o.box.w));
      if (r0 - l0 >= c.blockW * 0.8 && row.reduce((a, o) => a + o.words.length, 0) >= 6 && row.some(o => o !== line && o.words.length >= 2 && capsRatio(o.text) < 0.85)) return 'fragment-of-row';
    }
  }
  // A number plus capitals with nothing else to set it apart (no size, no space, not centred): a drill command, a list item.
  if (/^\W{0,2}\d{1,3}[.)]/.test(text) && caps >= 0.85 && !c.signals.some(x => ['space-above', 'larger', 'slightly-larger', 'centred', 'keyword+number', 'structural-word', 'run-in'].includes(x))) return 'numbered-plain';
  // A line that stops on a comma, or on a word that cannot end a title ("AND VEILS,", "LENOX AND"), is a piece of a longer line, not a heading.
  const lastWord = (text.split(/\s+/).pop() ?? '').replace(/[^\p{L}]/gu, '').toLowerCase();
  if (!c.stacked && (/[,;]$/.test(text) || ['and', 'or', 'of', 'the', 'for', 'to', 'in', 'a', 'an', 'with', 'by'].includes(lastWord)) && !c.anchored) return 'unfinished';
  // A byline ("By C. B. Fillebrown") names the author of what follows.
  if (/^[Bb]y\s+\p{Lu}/u.test(text) && w <= 6) return 'byline';
  // 2. A paragraph continues through it.
  const lower = (s: string) => /^\p{Ll}/u.test(s.trim());
  if (c.next && lower(c.next.text) && c.gapBelow < 0.6 && !TERMINAL.test(text) && caps < 0.85) return 'next-continues';
  if (c.prev && lower(text) && c.gapAbove < 0.6 && !TERMINAL.test(c.prev.text.trim())) return 'continues-prev';
  // 3. A full-width, lower-case sentence line (numbered paragraph openings read as headings).
  if (!c.stacked && caps < 0.85 && w >= 5 && line.box.w >= c.blockW * 0.85 && !/^(chapter|part|book|section|article|appendix)\b/i.test(text)) return 'full-width';
  if (caps < 0.85 && w >= 6 && /^\W{0,2}\d{1,3}[.)]\s/.test(text) && !TERMINAL.test(text)) return 'numbered-sentence';
  return undefined;
}

const keyOf = (t: string) => normKey(t);

/**
 * Document-level checks on the headings found, applied after the line scorer.
 * - A page that starts three or more chapters is a contents list: none of them is a chapter start.
 * - A heading near the top or bottom edge whose text is (part of) another heading a few pages away is a running head.
 * - A single-word heading with no keyword or number needs a series: at least four other centred capital headings of about its size on three pages.
 */
export function bodyFilter(headings: HeadingCandidate[], pages: readonly StructurePage[]): HeadingCandidate[] {
  const drop = new Set<HeadingCandidate>();
  const kwNum = (h: HeadingCandidate) => h.signals.includes('keyword+number');
  const byPage = new Map<number, HeadingCandidate[]>();
  for (const h of headings) { const a = byPage.get(h.page) ?? []; a.push(h); byPage.set(h.page, a); }
  for (const hs of byPage.values()) { const k = hs.filter(kwNum); if (k.length >= 3) k.forEach(h => drop.add(h)); }
  const H = (h: HeadingCandidate) => pages.find(p => p.pageNumber === h.page)?.height ?? 0;
  const edge = (h: HeadingCandidate) => H(h) > 0 && (h.box.y < H(h) * 0.15 || h.box.y > H(h) * 0.85);
  const big = (h: HeadingCandidate) => h.signals.includes('larger') || h.signals.includes('slightly-larger');
  for (const h of headings) {
    if (!edge(h) || kwNum(h) || big(h) || h.signals.includes('structural-word')) continue;
    const k = keyOf(h.text);
    if (k.length < 6) continue;
    // The source is a chapter heading or a heading set larger or off the page edge: the small copy at the edge is the running head.
    const echo = headings.find(o => o !== h && o.page !== h.page && Math.abs(o.page - h.page) <= 8 && keyOf(o.text).includes(k) && (kwNum(o) || k.length >= keyOf(o.text).length * 0.8) && (kwNum(o) || big(o) || !edge(o)));
    if (echo) drop.add(h);
  }
  const series = headings.filter(h => h.signals.includes('caps') && h.signals.includes('centred') && !drop.has(h));
  for (const h of headings) {
    if (kwNum(h) || h.signals.includes('numbered') || h.signals.includes('structural-word')) continue;
    if (h.text.trim().split(/\s+/).length !== 1 || /^(chapter|part|book|section|article|lesson|appendix|volume|canto|act|scene)\W*$/i.test(h.text.trim())) continue;
    const peers = series.filter(o => o !== h && o.box.h > 0 && Math.abs(o.box.h - h.box.h) <= Math.max(o.box.h, h.box.h) * 0.3);
    const centred = h.signals.includes('centred') && h.signals.includes('caps');
    if (!(centred && peers.length >= 4 && new Set(peers.map(p => p.page)).size >= 3)) drop.add(h);
  }
  return headings.filter(h => !drop.has(h));
}
