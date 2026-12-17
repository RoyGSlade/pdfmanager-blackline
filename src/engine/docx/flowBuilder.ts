/**
 * Page words -> a flow document (headings, paragraphs, quotes, footnotes,
 * tables, figures, equations) for the DOCX and Markdown writers.
 */
import { mathDensity, hasMathSymbols, hasUnmappedGlyphs, toLatex, toUnicodeScript } from './math';
import { detectTables } from './tables';
import { attachAccents, layoutMath, type LaidToken, type MathOptions } from './mathLayout';
import type { Box, Word } from '../doc/model';
import { unionBox } from '../doc/model';
import { detectFurniture } from '../outline/furniture';
import { buildLines, capsRatio, findGutter, median, normKey, styleOf, type StructLine } from '../outline/lines';
import type { HeadingCandidate, StructurePage } from '../outline/types';
import type { FlowBlock, FlowDoc, Footnote, Run } from './flow';

export interface FlowOptions {
  title?: string;
  headings: readonly HeadingCandidate[];
  /** Figure boxes found on scanned pages (page number -> boxes, page points). Born-digital pictures come from the pages themselves. */
  scanFigures?: ReadonlyMap<number, Box[]>;
  /**
   * Scanned text only: write a unit exponent the reader dropped back ("0.008 m3/s" is m³/s, "m™3" is m^3). Off by default: it
   * is a guess about OCR mistakes, fitted on a few files, and waits for an independent check before it ships on.
   */
  repairScanUnits?: boolean;
  /** Equation spacing after a bracket with a superscript; off by default (see MathOptions). */
  bracketScriptSpace?: boolean;
}

type Item = { kind: 'line'; line: StructLine; col: 0 | 1 | 2 } | { kind: 'image'; box: Box; col: 0 | 1 | 2 };

const TERMINAL = /[.!?:;"”'’)\]]$/;
const CAPTION = /^(fig(?:ure)?s?\.?|table|plate)\s*([ivxlc]+|\d+[a-z]?)\s*[.:\-—–]?(?:\s|$)/i;
const TAG = /^\(\s*\d{1,3}[a-z]?\s*\)$/;
const NOTE_MARK = /^([*†‡§¶]|\d{1,2}(?=\s?[.)]?\s))\s?[.)]?\s*/u;

/** Builds the flow of the whole document (pages in order). */
export function buildFlow(inputPages: readonly StructurePage[], options: FlowOptions): FlowDoc {
  const mopts: MathOptions = { bracketScriptSpace: !!options.bracketScriptSpace };
  const pages = inputPages.map(attachAccents);
  const pageLines = pages.map(p => buildLines(p));
  const furniture = detectFurniture(pages, pageLines);
  const bodyPer = pageLines.map((ls, i) => median(ls.filter(l => l.words.length >= 5 && !furniture.skip[i].has(l)).map(l => l.height)));
  const docBody = median(bodyPer.filter(b => b > 0));
  const blocks: FlowBlock[] = [];
  const footnotes: Footnote[] = [];
  let noteId = 1;
  const usedEq = new Set<number>();
  let prevLevel = 0;

  pages.forEach((page, pi) => {
    const ls = pageLines[pi].filter(l => !furniture.skip[pi].has(l));
    if (!ls.length && !(page.imageBoxes?.length)) return;
    const body = page.kind === 'digital' ? (docBody || bodyPer[pi]) : (bodyPer[pi] || docBody || median(ls.map(l => l.height)));
    const long = ls.filter(l => l.words.length >= 5);
    const blockL = long.length ? median(long.map(l => l.box.x)) : page.width * 0.12;
    const blockR = long.length ? median(long.map(l => l.box.x + l.box.w)) : page.width * 0.88;
    const heads = options.headings.filter(h => h.page === page.pageNumber);
    const headFor = (l: StructLine) => heads.find(h => {
      const cy = l.box.y + l.box.h / 2;
      return cy >= h.box.y - 2 && cy <= h.box.y + h.box.h + 2 && l.box.x + l.box.w / 2 >= h.box.x - 4 && l.box.x <= h.box.x + h.box.w + 4;
    });

    // Footnotes: marked, smaller lines in the bottom third.
    const noteLines = new Set<StructLine>();
    const pageNotes: Array<{ marker: string; lines: StructLine[] }> = [];
    {
      const bottom = ls.filter(l => l.box.y > page.height * 0.62).sort((a, b) => a.box.y - b.box.y);
      const small = (l: StructLine) => body > 0 && l.height <= body * 0.93 && !headFor(l);
      let start = bottom.findIndex(l => small(l) && NOTE_MARK.test(l.text) && l.words.length >= 2);
      if (start >= 0) {
        let current: { marker: string; lines: StructLine[] } | undefined;
        for (let i = start; i < bottom.length; i++) {
          const l = bottom[i];
          if (!small(l)) break;
          const m = NOTE_MARK.exec(l.text);
          if (m && (i === start || l.box.x > blockL - 2)) { current = { marker: m[1], lines: [l] }; pageNotes.push(current); }
          else current?.lines.push(l);
          noteLines.add(l);
        }
      }
    }

    const candidatesRaw = ls.filter(l => !noteLines.has(l));
    const gutter = findGutter(candidatesRaw, page);
    const gutterBand = gutter === undefined ? undefined : gutterBandOf(candidatesRaw, gutter);
    const candidates = gutterBand === undefined ? candidatesRaw : candidatesRaw.flatMap(l => splitAtGutter(l, gutterBand));
    const tables = detectTables(candidates).filter(t => gutter === undefined || t.box.w > page.width * 0.6);
    const tableLines = new Set(tables.flatMap(t => [...t.lines]));

    // Reading order with columns, and pictures slotted in by position.
    const pics: Box[] = [...(page.imageBoxes ?? []), ...(options.scanFigures?.get(page.pageNumber) ?? [])];
    const ordered = orderItems(candidates.filter(l => !tableLines.has(l)), pics, page, blockL, blockR);
    const { items, merged } = mergeDefinitionRows(ordered, page.width * (gutter === undefined ? 0.8 : 0.45), body);
    const tableAt = new Map<number, (typeof tables)[number]>();
    for (const t of tables) tableAt.set(Math.round(t.box.y), t);

    const pageBlocks: FlowBlock[] = [];
    const colLeft = (col: number) => {
      const same = items.filter((it): it is Extract<Item, { kind: 'line' }> => it.kind === 'line' && it.col === col && it.line.words.length >= 5).map(it => it.line.box.x);
      return same.length ? median(same) : blockL;
    };
    const colRight = (col: number) => {
      const same = items.filter((it): it is Extract<Item, { kind: 'line' }> => it.kind === 'line' && it.col === col && it.line.words.length >= 5).map(it => it.line.box.x + it.line.box.w);
      return same.length ? median(same) : blockR;
    };
    // Typical line pitch (top to top) of running text, so double-spaced pages do not break at every line.
    const pitches: number[] = [];
    for (let i = 1; i < items.length; i++) {
      const a = items[i - 1], b = items[i];
      if (a.kind === 'line' && b.kind === 'line' && a.col === b.col && a.line.words.length >= 4 && b.line.words.length >= 4) {
        const d = b.line.box.y - a.line.box.y;
        if (d > 0 && d < Math.max(a.line.height, b.line.height) * 3.2) pitches.push(d);
      }
    }
    const typicalPitch = pitches.length >= 3 ? median(pitches) : 0;
    const colL: Record<number, number> = { 0: blockL, 1: colLeft(1), 2: colLeft(2) };
    const colR: Record<number, number> = { 0: blockR, 1: colRight(1), 2: colRight(2) };
    // Decide quotes at emit time using the lines' own geometry.
    const emitParaWithQuote = (lines: StructLine[], col: number) => {
      const left = colL[col] ?? blockL;
      const rest = lines.length > 1 ? lines.slice(1) : lines;
      const indent = median(rest.map(l => l.box.x)) - left;
      const rightGap = blockR - median(lines.map(l => l.box.x + l.box.w));
      const smaller = body > 0 && median(lines.map(l => l.height)) <= body * 0.92;
      const firstIndent = lines[0].box.x - left;
      const isQuote = lines.length >= 2 && firstIndent > body * 0.9 && ((indent > body * 1.6 && rightGap > body * 0.6) || (smaller && indent > body * 0.9));
      const runs = runsFor(page, lines, false, page.kind === 'digital' ? 'inline' : false, !!options.repairScanUnits);
      if (!runs.length) return;
      const text = lines.map(l => l.text).join(' ');
      const cap = CAPTION.exec(text.trim());
      if (cap && text.length < 420) pageBlocks.push({ kind: 'caption', label: /^t/i.test(cap[1]) ? 'Table' : 'Figure', runs, page: page.pageNumber });
      else pageBlocks.push({ kind: isQuote ? 'quote' : 'paragraph', runs, page: page.pageNumber });
    };
    let cur: StructLine[] = [];
    let curCol = 0;
    const flush = () => { if (cur.length) emitParaWithQuote(cur, curCol); cur = []; };
    const usedHeads = new Set<HeadingCandidate>();
    const emittedTables = new Set<(typeof tables)[number]>();

    // Equation grouping state.
    const isMath = (l: StructLine) => {
      const t = l.text;
      if (TAG.test(t.trim())) return true;
      const words = l.words.length;
      const wordish = l.words.filter(w => /^\p{L}{3,}[.,;:]?$/u.test(w.text) && /\p{Ll}/u.test(w.text)).length;
      if (headFor(l) || words > (wordish / Math.max(1, words) < 0.2 ? 40 : 12)) return false;
      if (page.kind === 'digital') return (/[=≈≤≥≠∝]/.test(t) || (hasMathSymbols(t) && t.replace(/\s/g, '').length >= 5) || (mathDensity(t) >= 0.3 && t.replace(/\s/g, '').length >= 5)) && wordish / Math.max(1, words) < 0.5 && !hasLongProse(t);
      return /[=∑∫]/.test(t) && wordish / Math.max(1, words) < 0.34 && words <= 9 && l.confidence < 92;
    };

    // Equation regions: a math line plus everything stacked against it (numerators, denominators, limits, hats, the tag
    // that sits on the same row). Pieces are found by where they sit, not by their order in the line list.
    const regionAt = new Map<number, number[]>();
    const inRegion = new Set<number>();
    {
      const fragment = (l: StructLine) => l.words.length <= 10 && l.words.every(w => w.text.length <= 3) && !/[.!?:;]$/.test(l.text.trim()) && !headFor(l)
        && l.words.filter(w => /^\p{Ll}{2,}$/u.test(w.text)).length <= 1;
      for (let i = 0; i < items.length; i++) {
        const first = items[i];
        if (first.kind !== 'line' || inRegion.has(i) || !isMath(first.line)) continue;
        const group = [i];
        let band = first.line.box;
        const reach = Math.max(first.line.height, 6) * 0.6;
        for (let pass = 0; pass < 4; pass++) {
          let added = false;
          for (let j = 0; j < items.length && group.length < 10; j++) {
            const it = items[j];
            if (it.kind !== 'line' || it.col !== first.col || inRegion.has(j) || group.includes(j)) continue;
            const l = it.line;
            if (l.box.y + l.box.h < band.y - reach || l.box.y > band.y + band.h + reach) continue;
            if (isMath(l) || fragment(l) || endsWithTag(l)) { group.push(j); band = unionBox([band, l.box]); added = true; }
          }
          if (!added) break;
        }
        group.sort((x, y) => x - y);
        group.forEach(g => inRegion.add(g));
        regionAt.set(group[0], group);
      }
    }
    const skipItem = new Set<number>();

    for (let k = 0; k < items.length; k++) {
      const it = items[k];
      // Tables are placed where their first line would have been.
      for (const t of tables) {
        if (!emittedTables.has(t) && it.kind === 'line' ? t.box.y <= it.line.box.y : (it.kind === 'image' && !emittedTables.has(t) && t.box.y <= it.box.y)) {
          flush(); emittedTables.add(t); pageBlocks.push({ kind: 'table', rows: t.rows, page: page.pageNumber });
        }
      }
      if (it.kind === 'image') { flush(); pageBlocks.push({ kind: 'image', alt: `Figure on page ${page.pageNumber}`, page: page.pageNumber, box: it.box }); continue; }
      const line = it.line;
      if (merged.has(line)) { flush(); emitParaWithQuote([line], it.col); continue; }
      const h = headFor(line);
      if (h) {
        flush();
        if (!usedHeads.has(h)) {
          usedHeads.add(h);
          const level = Math.max(1, Math.min(h.level, prevLevel + 1));
          prevLevel = level;
          pageBlocks.push({ kind: 'heading', level, runs: [{ text: h.text }], page: page.pageNumber });
        }
        continue;
      }
      const regionIdx = regionAt.get(k);
      if (skipItem.has(k)) continue;
      if (regionIdx !== undefined) {
        const group: StructLine[] = [];
        for (const j of regionIdx) { const x = items[j]; if (x.kind === 'line') group.push(x.line); }
        const stripped = group.map(stripTag);
        const tagWord = stripped.find(x => x.tag)?.tag;
        const text = stripped.map(x => x.line.text).join(' ');
        const hasTag = group.some(l => TAG.test(l.text.trim())) || !!tagWord;
        const hasEq = /=/.test(text);
        const accept = hasTag || (page.kind === 'digital' && hasEq && group.length <= 3) || group.filter(isMath).length >= 2;
        if (accept) {
          flush();
          for (const j of regionIdx) skipItem.add(j);
          const core = stripped.map(x => x.line).filter(l => l.words.length && !TAG.test(l.text.trim()));
          const tagText = tagWord ?? group.find(l => TAG.test(l.text.trim()))?.text.trim();
          const tagNo = tagText ? Number(/\d+/.exec(tagText)?.[0]) : NaN;
          const number = Number.isFinite(tagNo) && !usedEq.has(tagNo) ? tagNo : Math.max(0, ...usedEq) + 1;
          usedEq.add(number);
          const box = unionBox(group.map(l => l.box));
          const rowsN = distinctRows(core);
          const stacked = page.kind === 'digital' && !!layoutMath(page, core, mopts)?.stacked;
          const clean = page.kind === 'digital' && !hasUnmappedGlyphs(text) && rowsN <= 1 && !stacked;
          if (clean) {
            const runs = runsFor(page, core, true, true, false, mopts);
            pageBlocks.push({ kind: 'equation', number, page: page.pageNumber, box, runs, latex: latexFor(page, core, mopts) });
          } else {
            const readable = page.kind === 'digital' && !hasUnmappedGlyphs(text);
            const ordered = [...core].sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
            pageBlocks.push({ kind: 'equation', number, page: page.pageNumber, box, ...(readable ? { fallbackText: runsFor(page, ordered, true, true, false, mopts) } : {}) });
          }
          continue;
        }
      }
      // Paragraph assembly.
      const prev = cur[cur.length - 1];
      if (prev) {
        const pitch = Math.max(prev.height, line.height);
        const gapY = line.box.y - (prev.box.y + prev.box.h);
        const farApart = typicalPitch > 0 ? line.box.y - prev.box.y > typicalPitch * 1.5 : gapY > pitch * 0.9;
        const left = colL[it.col] ?? blockL;
        const indented = line.box.x - left > Math.max(body * 1.1, 8) && prev.box.x - left <= Math.max(body * 0.9, 6);
        const prevShort = prev.box.x + prev.box.w < (colR[it.col] ?? blockR) - body * 3.0;
        const quoteShift = Math.abs(line.box.x - prev.box.x) > body * 2.2 && Math.abs(line.box.x - left) <= body * 0.8 !== (Math.abs(prev.box.x - left) <= body * 0.8);
        if (it.col !== curCol || farApart || (indented && TERMINAL.test(prev.text.trim())) || (prevShort && TERMINAL.test(prev.text.trim())) || quoteShift) flush();
      }
      if (!cur.length) curCol = it.col;
      cur.push(line);
    }
    flush();
    for (const t of tables) if (!emittedTables.has(t)) pageBlocks.push({ kind: 'table', rows: t.rows, page: page.pageNumber });

    // Footnotes: link each to a marker in the page's text, or to the end of the page's last paragraph.
    for (const n of pageNotes) {
      const id = noteId++;
      const text = n.lines.map(l => l.text).join(' ').replace(NOTE_MARK, '').trim();
      footnotes.push({ id, runs: [{ text }] });
      let placed = false;
      for (const b of pageBlocks) {
        if (b.kind !== 'paragraph' && b.kind !== 'quote') continue;
        if (insertNoteRef(b.runs, n.marker, id)) { placed = true; break; }
      }
      if (!placed) {
        const lastPara = [...pageBlocks].reverse().find(b => b.kind === 'paragraph');
        if (lastPara && lastPara.kind === 'paragraph') lastPara.runs.push({ text: '', noteId: id });
        else pageBlocks.push({ kind: 'paragraph', runs: [{ text: '', noteId: id }], page: page.pageNumber });
      }
    }

    // Join a paragraph that runs across the page break.
    const lastPrev = blocks[blocks.length - 1];
    const firstNow = pageBlocks[0];
    if (lastPrev?.kind === 'paragraph' && firstNow?.kind === 'paragraph') {
      const prevText = lastPrev.runs.map(r => r.text).join('').trim();
      const nowText = firstNow.runs.map(r => r.text).join('').trim();
      if (prevText && !TERMINAL.test(prevText) && /^\p{Ll}/u.test(nowText)) {
        joinRuns(lastPrev.runs, firstNow.runs);
        pageBlocks.shift();
      }
    }
    blocks.push(...pageBlocks);
  });
  return { title: options.title, blocks, footnotes };
}

/** True when the last word of the line is an equation number such as "(6)". */
function endsWithTag(l: StructLine): boolean {
  const last = l.words[l.words.length - 1];
  return !!last && l.words.length > 1 && TAG.test(last.text.trim());
}

/** Splits an equation number off the right end of a line: the number is not part of the equation. */
function stripTag(l: StructLine): { line: StructLine; tag?: string } {
  if (!endsWithTag(l)) return { line: l };
  const last = l.words[l.words.length - 1];
  const rest = l.words.slice(0, -1);
  const right = Math.max(...rest.map(w => w.box.x + w.box.w));
  if (last.box.x < right + Math.max(last.box.h, 6) * 0.5) return { line: l };
  return { line: { ...l, words: rest, text: rest.map(w => w.text).join(' '), box: unionBox(rest.map(w => w.box)) }, tag: last.text.trim() };
}

/** The empty strip between the columns: from the usual right edge of the left column to the usual left edge of the right one. */
function gutterBandOf(lines: readonly StructLine[], gx: number): { lo: number; hi: number } | undefined {
  const lefts = lines.filter(l => l.words.length >= 3 && l.box.x + l.box.w <= gx + 4).map(l => l.box.x + l.box.w).sort((a, b) => a - b);
  const rights = lines.filter(l => l.words.length >= 3 && l.box.x >= gx - 4).map(l => l.box.x).sort((a, b) => a - b);
  if (lefts.length < 4 || rights.length < 4) return undefined;
  const lo = lefts[Math.floor(lefts.length * 0.9)], hi = rights[Math.floor(rights.length * 0.1)];
  return hi - lo >= 6 ? { lo, hi } : undefined;
}

/** A line that runs across the column gutter (a tall bracket made it merge with the next column) becomes two lines, cut at its widest gap inside the gutter. */
function splitAtGutter(l: StructLine, band: { lo: number; hi: number }): StructLine[] {
  if (l.words.length < 4 || !(l.box.x < band.lo && l.box.x + l.box.w > band.hi)) return [l];
  const ws = l.words;
  const gaps = ws.slice(1).map((w, i) => w.box.x - (ws[i].box.x + ws[i].box.w));
  const typical = median(gaps.filter(g => g > 0)) || 2;
  let best = -1;
  for (let i = 0; i < gaps.length; i++) {
    const a1 = ws[i].box.x + ws[i].box.w, b0 = ws[i + 1].box.x;
    if (a1 > band.hi || b0 < band.lo) continue;
    if (gaps[i] < Math.max(8, typical * 3)) continue;
    if (best < 0 || gaps[i] > gaps[best]) best = i;
  }
  if (best < 0) return [l];
  const a = ws.slice(0, best + 1), b = ws.slice(best + 1);
  if ((a.length === 1 && TAG.test(a[0].text.trim())) || (b.length === 1 && TAG.test(b[0].text.trim()))) return [l];
  const mk = (part: typeof ws): StructLine => ({ ...l, words: part, text: part.map(w => w.text).join(' '), box: unionBox(part.map(w => w.box)) });
  return [mk(a), mk(b)];
}

const SUPERSCRIPT_DIGIT: Record<string, string> = { '2': '²', '3': '³' };
/** "m3/s" after a number is m³/s and "m™3" is m^3 (OCR drops the raised position or reads the caret as a trademark sign). Scans only, opt-in. */
export function repairUnitExponent(text: string, prev: string): string {
  const caret = text.replace(/(?<=\p{L})™(?=\d)/gu, '^');
  if (caret !== text) return caret;
  if (!/^\d[\d.,]*$/.test(prev)) return text;
  const m = /^((?:[A-Za-z]+\/)?(?:mm|cm|km|m|ft|in))([23])(?=$|\/|[.,;:)])/.exec(text);
  return m ? m[1] + SUPERSCRIPT_DIGIT[m[2]] + text.slice(m[0].length) : text;
}

function hasLongProse(t: string): boolean {
  return (t.match(/\p{Ll}{4,}/gu) ?? []).length >= 3;
}

function distinctRows(lines: readonly StructLine[]): number {
  const centers = lines.map(l => l.box.y + l.box.h / 2).sort((a, b) => a - b);
  const h = median(lines.map(l => l.height)) || 10;
  let rows = 0;
  let last = -Infinity;
  for (const c of centers) { if (c - last > h * 0.7) rows++; last = c; }
  return rows;
}

/**
 * Symbol and meaning on one printed row ("δe  elevator deflection, rad"): a nomenclature or definition list. The two halves are
 * split by the column-gap rule; three or more aligned rows in a row are put back together as one paragraph each.
 */
function mergeDefinitionRows(items: Item[], colWidth: number, body: number): { items: Item[]; merged: Set<StructLine> } {
  const merged = new Set<StructLine>();
  const byCol = new Map<number, Map<number, number[]>>();
  items.forEach((it, i) => {
    if (it.kind !== 'line') return;
    const rows = byCol.get(it.col) ?? new Map<number, number[]>();
    rows.set(it.line.row, [...(rows.get(it.line.row) ?? []), i]);
    byCol.set(it.col, rows);
  });
  const drop = new Set<number>();
  const replace = new Map<number, Item>();
  for (const rows of byCol.values()) {
    const ordered = [...rows.entries()].map(([row, idx]) => ({ row, idx, y: Math.min(...idx.map(i => (items[i] as { line: StructLine }).line.box.y)) })).sort((a, b) => a.y - b.y);
    const pair = (r: (typeof ordered)[number]) => {
      if (r.idx.length !== 2) return undefined;
      const [a, b] = r.idx.map(i => (items[i] as { line: StructLine }).line).sort((p, q) => p.box.x - q.box.x);
      if (a.words.length > 8 || b.words.length < 2 || a.box.w > colWidth * 0.5 || b.box.x < a.box.x + a.box.w) return undefined;
      return { a, b, r };
    };
    let run: Array<NonNullable<ReturnType<typeof pair>>> = [];
    const close = () => {
      if (run.length >= 3) {
        const bx = median(run.map(p => p.b.box.x));
        const aligned = run.filter(p => Math.abs(p.b.box.x - bx) <= Math.max(body * 2, 6));
        if (aligned.length >= 3) {
          for (const p of aligned) {
            const ws = [...p.a.words, ...p.b.words];
            const line: StructLine = {
              ...p.a, words: ws, text: ws.map(w => w.text).join(' '), box: unionBox([p.a.box, p.b.box]),
              height: Math.max(p.a.height, p.b.height), size: Math.max(p.a.size, p.b.size), confidence: (p.a.confidence + p.b.confidence) / 2,
            };
            merged.add(line);
            const idx = [...p.r.idx].sort((x, y) => x - y);
            replace.set(idx[0], { kind: 'line', line, col: (items[idx[0]] as { col: 0 | 1 | 2 }).col });
            drop.add(idx[1]);
          }
        }
      }
      run = [];
    };
    for (const r of ordered) { const pr = pair(r); if (pr) run.push(pr); else close(); }
    close();
  }
  if (!merged.size) return { items, merged };
  return { items: items.flatMap((it, i) => (drop.has(i) ? [] : [replace.get(i) ?? it])), merged };
}

/** Items in reading order: single column, or left-then-right between full-width lines. */
function orderItems(lines: StructLine[], pics: Box[], page: StructurePage, blockL: number, blockR: number): Item[] {
  const all: Item[] = [
    ...lines.map(line => ({ kind: 'line' as const, line, col: 0 as 0 | 1 | 2 })),
    ...pics.map(box => ({ kind: 'image' as const, box, col: 0 as 0 | 1 | 2 })),
  ];
  const boxOf = (i: Item) => (i.kind === 'line' ? i.line.box : i.box);
  const gx = findGutter(lines, page);
  if (gx === undefined) return all.sort((a, b) => boxOf(a).y - boxOf(b).y || boxOf(a).x - boxOf(b).x);
  const sorted = all.sort((a, b) => boxOf(a).y - boxOf(b).y || boxOf(a).x - boxOf(b).x);
  const out: Item[] = [];
  let left: Item[] = [];
  let right: Item[] = [];
  const flushBand = () => { out.push(...left, ...right); left = []; right = []; };
  for (const it of sorted) {
    const b = boxOf(it);
    if (b.x < gx - 4 && b.x + b.w > gx + 4) { flushBand(); out.push({ ...it, col: 0 }); }
    else if (b.x + b.w / 2 < gx) left.push({ ...it, col: 1 });
    else right.push({ ...it, col: 2 });
  }
  flushBand();
  void blockL; void blockR;
  return out;
}

const ACCENTS: Record<string, string> = { 'ˆ': '\u0302', '^': '\u0302', '˜': '\u0303', '¯': '\u0304', 'ˉ': '\u0304', '‾': '\u0304', '˙': '\u0307', '¨': '\u0308', 'ˇ': '\u030C', '´': '\u0301', '˘': '\u0306', '→': '\u20D7' };
const SYMBOL_FIX: Record<string, string> = { '∑': 'Σ', '∏': 'Π', 'µ': 'μ' };

/** True when no space belongs between `prev` and `next` in mathematical or ordinary typesetting. */
export function tightJoin(prev: string, next: string): boolean {
  if (/[([{]$/.test(prev)) return true;
  if (/^[)\]},;:.!?%]/.test(next) && !/^\.{2,}/.test(next)) return true;
  return false;
}

/** Words of lines as styled runs. `math` keeps sub/superscripts as separate runs. */
export function runsFor(page: StructurePage, lines: readonly StructLine[], math = false, unicodeSup: boolean | 'inline' = false, repairUnits = false, mathOptions: MathOptions = {}): Run[] {
  if (math && page.kind === 'digital') {
    const laid = layoutMath(page, lines, mathOptions);
    if (laid) return runsFromLaid(laid.tokens, unicodeSup);
  }
  type Tok = { text: string; bold: boolean; italic: boolean; sub: boolean; sup: boolean; cx: number; w: number };
  const toks: Tok[] = [];
  const lineStart: number[] = [];
  lines.forEach(line => {
    lineStart.push(toks.length);
    const mainH = median(line.words.map(w => w.box.h));
    const ordered = [...line.words].sort((a, b) => a.box.x - b.box.x);
    const row: Tok[] = [];
    ordered.forEach(w => {
      const st = styleOf(page, w);
      let sub = false, sup = false;
      if (page.kind === 'digital' && mainH > 0) {
        const dy = w.baseline - line.baseline;
        if (w.box.h <= mainH * 0.97 && Math.abs(dy) >= mainH * 0.18) { if (dy > 0) sub = true; else sup = true; }
      }
      let text = w.text;
      if (page.kind === 'digital') text = text.replace(/[∑∏µ]/g, c => SYMBOL_FIX[c] ?? c);
      row.push({ text, bold: !!st?.bold, italic: !!st?.italic, sub, sup, cx: w.box.x + w.box.w / 2, w: w.box.w });
    });
    // A lone accent mark (hat, bar, tilde) belongs to the letter under it: "c" + "ˆ" is "ĉ".
    if (page.kind === 'digital') {
      for (let i = row.length - 1; i >= 0; i--) {
        const t = row[i];
        const mark = ACCENTS[t.text];
        if (!mark || t.text.length !== 1) continue;
        let best = -1, bestD = Infinity;
        row.forEach((o, j) => {
          if (j === i || !/^\p{L}$/u.test(o.text)) return;
          const d = Math.abs(o.cx - t.cx);
          if (d < bestD) { bestD = d; best = j; }
        });
        if (best >= 0 && bestD <= Math.max(row[best].w, t.w) * 0.8) { row[best].text = (row[best].text + mark).normalize('NFC'); row.splice(i, 1); }
      }
    }
    toks.push(...row);
  });
  lineStart.push(toks.length);
  // De-hyphenate across line ends: "head-" + "quarters". Keep hyphens before capitals and numbers.
  const out: Run[] = [];
  const push = (t: string, tok: { bold: boolean; italic: boolean; sub: boolean; sup: boolean }, space: boolean) => {
    const last = out[out.length - 1];
    const same = last && !!last.bold === tok.bold && !!last.italic === tok.italic && !!last.sub === tok.sub && !!last.sup === tok.sup && last.noteId === undefined;
    if (same) last.text += (space ? ' ' : '') + t;
    else out.push({ text: (space && out.length && !tok.sub && !tok.sup ? ' ' : '') + t, ...(tok.bold ? { bold: true } : {}), ...(tok.italic ? { italic: true } : {}), ...(tok.sub ? { sub: true } : {}), ...(tok.sup ? { sup: true } : {}) });
  };
  let k = 0;
  let prevText = '';
  for (let li = 0; li < lines.length; li++) {
    const count = lineStart[li + 1] - lineStart[li];
    for (let wi = 0; wi < count; wi++, k++) {
      const tok = toks[k];
      let text = tok.text;
      let space = k > 0;
      if (!math && wi === 0 && li > 0) {
        const prev = out[out.length - 1];
        if (prev && /[A-Za-z]-$/.test(prev.text) && /^\p{Ll}/u.test(text)) { prev.text = prev.text.slice(0, -1); space = false; }
      }
      // Sub/superscripts attach to the previous token without a space; brackets and punctuation hug their neighbours.
      if (tok.sub || tok.sup) space = false;
      if (page.kind === 'digital' && space && tightJoin(prevText, text)) space = false;
      // "..." strings between commas: ",...," reads ", ...,".
      if (page.kind === 'digital') text = text.replace(/^,\.{3}(,?)$/, (_m, c) => `, ...${c}`);
      // OCR reads the times sign of scientific notation as a letter: "3 x10" is 3 × 10.
      if (page.kind === 'scan' && /^[xX]10/.test(text) && /^\d[\d.,]*$/.test(prevText)) text = '×' + text.slice(1);
      else if (page.kind === 'scan' && /^[xX]$/.test(text) && /^\d[\d.,]*$/.test(prevText) && toks[k + 1] && /^10/.test(toks[k + 1].text)) text = '×';
      if (repairUnits && page.kind === 'scan') text = repairUnitExponent(text, prevText);
      push(text, tok, space);
      prevText = text;
    }
  }
  // Equations as text: a superscript that has a Unicode form (T, -1, 2) is written as that character, so copy and search keep it.
  if (unicodeSup) {
    for (let i = 0; i < out.length; i++) {
      const r = out[i];
      if (!r.sup) continue;
      // In running text only a transpose or an exponent after a bracket is maths; a superscript after a word is a note mark.
      if (unicodeSup === 'inline' && !(r.text.trim() === 'T' || /[\])]$/.test(out[i - 1]?.text ?? ''))) continue;
      const lead = /^\s*/.exec(r.text)![0];
      const u = toUnicodeScript(r.text.trim(), 'sup');
      if (u) { r.text = lead + u; delete r.sup; }
    }
  }
  return out;
}

/** Styled runs from laid-out equation pieces; a superscript with a Unicode form is written as that character. */
function runsFromLaid(laid: readonly LaidToken[], unicodeSup: boolean | 'inline'): Run[] {
  const out: Run[] = [];
  for (const t of laid) {
    const last = out[out.length - 1];
    const same = last && !!last.bold === t.bold && !!last.italic === t.italic && !!last.sub === t.sub && !!last.sup === t.sup && last.noteId === undefined;
    const text = t.text.replace(/^,\.{3}(,?)$/, (_m, c) => `, ...${c}`);
    if (same) last.text += (t.space ? ' ' : '') + text;
    else out.push({ text: (t.space && out.length && !t.sub && !t.sup ? ' ' : '') + text, ...(t.bold ? { bold: true } : {}), ...(t.italic ? { italic: true } : {}), ...(t.sub ? { sub: true } : {}), ...(t.sup ? { sup: true } : {}) });
  }
  if (unicodeSup) {
    for (const r of out) {
      if (!r.sup) continue;
      const lead = /^\s*/.exec(r.text)![0];
      const u = toUnicodeScript(r.text.trim(), 'sup');
      if (u) { r.text = lead + u; delete r.sup; }
    }
  }
  return out;
}

/** LaTeX for equation lines: _{..} and ^{..} for sub/superscripts, Greek and operators as commands. */
function latexFor(page: StructurePage, lines: readonly StructLine[], mathOptions: MathOptions = {}): string {
  const runs = runsFor(page, lines, true, false, false, mathOptions);
  let s = '';
  for (const r of runs) {
    const t = toLatex(r.text);
    if (r.sub) s += `_{${t.replace(/\s+/g, ' ').trim()}}`;
    else if (r.sup) s += `^{${t.replace(/\s+/g, ' ').trim()}}`;
    else s += (s && !s.endsWith(' ') && /^\s/.test(r.text) ? ' ' : '') + t;
  }
  return s.replace(/\s+/g, ' ').trim();
}

/** Replaces the first occurrence of a footnote marker in the runs with a reference. */
function insertNoteRef(runs: Run[], marker: string, id: number): boolean {
  const esc = marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = /^\d+$/.test(marker) ? new RegExp(`(\\p{L}[.,;:)”"']?)${esc}(?=\\s|$)`, 'u') : new RegExp(`(\\p{L}[.,;:)”"']?)${esc}`, 'u');
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i];
    if (r.noteId !== undefined) continue;
    const m = re.exec(r.text);
    if (m) {
      const before = r.text.slice(0, m.index + m[1].length);
      const after = r.text.slice(m.index + m[0].length);
      const repl: Run[] = [{ ...r, text: before }, { text: '', noteId: id }];
      if (after) repl.push({ ...r, text: after });
      runs.splice(i, 1, ...repl);
      return true;
    }
    if (r.sup && r.text.trim() === marker) { runs.splice(i, 1, { text: '', noteId: id }); return true; }
  }
  return false;
}

function joinRuns(into: Run[], more: Run[]) {
  if (!more.length) return;
  const last = into[into.length - 1];
  const first = more[0];
  const prevText = into.map(r => r.text).join('');
  const hyphen = /[A-Za-z]-$/.test(prevText);
  if (hyphen && last && last.noteId === undefined) last.text = last.text.slice(0, -1);
  const sameStyle = last && last.noteId === undefined && first.noteId === undefined && !!last.bold === !!first.bold && !!last.italic === !!first.italic && !!last.sub === !!first.sub && !!last.sup === !!first.sup;
  if (sameStyle) { last.text += (hyphen ? '' : ' ') + first.text.replace(/^\s+/, ''); into.push(...more.slice(1)); }
  else { if (!hyphen && first.noteId === undefined) first.text = ' ' + first.text.replace(/^\s+/, ''); into.push(...more); }
}

export { capsRatio, normKey, findGutter };
export type { Word };
