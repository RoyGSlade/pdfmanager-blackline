/**
 * Page layout: words in, typed and ordered blocks out.
 * Pure TypeScript, no DOM. The optional `image` evidence (rules, frames, ink
 * regions) comes from rules.ts; without it layout still works from words alone.
 */
import type { Block, Box, Line, PageAnalysis, RegionType, Word } from '../doc/model';
import { unionBox } from '../doc/model';
import { groupLines, bottom, median, right, roundBox, weightedMedian, xOverlap } from './geometry';
import { readingOrder } from './order';
import { deskewBox, deskewWords, estimateSkew, reskewBox, type Rotation } from './skew';
import type { Frame, Rule } from './rules';
import { detectNewspaperColumns, type NewspaperColumns } from './newspaper';
import { buildBlocks, buildSegments, findRivers, lineGapOf, measure, usableWords, type RawBlock, type Segment } from './segment';

export type PageKind = 'auto' | 'newspaper' | 'book' | 'paper' | 'manual';

/** A block cut from the page image (newspaper segmenter), before any text is attached. */
export interface ImageBlock { type: RegionType; box: Box }

export interface LayoutOptions {
  /** What kind of document the page is from. Only changes a few thresholds. Default 'auto'. */
  kind?: PageKind;
  /** Rules found on the page image (column rules, separators). */
  rules?: readonly Rule[];
  /** Frames (closed boxes) found on the page image. */
  frames?: readonly Frame[];
  /** Non-text ink areas (pictures) found on the page image. */
  inkRegions?: readonly Box[];
  /**
   * Newspaper pages: blocks cut from the page image by the newspaper segmenter. When given (and the kind is newspaper), the page's
   * blocks are these boxes with the words inside them read as lines, instead of blocks grown from the words.
   */
  imageBlocks?: readonly ImageBlock[];
  /** Allow a masthead on this page. Default: page number 1 for newspapers. */
  allowMasthead?: boolean;
  /**
   * Newspaper pages: find the printed column grid (vertical rules and white gutters) and join the pieces of each column's running
   * text into one block per stretch between headlines. Default off until it is checked on pages it was not built on.
   */
  columnGrid?: boolean;
}

export interface PageLayout {
  /** Blocks sorted by reading order. */
  blocks: Block[];
  /** Skew that was removed for the analysis, degrees (absent when the page was square). */
  skewDegrees?: number;
  /** Estimated type size of body text, points. */
  bodyHeight: number;
  /** Words that were dropped as specks. */
  droppedWords: number;
}

const NUMBERISH = /^[\W_]*(?:\d{1,4}|[ivxlcdm]{1,7}|page\s*\d{1,4})[\W_]*$/i;
const CAPTION = /^(?:frontispiece\b|(?:fig(?:ure)?s?\.?|plate|table|chart|illustration|map)\s*[0-9ivx]+[a-z]?\b)/i;
const CALLOUT = /^[\W_]{0,3}(WARNING|CAUTION|NOTE|DANGER|IMPORTANT|NOTICE)\b[\s:.—–-]|^[\W_]{0,3}(?:Note|Caution|Warning|Danger|Important|Notice)\s*[.:—–-]/;
const CLASSIFIED_HEAD = /\b(classified|wanted|for sale|for rent|to let|help wanted|personals?|business (?:cards|directory|notices|locals)|lost and found|real estate)\b/i;
const CLASSIFIED_WORD = /\b(wanted|for sale|for rent|to let|lost|found|apply to|inquire|situation|board and rooms?|rooms? to let)\b/gi;

function lineText(words: readonly Word[]): string {
  return words.map(w => w.text).join(' ');
}

function textOf(lines: readonly Line[]): string {
  return lines.map(l => l.text).join(' ');
}

function isAllCaps(s: string): boolean {
  const letters = s.replace(/[^A-Za-z]/g, '');
  return letters.length >= 3 && letters === letters.toUpperCase();
}

interface Cand {
  raw: RawBlock;
  lines: Line[];
  box: Box;
  type: RegionType;
  words: number;
  text: string;
  h: number;
}

/** Table detection: consecutive rows that each hold several short cells. */
function pullTables(segments: Segment[], stats: { wordHeight: number }): { rest: Segment[]; tables: Segment[][] } {
  const rows: Segment[][] = [];
  const sorted = [...segments].sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
  for (const s of sorted) {
    const row = rows.find(r => {
      const ref = r[0].box;
      return Math.abs(ref.y + ref.h / 2 - (s.box.y + s.box.h / 2)) < Math.min(ref.h, s.box.h) * 0.6;
    });
    if (row) row.push(s); else rows.push([s]);
  }
  rows.sort((a, b) => a[0].box.y - b[0].box.y);
  const isTabular = (r: Segment[]) => {
    if (r.length < 3) return false;
    const short = r.filter(s => s.words.length <= 3).length;
    const numeric = r.filter(s => /\d/.test(lineText(s.words))).length;
    return short >= r.length * 0.7 && numeric >= r.length * 0.4;
  };
  /** A real table repeats its column positions row after row. */
  const aligned = (group: Segment[][]) => {
    const tol = Math.max(stats.wordHeight * 1.6, 4);
    const centres = group.flat().map(s => s.box.x + s.box.w / 2).sort((a, b) => a - b);
    const clusters: number[][] = [];
    for (const c of centres) {
      const last = clusters[clusters.length - 1];
      if (last && c - last[last.length - 1] <= tol) last.push(c); else clusters.push([c]);
    }
    return clusters.filter(c => c.length >= Math.ceil(group.length * 0.6)).length >= 3;
  };
  const tables: Segment[][] = [];
  let cur: Segment[][] = [];
  let missed = 0;
  const flush = () => {
    if (cur.length >= 3 && aligned(cur)) tables.push(cur.flat());
    cur = [];
    missed = 0;
  };
  for (const r of rows) {
    if (isTabular(r)) {
      cur.push(r);
      missed = 0;
    } else if (cur.length && missed < 1 && r.length <= 2 && r[0].box.y - (cur[cur.length - 1][0].box.y + cur[cur.length - 1][0].box.h) < stats.wordHeight * 3) {
      // a wrapped label line inside a table
      cur.push(r);
      missed++;
    } else {
      flush();
    }
  }
  flush();
  const inTable = new Set(tables.flat());
  return { rest: segments.filter(s => !inTable.has(s)), tables };
}

type PageInput = Pick<PageAnalysis, 'pageNumber' | 'width' | 'height' | 'words'>;

/**
 * Builds typed, ordered blocks for one page. A tilted scan is rotated upright
 * for the analysis and the blocks are mapped back to the page, so boxes in the
 * result are always in page coordinates and lines hold the original words.
 */
export function layoutPage(page: PageInput, options: LayoutOptions = {}): PageLayout {
  if (options.kind === 'newspaper' && options.imageBlocks?.length) return layoutFromImageBlocks(page, options.imageBlocks);
  const usable = usableWords(page.words);
  const theta = estimateSkew(usable);
  if (Math.abs(theta) < 0.0035) return layoutUpright(page, options);
  const rot: Rotation = { theta, cx: page.width / 2, cy: page.height / 2 };
  const upright = deskewWords(page.words, rot);
  const back = new Map<Word, Word>();
  upright.forEach((w, i) => back.set(w, page.words[i]));
  const evidence: LayoutOptions = {
    ...options,
    rules: options.rules?.map(r => ({ ...r, box: deskewBox(rot, r.box) })),
    frames: options.frames?.map(f => ({ box: deskewBox(rot, f.box) })),
    inkRegions: options.inkRegions?.map(b => deskewBox(rot, b)),
  };
  const inner = layoutUpright({ ...page, words: upright }, evidence);
  const blocks: Block[] = inner.blocks.map(b => {
    // lines were formed upright; only their words and boxes go back to the page
    const lines: Line[] = b.lines.map(l => {
      const words = l.words.map(w => back.get(w) ?? w);
      return { words, box: unionBox(words.map(w => w.box)), text: l.text, baseline: words[Math.floor(words.length / 2)].baseline };
    });
    const orig = lines.flatMap(l => l.words);
    const box = orig.length ? unionBox(orig.map(w => w.box)) : reskewBox(rot, b.box);
    return { ...b, lines, box: roundBox(box) };
  });
  return { ...inner, blocks, skewDegrees: Math.round((theta * 180 * 100) / Math.PI) / 100 };
}

/**
 * Blocks from boxes cut on the page image: every word goes to the smallest box that holds its centre (a word on a box edge goes
 * to the nearest box within a few points), the words of a box are read as lines, and boxes that hold no word are dropped unless
 * they are ads or tables (their content may be graphic).
 */
function layoutFromImageBlocks(page: PageInput, imageBlocks: readonly ImageBlock[]): PageLayout {
  const words = usableWords(page.words);
  const droppedWords = page.words.length - words.length;
  const area = (b: Box) => b.w * b.h;
  const held: Word[][] = imageBlocks.map(() => []);
  for (const w of words) {
    const cx = w.box.x + w.box.w / 2, cy = w.box.y + w.box.h / 2;
    let best = -1, bestArea = Infinity;
    imageBlocks.forEach((b, i) => {
      if (cx >= b.box.x && cx <= right(b.box) && cy >= b.box.y && cy <= bottom(b.box) && area(b.box) < bestArea) { best = i; bestArea = area(b.box); }
    });
    if (best < 0) {
      let near = 6;
      imageBlocks.forEach((b, i) => {
        const dx = Math.max(b.box.x - cx, 0, cx - right(b.box)), dy = Math.max(b.box.y - cy, 0, cy - bottom(b.box));
        const d = Math.hypot(dx, dy);
        if (d < near) { near = d; best = i; }
      });
    }
    if (best >= 0) held[best].push(w);
  }
  const blocks: Block[] = [];
  imageBlocks.forEach((b, i) => {
    if (!held[i].length && b.type !== 'ad' && b.type !== 'table') return;
    const lines = held[i].length ? groupLines(held[i]) : [];
    blocks.push({ type: b.type, box: roundBox(b.box), lines, readingIndex: 0 });
  });
  const bodyHeight = median(words.map(w => w.box.h)) || 10;
  return { blocks: orderBlocks(blocks, bodyHeight, page.height, 'newspaper'), bodyHeight, droppedWords };
}

function layoutUpright(page: PageInput, options: LayoutOptions): PageLayout {
  const all = page.words;
  // OCR reads column rules as stray "|", "l", "!" marks; text cannot sit on a ruled line, so those are dropped
  const vRules = (options.rules ?? []).filter(r => r.orientation === 'v' && r.box.h >= 40);
  const words = usableWords(all).filter(w => !isRuleFragment(w, vRules));
  const droppedWords = all.length - words.length;
  if (words.length === 0) return { blocks: [], bodyHeight: 0, droppedWords };
  const kind = options.kind ?? 'auto';
  const stats = measure(words);
  const rivers = findRivers(words, page.width, page.height, stats);
  // one column and no rules: a wide gap inside a row is a paragraph start or a loose justified line, not a column break
  if (kind === 'book' && rivers.boxes.length === 0 && vRules.length === 0) stats.splitGap *= 2.8;

  // words inside picture regions belong to the picture
  // A full-width strip at the top or foot of the page with text laid over it is a title banner, not a figure with labels.
  const isBanner = (r: Box) => {
    if (!(r.w >= 0.8 * page.width && r.h <= 0.2 * page.height && (r.y <= 0.02 * page.height || bottom(r) >= 0.98 * page.height))) return false;
    // text over the strip is a short title (a line or two), not a figure full of labels
    const over = words.filter(w => w.box.x + w.box.w / 2 >= r.x && w.box.x + w.box.w / 2 <= right(r) && w.box.y + w.box.h / 2 >= r.y && w.box.y + w.box.h / 2 <= bottom(r));
    if (over.length < 1 || over.length > 14) return false;
    const ys = over.map(w => w.box.y + w.box.h / 2).sort((a, b) => a - b);
    const hh = median(over.map(w => w.box.h));
    const rowCount = ys.reduce((n, y, i) => (i === 0 || y - ys[i - 1] > 0.6 * hh ? n + 1 : n), 0);
    return rowCount <= 2;
  };
  const ink = (options.inkRegions ?? []).filter(r => !isBanner(r));
  const banners = (options.inkRegions ?? []).filter(isBanner);
  const pictureWords: Word[][] = ink.map(() => []);
  const textWords: Word[] = [];
  for (const w of words) {
    const c = { x: w.box.x + w.box.w / 2, y: w.box.y + w.box.h / 2 };
    const idx = ink.findIndex(r => c.x >= r.x && c.x <= right(r) && c.y >= r.y && c.y <= bottom(r));
    if (idx >= 0) pictureWords[idx].push(w); else textWords.push(w);
  }

  let segments = buildSegments(textWords, stats, rivers, vRules.map(r => r.box));
  stats.lineGap = lineGapOf(segments);
  let tabled = pullTables(segments, stats);
  segments = tabled.rest;
  let raw = buildBlocks(segments, { lineGap: stats.lineGap, rules: options.rules });
  // lines that ran across a gutter the river finder missed: cut them at the page's own column grid and build again
  const cuts = kind === 'newspaper' ? gutterCuts(raw, stats.wordHeight) : [];
  if (cuts.length) {
    const extra = cuts.map(c => c);
    segments = buildSegments(textWords, stats, rivers, [...vRules.map(r => r.box), ...extra]);
    stats.lineGap = lineGapOf(segments);
    tabled = pullTables(segments, stats);
    segments = tabled.rest;
    raw = buildBlocks(segments, { lineGap: stats.lineGap, rules: options.rules });
  }

  const makeLines = (ws: Word[]): Line[] => groupLines(ws);
  const cands: Cand[] = [];
  for (const r of raw) {
    const ws = r.segments.flatMap(s => s.words);
    const lines = makeLines(ws);
    cands.push({ raw: r, lines, box: r.box, type: 'body', words: ws.length, text: textOf(lines), h: r.h });
  }
  for (const t of tabled.tables) {
    const ws = t.flatMap(s => s.words);
    const lines = makeLines(ws);
    cands.push({ raw: { segments: t, box: unionBox(t.map(s => s.box)), h: median(t.map(s => s.h)) }, lines, box: unionBox(t.map(s => s.box)), type: 'table', words: ws.length, text: textOf(lines), h: median(t.map(s => s.h)) });
  }
  banners.forEach(r => cands.push({ raw: { segments: [], box: r, h: 0 }, lines: [], box: r, type: 'figure', words: 0, text: '', h: 0 }));
  ink.forEach((r, i) => {
    const ws = pictureWords[i];
    const lines = makeLines(ws);
    cands.push({ raw: { segments: [], box: r, h: 0 }, lines, box: r, type: 'figure', words: ws.length, text: textOf(lines), h: 0 });
  });

  absorbFragments(cands, stats.wordHeight);

  // drop specks: tiny, low-confidence leftovers
  const kept = cands.filter(c => !(c.type === 'body' && c.words <= 2 && isSpeck(c.text) && c.box.w * c.box.h < stats.wordHeight * stats.wordHeight * 6));

  // body size: word-weighted median over blocks with real running text
  const running = kept.filter(c => c.type === 'body' && c.words >= 6 && c.lines.length >= 2);
  const bodyHeight = weightedMedian((running.length ? running : kept.filter(c => c.type === 'body')).map(c => ({ v: c.h, w: c.words }))) || stats.wordHeight;

  // frames: every body candidate inside a frame joins one block
  const frames = options.frames ?? [];
  const merged: Cand[] = [];
  const used = new Set<Cand>();
  for (const f of frames) {
    const inside = kept.filter(c => !used.has(c) && c.type !== 'figure' && c.box.x >= f.box.x - 3 && right(c.box) <= right(f.box) + 3 && c.box.y >= f.box.y - 3 && bottom(c.box) <= bottom(f.box) + 3);
    if (inside.length < 1) continue;
    inside.forEach(c => used.add(c));
    const ws = inside.flatMap(c => c.lines.flatMap(l => l.words));
    const lines = makeLines(ws);
    // a frame of a few lines of body-size text is a call-out; bigger or display type is an ad
    const small = inside.reduce((s, c) => s + c.words, 0) < 60 && Math.max(...inside.map(c => c.h)) < bodyHeight * 1.4;
    merged.push({ raw: { segments: [], box: f.box, h: median(inside.map(c => c.h)) }, lines, box: unionBox(inside.map(c => c.box)), type: small && kind !== 'newspaper' ? 'callout' : 'ad', words: ws.length, text: textOf(lines), h: median(inside.map(c => c.h)) });
  }
  const finalCands = [...kept.filter(c => !used.has(c)), ...merged];

  if (kind === 'newspaper') splitCenteredHeads(finalCands, bodyHeight);

  classify(finalCands, { page, bodyHeight, kind, allowMasthead: options.allowMasthead ?? (kind === 'newspaper' || kind === 'auto' ? page.pageNumber === 1 : false), banners });

  demoteFragments(finalCands, bodyHeight);
  if (kind === 'newspaper' && options.columnGrid) {
    const grid = detectNewspaperColumns(undefined, textWords, page.width, page.height, { ruleXs: vRules.filter(r => r.box.h >= page.height * 0.12).map(r => r.box.x + r.box.w / 2) });
    if (grid) mergeByColumnGrid(finalCands, grid, bodyHeight, options.rules ?? [], makeLines);
  }
  mergeColumnStacks(finalCands, bodyHeight, options.rules ?? []);
  if (kind === 'newspaper' || kind === 'auto') groupDisplayAds(finalCands, bodyHeight, page.width * page.height, makeLines);

  const blocks: Block[] = finalCands.filter(c => c.words >= 0).map(c => ({ type: c.type, box: roundBox(c.box), lines: c.lines, readingIndex: 0 }));
  const sortedBlocks = orderBlocks(blocks, bodyHeight, page.height, kind);
  return { blocks: sortedBlocks, bodyHeight, droppedWords };
}

/**
 * Short lines set in the middle of a justified column (the kickers and sub-heads of wire items) are headlines:
 * the block is cut around them. A paragraph's last line sits at the left edge, so it never counts.
 */
function splitCenteredHeads(cands: Cand[], bodyHeight: number): void {
  const out: Cand[] = [];
  for (const c of cands) {
    if (c.type !== 'body' || c.lines.length < 5 || c.words < 30) { out.push(c); continue; }
    const bw = c.box.w;
    const isCentered = (l: Line, i: number): boolean => {
      if (l.words.length < 2 || l.box.w > bw * 0.92 || l.box.w < bw * 0.25) return false;
      const lm = l.box.x - c.box.x;
      const rm = right(c.box) - right(l.box);
      if (lm < bw * 0.05 || rm < bw * 0.05 || Math.abs(lm - rm) > bw * 0.1) return false;
      // the line above runs to the right edge (not the end of a paragraph), unless this is the first line
      if (i > 0 && right(c.lines[i - 1].box) < right(c.box) - bw * 0.08 && c.lines[i - 1].box.w < bw * 0.7) return false;
      return !/[a-z][,;]$/.test(l.text.trim());
    };
    const flags = c.lines.map(isCentered);
    if (!flags.some(Boolean)) { out.push(c); continue; }
    let start = 0;
    const emit = (from: number, to: number, type: RegionType) => {
      if (to <= from) return;
      const lines = c.lines.slice(from, to);
      const ws = lines.flatMap(l => l.words);
      out.push({ raw: c.raw, lines, box: unionBox(lines.map(l => l.box)), type, words: ws.length, text: textOf(lines), h: c.h });
    };
    for (let i = 0; i < c.lines.length; i++) {
      if (!flags[i]) continue;
      let j = i;
      while (j + 1 < c.lines.length && flags[j + 1]) j++;
      emit(start, i, 'body');
      emit(i, j + 1, 'headline');
      start = j + 1;
      i = j;
    }
    emit(start, c.lines.length, 'body');
  }
  cands.splice(0, cands.length, ...out);
  void bodyHeight;
}

/**
 * Column grid of the page from its clean, tall text blocks; returns thin vertical boxes at the gutters that
 * cut through wide blocks of running text (lines that straddle two columns).
 */
function gutterCuts(raw: RawBlock[], wordHeight: number): Box[] {
  const pure = raw.filter(b => b.segments.length >= 8);
  if (pure.length < 3) return [];
  const widths = pure.map(b => b.box.w).sort((a, b) => a - b);
  const colW = widths[widths.length >> 1];
  const cols = pure.filter(b => Math.abs(b.box.w - colW) <= colW * 0.25).sort((a, b) => a.box.x - b.box.x);
  // one interval per column: group by left edge
  const intervals: { x0: number; x1: number }[] = [];
  for (const b of cols) {
    const last = intervals[intervals.length - 1];
    if (last && Math.abs(b.box.x - last.x0) <= colW * 0.15) { last.x0 = Math.min(last.x0, b.box.x); last.x1 = Math.max(last.x1, right(b.box)); } else intervals.push({ x0: b.box.x, x1: right(b.box) });
  }
  if (intervals.length < 2) return [];
  const gutters: number[] = [];
  for (let i = 0; i + 1 < intervals.length; i++) {
    const gap = intervals[i + 1].x0 - intervals[i].x1;
    if (gap < colW * 0.5) gutters.push((intervals[i].x1 + intervals[i + 1].x0) / 2);
  }
  const cuts: Box[] = [];
  for (const b of raw) {
    // a block of mostly wide lines is a wide item (an ad, a spanning story), not stray column lines
    const wide = b.segments.filter(sg => sg.box.w >= colW * 1.4).length;
    if (wide > Math.max(1, b.segments.length * 0.2)) continue;
    for (const sg of b.segments) {
      // body-size type on a line wider than a column and crossing a gutter: two column lines were read as one
      if (sg.box.w < colW * 1.4 || sg.h > wordHeight * 1.5 || sg.words.length < 6) continue;
      for (const g of gutters) {
        if (g - sg.box.x < colW * 0.3 || right(sg.box) - g < colW * 0.3) continue;
        cuts.push({ x: g - 0.5, y: sg.box.y - 1, w: 1, h: sg.box.h + 2 });
      }
    }
  }
  return cuts;
}

/**
 * A short piece of type that lies inside a text column and is not clearly bigger
 * than the text is a stray fragment (OCR split a line), not a headline.
 */
/** More than half of the lines open with a bullet mark. */
function isBulletList(c: Cand): boolean {
  return c.lines.filter(l => /^[\u2022\u25aa\u25e6\u2023\u25cf\u25cb\u25a0\u25a1\u2043\u2219]/.test(l.text.trim())).length > c.lines.length / 2;
}

function demoteFragments(cands: Cand[], bodyHeight: number): void {
  const regular = cands.filter(c => c.type === 'body' && c.lines.length >= 6 && c.words >= 25 && c.h / bodyHeight >= 0.75 && c.h / bodyHeight <= 1.3);
  if (regular.length < 2) return;
  for (const c of cands) {
    if (c.type !== 'headline') continue;
    const ratio = c.h / bodyHeight;
    const clearlyBig = ratio >= (c.words <= 2 ? 2.2 : 1.7);
    if (clearlyBig) continue;
    // a heading directly above a bulleted list heads that list; it is not a fragment of another column
    if (cands.some(r => r !== c && r.type === 'body' && isBulletList(r) && r.box.y >= c.box.y + c.box.h * 0.5 && r.box.y - bottom(c.box) <= bodyHeight * 2 && xOverlap(r.box, c.box) >= 0.5 * c.box.w)) continue;
    const host = regular.find(r => xOverlap(r.box, c.box) >= 0.8 * c.box.w && c.box.w < r.box.w * 0.65 && c.box.y > r.box.y - bodyHeight * 8 && bottom(c.box) < bottom(r.box) + bodyHeight * 8);
    if (host) c.type = 'body';
  }
}

/**
 * Newspaper column grid: the body pieces inside one printed column that follow each other down the page, with no headline, ad,
 * table or ruling line between them, are one block of running text.
 */
function mergeByColumnGrid(cands: Cand[], grid: NewspaperColumns, bodyHeight: number, rules: readonly Rule[], makeLines: (ws: Word[]) => Line[]): void {
  const hRules = rules.filter(r => r.orientation === 'h');
  const edges = [-Infinity, ...grid.gutters, Infinity];
  for (let i = 0; i + 1 < edges.length; i++) {
    const x0 = edges[i], x1 = edges[i + 1];
    const width = Number.isFinite(x0) && Number.isFinite(x1) ? x1 - x0 : grid.period;
    const inCol = (c: Cand) => { const cx = c.box.x + c.box.w / 2; return cx >= x0 && cx < x1 && c.box.w <= width * 1.1; };
    const column = cands.filter(c => c.words >= 0 && inCol(c)).sort((a, b) => a.box.y - b.box.y);
    // a short line or two set in the middle of the column is a sub-head, whatever the OCR made of its size
    for (const c of column) {
      if (c.type !== 'body' || c.lines.length > 2 || c.words < 2 || c.words > 14) continue;
      const mid = c.box.x + c.box.w / 2, colMid = (Number.isFinite(x0) ? x0 : mid - width / 2) + width / 2;
      if (c.box.w >= width * 0.3 && c.box.w <= width * 0.92 && Math.abs(mid - colMid) <= width * 0.1 && c.lines.every(l => l.words.length >= 2)) c.type = 'headline';
    }
    const others = column.filter(c => c.type !== 'body');
    const body = column.filter(c => c.type === 'body');
    let group: Cand | undefined;
    for (const c of body) {
      if (!group) { group = c; continue; }
      const gap = c.box.y - bottom(group.box);
      const brokenBy = others.some(o => o.box.y + o.box.h / 2 > group!.box.y + group!.box.h * 0.5 && o.box.y < c.box.y + c.box.h * 0.5 && o.box.y + o.box.h / 2 > bottom(group!.box) - bodyHeight && o.box.y < c.box.y + bodyHeight * 0.5);
      const ruled = hRules.some(r => r.box.y + r.box.h / 2 > bottom(group!.box) - bodyHeight && r.box.y + r.box.h / 2 < c.box.y + bodyHeight && xOverlap(r.box, c.box) >= 0.5 * Math.min(r.box.w, c.box.w));
      if (gap > bodyHeight * 2.2 || brokenBy || ruled) { group = c; continue; }
      const ws = [...group.lines.flatMap(l => l.words), ...c.lines.flatMap(l => l.words)];
      group.lines = makeLines(ws);
      group.words = ws.length;
      group.text = textOf(group.lines);
      group.box = unionBox([group.box, c.box]);
      group.h = median([group.h, c.h]);
      c.words = -1;
    }
  }
  for (let i = cands.length - 1; i >= 0; i--) if (cands[i].words < 0 && cands[i].type === 'body') cands.splice(i, 1);
}

/**
 * Running text that OCR (or a type-size wobble) cut into stacked pieces within
 * one column is one text block again: same column edges, a gap of no more than
 * about a line, no rule between. Headlines, ads and the rest stay separate.
 */
function mergeColumnStacks(cands: Cand[], bodyHeight: number, rules: readonly Rule[]): void {
  const hRules = rules.filter(r => r.orientation === 'h');
  const isText = (c: Cand) => c.type === 'body' && c.words >= 0;
  const list = cands.filter(isText).sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
  const tol = bodyHeight * 2.5;
  for (const b of list) {
    if (b.words < 0) continue;
    let best: Cand | undefined;
    let bestScore = Infinity;
    for (const a of list) {
      if (a === b || a.words < 0 || a.box.y > b.box.y) continue;
      const gap = b.box.y - bottom(a.box);
      if (gap > bodyHeight * 1.8 || gap < -bodyHeight * 0.8) continue;
      const ov = xOverlap(a.box, b.box);
      if (ov < 0.7 * Math.min(a.box.w, b.box.w)) continue;
      const left = Math.abs(a.box.x - b.box.x) <= tol;
      const rightEdge = Math.abs(right(a.box) - right(b.box)) <= tol;
      if (!left && !rightEdge) continue;
      if (a.box.w > b.box.w * 1.5 + tol || b.box.w > a.box.w * 1.5 + tol) continue;
      const yMid = (bottom(a.box) + b.box.y) / 2;
      if (hRules.some(r => Math.abs(r.box.y + r.box.h / 2 - yMid) < bodyHeight * 1.2 && xOverlap(r.box, b.box) >= 0.5 * Math.min(r.box.w, b.box.w))) continue;
      const score = Math.abs(gap) + Math.abs(a.box.x - b.box.x) * 0.1;
      if (score < bestScore) { bestScore = score; best = a; }
    }
    if (!best) continue;
    const ws = [...best.lines.flatMap(l => l.words), ...b.lines.flatMap(l => l.words)];
    best.lines = groupLines(ws);
    best.words = ws.length;
    best.text = textOf(best.lines);
    best.box = unionBox([best.box, b.box]);
    best.h = median([best.h, b.h]);
    b.words = -1;
  }
  for (let i = cands.length - 1; i >= 0; i--) if (cands[i].words < 0 && cands[i].type === 'body') cands.splice(i, 1);
}

/**
 * Display advertising: clusters of display-type pieces (big, scattered lines)
 * that sit away from the running text columns become one 'ad' block each.
 * Headlines stuck to the top of a text column are left alone.
 */
function overlapBox(a: Box, b: Box): Box {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  return { x, y, w: Math.max(0, Math.min(right(a), right(b)) - x), h: Math.max(0, Math.min(bottom(a), bottom(b)) - y) };
}

function areaOf(b: Box): number {
  return b.w * b.h;
}

function groupDisplayAds(cands: Cand[], bodyHeight: number, pageArea: number, makeLines: (ws: Word[]) => Line[]): void {
  const isRegular = (c: Cand) => c.type === 'body' && c.lines.length >= 6 && c.words >= 25 && c.h / bodyHeight >= 0.75 && c.h / bodyHeight <= 1.3;
  const regular = cands.filter(isRegular);
  const candidates = cands.filter(c => (c.type === 'headline' || c.type === 'body' || c.type === 'ad') && !isRegular(c));
  const attached = (c: Cand) => regular.some(r => xOverlap(r.box, c.box) >= 0.5 * Math.min(r.box.w, c.box.w)
    && ((r.box.y >= bottom(c.box) - 2 && r.box.y - bottom(c.box) <= bodyHeight * 2.5) || (c.box.y >= bottom(r.box) - 2 && c.box.y - bottom(r.box) <= bodyHeight * 1.2)));
  const free = candidates.filter(c => !attached(c));
  if (free.length < 4) return;
  const margin = bodyHeight * 4;
  const parent = free.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < free.length; i++) {
    for (let j = i + 1; j < free.length; j++) {
      const a = free[i].box;
      const b = free[j].box;
      const near = a.x - margin <= right(b) && b.x - margin <= right(a) && a.y - margin <= bottom(b) && b.y - margin <= bottom(a);
      if (near) parent[find(i)] = find(j);
    }
  }
  const groups = new Map<number, Cand[]>();
  free.forEach((c, i) => { const r = find(i); const g = groups.get(r); if (g) g.push(c); else groups.set(r, [c]); });
  for (const group of groups.values()) {
    if (group.length < 4) continue;
    // a stray line of a neighbouring column (it overlaps that column's text block) is not part of the ad
    const g = group.filter(c => !regular.some(r => areaOf(overlapBox(r.box, c.box)) >= 0.3 * c.box.w * c.box.h));
    if (g.length < 4) continue;
    const box = unionBox(g.map(c => c.box));
    if (box.w * box.h < pageArea * 0.012) continue;
    // a deck of headlines right above a text column belongs to that column's story
    if (headsColumn({ box } as Cand, cands, bodyHeight)) { for (const c of g) if (c.type === 'body' || c.type === 'ad') c.type = 'headline'; continue; }
    // running text inside the cluster's box means it is not a free-standing ad
    const inside = regular.reduce((sum, r) => sum + Math.max(0, Math.min(right(r.box), right(box)) - Math.max(r.box.x, box.x)) * Math.max(0, Math.min(bottom(r.box), bottom(box)) - Math.max(r.box.y, box.y)), 0);
    if (inside > box.w * box.h * 0.12) continue;
    const ws = g.flatMap(c => c.lines.flatMap(l => l.words));
    const lines = makeLines(ws);
    const first = g[0];
    first.type = 'ad';
    first.box = box;
    first.lines = lines;
    first.words = ws.length;
    first.text = textOf(lines);
    first.h = median(g.map(c => c.h));
    for (const o of g.slice(1)) o.words = -1;
  }
}

/** A short, narrow OCR token lying on a vertical ruled line: the rule itself, not text. */
function isRuleFragment(w: Word, vRules: readonly Rule[]): boolean {
  if (w.text.length > 3 || w.box.w > w.box.h * 0.9) return false;
  const cx0 = w.box.x + w.box.w / 2;
  const cy0 = w.box.y + w.box.h / 2;
  return vRules.some(r => cx0 >= r.box.x - 2 && cx0 <= right(r.box) + 2 && cy0 >= r.box.y - 2 && cy0 <= bottom(r.box) + 2);
}

/** A mark with no letters, or one stray letter: scanner dirt, not text. A number may be a page number, so it stays. */
function isSpeck(text: string): boolean {
  const core = text.replace(/[^A-Za-z0-9]/g, '');
  if (core.length === 0) return true;
  return core.length === 1 && !/\d/.test(core);
}

/** Small stray pieces lying inside (or hugging) a bigger text block are part of it. */
function absorbFragments(cands: Cand[], wordHeight: number): void {
  const big = cands.filter(c => c.type === 'body' && (c.lines.length >= 4 || c.words >= 20));
  for (let i = cands.length - 1; i >= 0; i--) {
    const s = cands[i];
    if (s.type !== 'body' || s.lines.length > 2 || s.words > 8) continue;
    if (big.includes(s)) continue;
    const area = Math.max(1, s.box.w * s.box.h);
    let host: Cand | undefined;
    let best = 0;
    for (const b of big) {
      // A heading that sits above the top of a text block (a title set beside the first line) is not a stray piece of it.
      if (s.box.y + s.box.h / 2 < b.box.y && s.h > b.h * 1.05) continue;
      const grown = { x: b.box.x - wordHeight, y: b.box.y - wordHeight * 0.5, w: b.box.w + wordHeight * 2, h: b.box.h + wordHeight };
      const ix = Math.max(0, Math.min(right(s.box), right(grown)) - Math.max(s.box.x, grown.x));
      const iy = Math.max(0, Math.min(bottom(s.box), bottom(grown)) - Math.max(s.box.y, grown.y));
      const frac = (ix * iy) / area;
      if (frac > best) { best = frac; host = b; }
    }
    if (host && best >= 0.6) {
      const ws = [...host.lines.flatMap(l => l.words), ...s.lines.flatMap(l => l.words)];
      host.lines = groupLines(ws);
      host.words = ws.length;
      host.text = textOf(host.lines);
      host.box = unionBox([host.box, s.box]);
      cands.splice(i, 1);
    }
  }
}

function orderBlocks(blocks: Block[], bodyHeight: number, pageHeight: number, kind: PageKind = 'auto'): Block[] {
  const front = blocks.filter(b => b.type === 'masthead' || b.type === 'header');
  const back = blocks.filter(b => b.type === 'footer' || b.type === 'pageNumber');
  const mid = blocks.filter(b => !front.includes(b) && !back.includes(b));
  const flow = mid.filter(b => b.type !== 'footnote');
  const notes = mid.filter(b => b.type === 'footnote');
  const order = (list: Block[]) => readingOrder(list.map(b => b.box), { bodyHeight, rowRuns: kind !== 'newspaper' }).map(i => list[i]);
  const byY = (list: Block[]) => [...list].sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
  const ordered = [...byY(front), ...order(flow), ...order(notes), ...byY(back)];
  void pageHeight;
  ordered.forEach((b, i) => { b.readingIndex = i; });
  return ordered;
}

interface ClassifyCtx {
  page: Pick<PageAnalysis, 'pageNumber' | 'width' | 'height'>;
  bodyHeight: number;
  kind: PageKind;
  allowMasthead: boolean;
  /** Full-width strips with text laid over them (title banners). */
  banners: Box[];
}

/** A block that sits on a title banner is the page's title, not a running head. */
function overBanner(c: Cand, ctx: ClassifyCtx): boolean {
  return ctx.banners.some(r => intersectionArea(c.box, r) >= 0.5 * c.box.w * c.box.h);
}
function intersectionArea(a: Box, b: Box): number {
  return Math.max(0, Math.min(right(a), right(b)) - Math.max(a.x, b.x)) * Math.max(0, Math.min(bottom(a), bottom(b)) - Math.max(a.y, b.y));
}

/** Typical width of a column of running text: word-weighted median of the wide, tall body blocks. */
function columnWidth(cands: Cand[]): number {
  const cols = cands.filter(c => c.type === 'body' && c.lines.length >= 6 && c.words >= 40);
  return weightedMedian(cols.map(c => ({ v: c.box.w, w: c.words })));
}

function classify(cands: Cand[], ctx: ClassifyCtx): void {
  const { page, bodyHeight } = ctx;
  const topZone = page.height * 0.075;
  const bottomZone = page.height * 0.925;
  let mastheadTaken = false;
  const colWidth = columnWidth(cands);

  // masthead: the biggest type in the top quarter of the first page
  if (ctx.allowMasthead) {
    const top = cands
      .filter(c => c.type === 'body' && c.box.y < page.height * 0.14 && c.h >= bodyHeight * 1.9 && c.box.w >= page.width * 0.2 && c.words <= 12)
      .sort((a, b) => a.box.y - b.box.y || b.h * b.box.w - a.h * a.box.w)[0];
    if (top) {
      top.type = 'masthead';
      mastheadTaken = true;
      // the rest of the title, broken into pieces by OCR, belongs to it
      for (const o of cands) {
        if (o === top || o.type !== 'body') continue;
        const ov = Math.min(bottom(o.box), bottom(top.box)) - Math.max(o.box.y, top.box.y);
        if (o.h >= top.h * 0.6 && ov >= 0.5 * Math.min(o.box.h, top.box.h) && o.words <= 8) {
          const ws = [...top.lines.flatMap(l => l.words), ...o.lines.flatMap(l => l.words)];
          top.lines = groupLines(ws);
          top.box = unionBox([top.box, o.box]);
          top.words = ws.length;
          top.text = textOf(top.lines);
          o.type = 'pageNumber';
          o.words = -1; // marks "merged away", removed below
        }
      }
    }
  }
  void mastheadTaken;

  for (const c of cands) {
    if (c.type !== 'body') continue;
    const compact = c.text.trim();
    const nLines = c.lines.length;
    const ratio = c.h / bodyHeight;
    const midX = c.box.x + c.box.w / 2;
    const centered = Math.abs(midX - page.width / 2) < page.width * 0.12;

    // text laid over a title banner is the page's title
    if (nLines <= 2 && overBanner(c, ctx) && !NUMBERISH.test(compact)) { c.type = 'headline'; continue; }
    if (nLines <= 2 && c.words <= 4 && NUMBERISH.test(compact) && (c.box.y < topZone || bottom(c.box) > bottomZone)) { c.type = 'pageNumber'; continue; }
    // a lone number on the first or last row of the page, nothing but small pieces beyond it, is a page number even when the margin is deep
    if (nLines === 1 && c.words === 1 && NUMBERISH.test(compact) && c.box.h < bodyHeight * 2 && isEdgeRow(c, cands, page.height, bodyHeight)) { c.type = 'pageNumber'; continue; }
    // a running head stands alone on its row; lines that start the columns beside it are text, and a head has a gap below it
    if (c.box.y < topZone && nLines <= (ctx.kind === 'newspaper' ? 1 : 2) && ratio < 1.6 && !overBanner(c, ctx) && c.box.h < bodyHeight * 4 && !isFirstBig(c, ctx) && !isRunningProse(compact) && (ctx.kind !== 'newspaper' || (!hasRowNeighbour(c, cands, bodyHeight) && !textRightBelow(c, cands, bodyHeight)))) { c.type = 'header'; continue; }
    if (ctx.kind !== 'newspaper' && bottom(c.box) > bottomZone && nLines <= 2 && ratio < 1.4 && c.box.h < bodyHeight * 4 && !hasBodyAbove(c, cands, bodyHeight)) { c.type = 'footer'; continue; }
    if (CAPTION.test(compact) && nLines <= 7) { c.type = 'caption'; continue; }
    if (CALLOUT.test(compact) && nLines <= 10) { c.type = 'callout'; continue; }
    // a piece that opens in lower case or stops on a comma is the tail of a sentence (a wrapped line of verse), not a headline
    const lead = compact.replace(/^[^A-Za-z0-9]+/, '');
    const tail = /^[a-z]/.test(lead) || /[,;]["\u201d\u2019']*$/.test(compact) || /\b(?:the|a|an|of|and|or|to|in|on|with|that|for|by|as|at|from|his|her|their|our|my|your)$/i.test(compact);
    if (ratio >= 1.35 && nLines <= 6 && c.words <= 40 && (c.words >= 3 || ratio >= 1.7) && !(tail && ratio < 1.7)) { c.type = 'headline'; continue; }
    // small type at the foot of the page that opens with a note marker
    if (bottom(c.box) > page.height * 0.6 && ratio <= 0.92 && /^[*†‡§]|^\d{1,2}[\s.)]/.test(compact) && ctx.kind !== 'newspaper') { c.type = 'footnote'; continue; }
    // books: a short block at the foot that opens with a note number is a note even when OCR heights make it look full size
    if (ctx.kind === 'book' && bottom(c.box) > page.height * 0.7 && ratio <= 1.08 && nLines <= 4 && /^\d{1,2}[\s.)]\s*[A-Z(]/.test(compact) && !hasBodyBelow(c, cands)) { c.type = 'footnote'; continue; }
    // note number glued to the first word by OCR ("1S. John xiv. 30")
    if (bottom(c.box) > page.height * 0.6 && ratio <= 0.97 && /^\d{1,2}\s?[A-Z(]/.test(compact) && nLines <= 6 && ctx.kind !== 'newspaper') { c.type = 'footnote'; continue; }
    // two justified lines that fill the column are the cut-off start of a paragraph, not a heading
    const fillsColumn = colWidth > 0 && c.lines.length >= 1 && c.lines.every(l => l.box.w >= colWidth * 0.9) && !isAllCaps(compact);
    // section heading in running text: short, no full stop, set apart
    if (!fillsColumn && nLines <= 2 && c.words <= 14 && !/[.,;:]$/.test(compact.replace(/\s+$/, '')) && (isAllCaps(compact) || /^(\d+(\.\d+)*\.?|[IVXLC]+\.|[A-Z]\.)\s+[A-Z]/.test(compact) || (ratio >= 1.12 && centered && !tail))) {
      c.type = 'headline';
      continue;
    }
    if (ratio >= 1.2 && nLines <= 3 && c.words >= 3 && c.words <= 16 && !tail && !/[a-z]{3,}[,;]\s/.test(compact)) { c.type = 'headline'; continue; }
    // classified runs and display ads
    if (ctx.kind === 'newspaper' || ctx.kind === 'auto') {
      const hits = (compact.match(CLASSIFIED_WORD) ?? []).length;
      if (c.words >= 12 && hits >= 3 && ratio <= 1.0) { c.type = 'classified'; continue; }
      if (nLines >= 3 && isDisplayAd(c, bodyHeight)) { c.type = headsColumn(c, cands, bodyHeight) ? 'headline' : 'ad'; continue; }
    }
  }

  // footnotes: the first small block set off below the text, then everything of note size under it (wrapped notes, notes without a marker)
  if (ctx.kind !== 'newspaper') {
    let notes = cands.filter(c => c.type === 'footnote');
    if (ctx.kind === 'book' || ctx.kind === 'auto') {
      const text = cands.filter(c => c.type === 'body' && c.words >= 3).sort((a, b) => a.box.y - b.box.y);
      for (let i = 1; i < text.length; i++) {
        const c = text[i];
        if (c.box.y < page.height * 0.6 || c.lines.length > 6 || c.h / bodyHeight > 0.9) continue;
        const above = text.filter(o => o !== c && bottom(o.box) <= c.box.y + bodyHeight * 0.3 && xOverlap(o.box, c.box) > 0.3 * Math.min(o.box.w, c.box.w));
        if (!above.length) continue;
        const gap = c.box.y - Math.max(...above.map(o => bottom(o.box)));
        if (gap < bodyHeight * 1.2) continue;
        c.type = 'footnote';
        notes = [...notes, c];
        break;
      }
    }
    if (notes.length) {
      const top = Math.min(...notes.map(c => c.box.y));
      const span = unionBox(notes.map(n => n.box));
      const flowText = cands.filter(c => c.type === 'body' && c.lines.length >= 3 && c.box.y < top);
      const textSpan = flowText.length ? unionBox(flowText.map(c => c.box)) : undefined;
      for (const c of cands) {
        if (c.type !== 'body' || c.box.y < top - bodyHeight * 0.3 || c.h / bodyHeight > 1.15 || c.lines.length > 6) continue;
        // notes sit side by side on one row: a small block beside a note, inside the text's own width, is a note too
        if (xOverlap(c.box, span) <= 0 && !(textSpan && c.box.x >= textSpan.x - bodyHeight && right(c.box) <= right(textSpan) + bodyHeight && c.box.y >= top - bodyHeight * 0.3 && c.words <= 40)) continue;
        c.type = 'footnote';
      }
    }
  }

  // headings of classified columns pull the next block with them
  const bodies = cands.filter(c => c.type === 'body' || c.type === 'headline');
  for (const c of bodies) {
    if (c.type !== 'headline' || !CLASSIFIED_HEAD.test(c.text)) continue;
    const below = cands
      .filter(o => o.type === 'body' && o.box.y >= bottom(c.box) - 2 && xOverlap(o.box, c.box) > 0.5 * Math.min(o.box.w, c.box.w))
      .sort((a, b) => a.box.y - b.box.y)[0];
    if (below && below.box.y - bottom(c.box) < bodyHeight * 3) below.type = 'classified';
  }
}

/** True when running-text blocks lie below `c`. */
function hasBodyBelow(c: Cand, cands: Cand[]): boolean {
  return cands.some(o => o !== c && o.type === 'body' && o.lines.length >= 3 && o.box.y >= bottom(c.box) - 2);
}

/** True when another real piece of text (three words or more) shares the rows of `c`. */
/** A running head is a short title or number; lines that open in lower case, or run to nine words or more, are text (the top of a continued step or paragraph). */
function isRunningProse(text: string): boolean {
  const lead = text.replace(/^[^A-Za-z0-9]+/, '');
  if (/^[a-z]/.test(lead)) return true;
  return text.split(/\s+/).filter(w => /\p{L}{2,}/u.test(w)).length >= 9;
}

function hasRowNeighbour(c: Cand, cands: Cand[], bodyHeight: number): boolean {
  return cands.some(o => o !== c && o.words >= 3 && o.type === 'body' && o.box.h < bodyHeight * 12
    && Math.min(bottom(o.box), bottom(c.box)) - Math.max(o.box.y, c.box.y) >= 0.5 * Math.min(o.box.h, c.box.h)
    && (right(o.box) < c.box.x - bodyHeight || o.box.x > right(c.box) + bodyHeight));
}

/** True when text of the same size sits directly under `c` in its column (so `c` is the first line of that text). */
function textRightBelow(c: Cand, cands: Cand[], bodyHeight: number): boolean {
  return cands.some(o => o !== c && o.words >= 6 && o.type === 'body' && o.box.y >= bottom(c.box) - 1 && o.box.y - bottom(c.box) < bodyHeight * 1.1
    && xOverlap(o.box, c.box) >= 0.5 * Math.min(o.box.w, c.box.w));
}

/** A display block directly above a column of running text is that column's headline. */
function headsColumn(c: Cand, cands: Cand[], bodyHeight: number): boolean {
  return cands.some(o => o !== c && o.type === 'body' && o.lines.length >= 6 && o.words >= 25 && o.h / bodyHeight >= 0.75 && o.h / bodyHeight <= 1.3
    && o.box.y >= bottom(c.box) - bodyHeight && o.box.y - bottom(c.box) <= bodyHeight * 4
    && xOverlap(o.box, c.box) >= 0.7 * c.box.w);
}

/** True when only small pieces (a few words, one line) lie between `c` and the top or the bottom of the page. */
function isEdgeRow(c: Cand, cands: Cand[], pageHeight: number, bodyHeight: number): boolean {
  const small = (o: Cand) => o.lines.length <= 2 && o.words <= 8;
  const above = cands.filter(o => o !== c && o.words >= 0 && bottom(o.box) <= c.box.y + bodyHeight * 0.5 && !small(o));
  const below = cands.filter(o => o !== c && o.words >= 0 && o.box.y >= bottom(c.box) - bodyHeight * 0.5 && !small(o));
  if (c.box.y < pageHeight * 0.22 && above.length === 0) return true;
  if (bottom(c.box) > pageHeight * 0.78 && below.length === 0) return true;
  return false;
}

/** True when a running-text block sits right above `c` in the same column (so `c` is not a stand-alone footer). */
function hasBodyAbove(c: Cand, cands: Cand[], bodyHeight: number): boolean {
  return cands.some(o => o !== c && o.type === 'body' && o.lines.length >= 3 && bottom(o.box) <= c.box.y + 2 && c.box.y - bottom(o.box) < bodyHeight * 1.6 && xOverlap(o.box, c.box) > 0.5 * Math.min(o.box.w, c.box.w));
}

function isFirstBig(c: Cand, ctx: ClassifyCtx): boolean {
  return ctx.allowMasthead && c.h >= ctx.bodyHeight * 1.9;
}

/** Display ads: lines of mixed type size, centred or ragged both sides. */
function isDisplayAd(c: Cand, bodyHeight: number): boolean {
  const hs = c.lines.map(l => median(l.words.map(w => w.box.h)));
  const big = Math.max(...hs) / Math.max(1, Math.min(...hs));
  const mid = c.box.x + c.box.w / 2;
  const centeredLines = c.lines.filter(l => Math.abs(l.box.x + l.box.w / 2 - mid) < c.box.w * 0.08).length;
  const lefts = c.lines.map(l => l.box.x - c.box.x);
  const raggedLeft = median(lefts.map(Math.abs)) > c.box.w * 0.05;
  return (big >= 1.7 && c.h >= bodyHeight * 1.1) || (centeredLines >= c.lines.length * 0.8 && raggedLeft && c.lines.length >= 3);
}
