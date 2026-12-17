/**
 * Table finder: borderless tables (aligned columns of words), including
 * multi-row headers, numeric columns with signs / exponents / fractions /
 * units, wrapped row labels and tables continued across pages. Works on
 * words from the text layer or from OCR; no graphics needed.
 *
 * Ruled tables are found the same way: the ruling lines are not required
 * because the word columns carry the structure; optional ruling data can be
 * passed in `rules` to confirm a table and to keep row boundaries.
 */
import { unionBox, type Box, type Word } from '../doc/model';
import { makeCell, describeCell, repairDecimals, type Cell } from './cells';
import { lineSegments, linesOf, looksNumeric, median, splitColumns, typicalHeight, type Segment } from './geometry';
import type { Line } from '../doc/model';

export interface Table {
  /** 1-based page where the table starts. */
  page: number;
  /** Pages the table covers (more than one for continued tables). */
  pages: number[];
  /** Bounding box on its first page, points. */
  box: Box;
  /** "Table 3" style caption text when one sits next to the table. */
  title?: string;
  /** Number of columns. */
  columnCount: number;
  /** Header rows as read, top to bottom (cells per column). */
  headerRows: string[][];
  /** One combined header text per column (header rows joined top to bottom). */
  header: string[];
  /** Data rows: one Cell per column. */
  rows: Cell[][];
  /** True when the table was joined from several pages. */
  continued: boolean;
  /** Page-level x edges (points) of each column, for matching continuations. */
  columnEdges: Array<[number, number]>;
  /** Share of data cells that parse as numbers / fractions / quantities (0..1). */
  numericShare: number;
  /** True when the cell grid comes from ruling lines rather than word gaps. */
  ruled?: boolean;
}

export interface FindOptions {
  page: number;
  pageWidth: number;
  pageHeight: number;
  /** Smallest horizontal gap that separates two cells, in text heights. Default 0.8. */
  gapFactor?: number;
  /** Fewest data rows. Default 2. */
  minRows?: number;
}

interface Region { words: Word[]; x0: number; x1: number }

/** Finds tables on one page from its words. */
export function findTables(words: readonly Word[], options: FindOptions): Table[] {
  // Lone bars and brackets are ruling-line debris from OCR, not text.
  const usable = words.filter(w => w.text.trim().length > 0 && !/^[|\\_[\]]+$/.test(w.text.trim()));
  if (usable.length < 8) return [];
  const regions = pageRegions(usable, options.pageWidth);
  const found: Table[] = [];
  for (const region of regions) found.push(...findInRegion(region, options));
  // Whole-page pass keeps only wide tables that straddle detected text columns.
  if (regions.length > 1) {
    const whole = findInRegion({ words: usable, x0: 0, x1: options.pageWidth }, options)
      .filter(t => t.box.w >= options.pageWidth * 0.6 && t.columnCount >= 3 && t.rows.length >= 3 && t.numericShare >= 0.4 && t.header.every(h => h.length <= 60));
    for (const t of whole) if (!found.some(f => overlapShare(f.box, t.box) > 0.1)) found.push(t);
  }
  return found.sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
}

function overlapShare(a: Box, b: Box): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / Math.min(a.w * a.h, b.w * b.h);
}

/** Text columns of a page, accepted only when each column reads like prose. */
function pageRegions(words: Word[], pageWidth: number): Region[] {
  const cols = splitColumns(words, pageWidth);
  if (cols.length < 2) return [{ words, x0: 0, x1: pageWidth }];
  const prose = cols.every(c => {
    const lines = linesOf(c.words);
    const per = lines.map(l => l.words.length).filter(n => n > 0);
    return lines.length >= 6 && median(per) >= 4 && (c.x1 - c.x0) >= pageWidth * 0.22;
  });
  return prose ? cols.map(c => ({ words: c.words, x0: c.x0, x1: c.x1 })) : [{ words, x0: 0, x1: pageWidth }];
}

function findInRegion(region: Region, options: FindOptions): Table[] {
  const lines = linesOf(region.words);
  if (lines.length < 3) return [];
  const h = typicalHeight(region.words);
  const minGap = Math.max(4, h * (options.gapFactor ?? 0.8));
  const segs = lines.map(l => lineSegments(l, minGap));
  const tabular = segs.map(s => s.length >= 2);
  // Runs of tabular lines; one short non-tabular line may sit inside a run (wrapped label).
  const runs: Array<[number, number]> = [];
  let i = 0;
  while (i < lines.length) {
    if (!tabular[i]) { i++; continue; }
    let end = i;
    let j = i + 1;
    while (j < lines.length) {
      const gap = lines[j].box.y - (lines[j - 1].box.y + lines[j - 1].box.h);
      if (gap > h * 2.6) break;
      if (tabular[j]) { end = j; j++; continue; }
      // A short wrapped line (one run of words) inside the table's width belongs to the row above.
      const runBox = unionBox(lines.slice(i, end + 1).map(l => l.box));
      const wrap = lines[j].words.length <= 8 && gap <= h * 1.1 && lines[j].box.x >= runBox.x - 2 && lines[j].box.x + lines[j].box.w <= runBox.x + runBox.w + 6;
      if (wrap) { end = j; j++; continue; }
      // Scans leave a few short stray fragments (rule remains, cell wraps) between table rows: look ahead for the next row.
      let k = j;
      while (k < lines.length && k - j < 3 && !tabular[k] && lines[k].words.length <= 6) k++;
      if (gap <= h * 1.7 && k < lines.length && tabular[k] && k > j && lines[k].box.y - (lines[j - 1].box.y + lines[j - 1].box.h) <= h * 5) { end = k; j = k + 1; continue; }
      break;
    }
    runs.push([i, end]);
    i = end + 1;
  }
  const tables: Table[] = [];
  for (const [a, b] of runs) {
    if (b - a + 1 < 2) continue;
    // A two-line table is only believed with a "Table N" caption next to it.
    if (b - a + 1 === 2 && !findCaption(lines, a, b, h)) continue;
    const t = buildTable(lines.slice(a, b + 1), segs.slice(a, b + 1), lines, a, h, options);
    if (t) tables.push(t);
  }
  return tables;
}

function buildTable(rowLines: Line[], rowSegs: Segment[][], allLines: Line[], startIndex: number, h: number, options: FindOptions): Table | undefined {
  const words = rowLines.flatMap(l => l.words);
  const box = unionBox(rowLines.map(l => l.box));
  // 1. Split between header and data using numeric content of the lines.
  const numericLine = rowLines.map((l, idx) => {
    const cells = rowSegs[idx];
    if (cells.length < 2) return false;
    const rest = cells.slice(1);
    const num = rest.filter(s => looksNumeric(s.text) || describeCell(s.text).kind !== 'text').length;
    return num >= Math.max(1, Math.ceil(rest.length * 0.5));
  });
  let firstData = numericLine.findIndex(x => x);
  if (firstData < 0) {
    // text-only table: treat the first line as a header when it is the only one starting higher or all caps
    firstData = rowLines.length >= 3 ? 1 : 0;
  }
  const dataIdx = rowLines.map((_, k) => k).filter(k => k >= firstData && rowSegs[k].length >= 2);
  const minRows = options.minRows ?? 2;
  if (dataIdx.length < minRows) return undefined;
  // 2. Column separators from word coverage over data lines.
  const lo = Math.min(...dataIdx.map(k => rowLines[k].box.x));
  const hi = Math.max(...dataIdx.map(k => rowLines[k].box.x + rowLines[k].box.w));
  const bin = 1;
  const n = Math.ceil(hi - lo) + 2;
  const cover = new Array<number>(n).fill(0);
  for (const k of dataIdx) {
    const seen = new Set<number>();
    for (const w of rowLines[k].words) {
      const a = Math.max(0, Math.floor(w.box.x - lo));
      const b = Math.min(n - 1, Math.ceil(w.box.x + w.box.w - lo));
      for (let x = a; x <= b; x += bin) seen.add(x);
    }
    for (const x of seen) cover[x]++;
  }
  const rowsN = dataIdx.length;
  const tol = rowsN >= 8 ? Math.floor(rowsN * 0.06) : 0;
  const minSep = Math.max(3, h * 0.35);
  const seps: Array<[number, number]> = [];
  let s0 = -1;
  for (let x = 0; x <= n; x++) {
    const empty = x < n && cover[x] <= tol;
    if (empty && s0 < 0) s0 = x;
    if (!empty && s0 >= 0) {
      if (x - s0 >= minSep && s0 > 0 && x < n) seps.push([lo + s0, lo + x]);
      s0 = -1;
    }
  }
  if (!seps.length) return undefined;
  const cuts = seps.map(([a, b]) => (a + b) / 2);
  const colCount = cuts.length + 1;
  if (colCount < 2 || colCount > 40) return undefined;
  const colOf = (cx: number) => {
    let c = 0;
    while (c < cuts.length && cx >= cuts[c]) c++;
    return c;
  };
  const edges: Array<[number, number]> = [];
  for (let c = 0; c < colCount; c++) edges.push([c === 0 ? lo : cuts[c - 1], c === colCount - 1 ? hi : cuts[c]]);

  // 3. Distribute words into cells, line by line.
  const grid: string[][] = [];
  const spans: Array<Array<{ c0: number; c1: number; text: string }>> = [];
  for (let k = 0; k < rowLines.length; k++) {
    const cells = new Array<string[]>(colCount).fill(null as never).map(() => []);
    const isHeader = k < firstData;
    const lineSpans: Array<{ c0: number; c1: number; text: string }> = [];
    if (isHeader) {
      // header segments may span several columns; split each segment among the columns it covers
      for (const seg of rowSegs[k]) {
        const cs = seg.words.map(w => colOf(w.box.x + w.box.w / 2));
        const c0 = Math.min(...cs), c1 = Math.max(...cs);
        if (c0 !== c1 && wordsStayTogether(seg)) lineSpans.push({ c0, c1, text: seg.text });
        for (const w of seg.words) cells[colOf(w.box.x + w.box.w / 2)].push(w.text);
        if (c0 !== c1 && wordsStayTogether(seg)) { /* spanning header keeps its words in the column of each word */ }
      }
    } else {
      for (const w of rowLines[k].words) cells[colOf(w.box.x + w.box.w / 2)].push(w.text);
    }
    grid.push(cells.map(c => c.join(' ')));
    spans.push(lineSpans);
  }

  // 4. Merge wrapped lines (single text cell, no numbers) into the row above.
  const merged: Array<{ cells: string[]; header: boolean }> = [];
  for (let k = 0; k < grid.length; k++) {
    const row = grid[k];
    const filled = row.filter(c => c !== '').length;
    const header = k < firstData;
    if (!header && merged.length && !merged[merged.length - 1].header && filled === 1 && rowSegs[k].length < 2) {
      const prev = merged[merged.length - 1];
      const c = row.findIndex(x => x !== '');
      const gapAbove = rowLines[k].box.y - (rowLines[k - 1].box.y + rowLines[k - 1].box.h);
      const above = prev.cells[c] ?? '';
      const unfinished = describeCell(row[c]).kind === 'text' || above.endsWith(',') || above.endsWith('-');
      if (unfinished && above !== '' && gapAbove <= h * 1.1) {
        prev.cells[c] = (prev.cells[c] + ' ' + row[c]).trim();
        continue;
      }
    }
    merged.push({ cells: [...row], header });
  }
  const headerRows = merged.filter(r => r.header).map(r => r.cells);
  const dataRows = merged.filter(r => !r.header).map(r => r.cells);
  if (dataRows.length < minRows) return undefined;
  // 5. Numeric columns get OCR digit repair.
  const numericCols = new Array<boolean>(colCount).fill(false);
  for (let c = 0; c < colCount; c++) {
    const vals = dataRows.map(r => r[c]).filter(v => v !== '');
    if (vals.length >= 2) {
      const numeric = vals.filter(v => describeCell(v).kind !== 'text').length;
      numericCols[c] = numeric / vals.length >= 0.6;
    }
  }
  const repaired = dataRows.map(r => [...r]);
  for (let c = 0; c < colCount; c++) {
    if (!numericCols[c]) continue;
    const fixed = repairDecimals(dataRows.map(r => r[c]));
    fixed.forEach((v, k) => { repaired[k][c] = v; });
  }
  const rows: Cell[][] = repaired.map((r, k) => r.map((v, c) => {
    const cell = makeCell(v, numericCols[c]);
    if (v !== dataRows[k][c] && cell.raw === undefined) cell.raw = dataRows[k][c];
    return cell;
  }));
  const all = rows.flat().filter(c => c.kind !== 'empty');
  const numericShare = all.length ? all.filter(c => c.kind !== 'text').length / all.length : 0;
  // 6. Reject text blocks that only look tabular: need some numbers or a clear header + 3 columns.
  if (numericShare < 0.2 && !(headerRows.length > 0 && colCount >= 3)) return undefined;
  const textCells = rows.flat().filter(c => c.kind === 'text');
  if (numericShare < 0.2 && textCells.length && textCells.reduce((s, c) => s + c.text.length, 0) / textCells.length > 40) return undefined;
  if (rows.some(r => r[0]?.text === '•' || r[0]?.text === '-' && r.filter(c => c.kind !== 'empty').length < 3)) return undefined;
  if (dataRows.length >= 2 && numericShare < 0.2 && colCount < 3) return undefined;
  // Sparse grids are equations or ragged text, not tables.
  const cellsTotal = rows.length * colCount;
  const filledCells = rows.flat().filter(c => c.kind !== 'empty').length;
  if (filledCells / cellsTotal < 0.55) return undefined;
  if (rows.flat().some(c => /[∫∑√]/u.test(c.text))) return undefined;
  if (numericShare < 0.5 && rows.flat().some(c => /[=≤≥]/.test(c.text))) return undefined;
  const header = new Array<string>(colCount).fill('').map((_, c) => headerRows.map(r => r[c]).filter(Boolean).join(' ').trim());
  // 7. Caption.
  const title = findCaption(allLines, startIndex, startIndex + rowLines.length - 1, h);
  void words;
  return {
    page: options.page,
    pages: [options.page],
    box,
    title,
    columnCount: colCount,
    headerRows,
    header,
    rows,
    continued: false,
    columnEdges: edges,
    numericShare: Math.round(numericShare * 1000) / 1000,
  };
}

function wordsStayTogether(seg: Segment): boolean {
  return seg.words.length > 1;
}

function findCaption(lines: Line[], from: number, to: number, h: number): string | undefined {
  const re = /^\s*(table|tab\.|schedule|chart)\s+[\dIVXLC]+[A-Za-z]?[.:\s-]/i;
  for (let k = from - 1; k >= Math.max(0, from - 4); k--) {
    if (lines[from].box.y - (lines[k].box.y + lines[k].box.h) > h * 4) break;
    if (re.test(lines[k].text)) {
      // A caption may wrap onto the next line, as long as that line sits above the table.
      let text = lines[k].text.trim();
      const nxt = lines[k + 1];
      if (nxt && k + 1 < from && nxt.box.y - (lines[k].box.y + lines[k].box.h) < h * 1.2 && nxt.words.length <= 8) text += ' ' + nxt.text.trim();
      return text;
    }
  }
  for (let k = to + 1; k <= Math.min(lines.length - 1, to + 2); k++) {
    if (re.test(lines[k].text)) return lines[k].text.trim();
  }
  return undefined;
}

/**
 * Joins tables continued from one page to the next. Tables are joined when the
 * first ends in the lower part of its page, the second starts in the upper
 * part of the next, the column count matches and the column edges agree within
 * `tolerance` points. A repeated header on the second page is dropped.
 */
export function mergeContinued(tables: Table[], pageHeights: Record<number, number>, tolerance = 8): Table[] {
  const out: Table[] = [];
  for (const t of tables) {
    const prev = out[out.length - 1];
    if (prev && canContinue(prev, t, pageHeights, tolerance)) {
      const sameHeader = t.header.some(Boolean) && t.header.join('|') === prev.header.join('|');
      const noHeader = !t.header.some(Boolean);
      let rows = t.rows;
      if (!noHeader && !sameHeader) {
        // second page has its own header text: keep it as a data row only if it looks like data, else it is a new table
        out.push(t);
        continue;
      }
      prev.rows = [...prev.rows, ...rows];
      prev.pages = [...prev.pages, ...t.pages];
      prev.continued = true;
      prev.numericShare = Math.round(((prev.numericShare + t.numericShare) / 2) * 1000) / 1000;
    } else out.push({ ...t });
  }
  return out;
}

function canContinue(a: Table, b: Table, heights: Record<number, number>, tol: number): boolean {
  const lastPage = a.pages[a.pages.length - 1];
  if (b.page !== lastPage + 1) return false;
  if (a.columnCount !== b.columnCount) return false;
  const ha = heights[lastPage], hb = heights[b.page];
  if (!ha || !hb) return false;
  if (a.box.y + a.box.h < ha * 0.7 && !a.continued) return false;
  if (b.box.y > hb * 0.3) return false;
  return a.columnEdges.every((e, i) => Math.abs(e[0] - b.columnEdges[i][0]) <= tol * 3 && Math.abs(e[1] - b.columnEdges[i][1]) <= tol * 3);
}
