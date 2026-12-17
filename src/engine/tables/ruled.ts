/**
 * Ruled tables: a grid of horizontal and vertical ruling lines (found in the
 * page image before OCR) gives exact row and column boundaries, so words are
 * assigned to cells by position instead of by gaps. Works for scans and for
 * born-digital pages whose rules were extracted.
 */
import { unionBox, type Box, type Word } from '../doc/model';
import { describeCell, makeCell, repairDecimals, type Cell } from './cells';
import type { Rule } from './leaderStrip';
import type { Table } from './finder';

interface Cluster {
  h: Rule[];
  v: Rule[];
  box: Box;
}

function ruleBox(r: Rule, horizontal: boolean): Box {
  return horizontal ? { x: r.from, y: r.at - 1, w: r.to - r.from, h: 2 } : { x: r.at - 1, y: r.from, w: 2, h: r.to - r.from };
}

function touch(a: Box, b: Box, slack: number): boolean {
  return a.x - slack <= b.x + b.w && b.x - slack <= a.x + a.w && a.y - slack <= b.y + b.h && b.y - slack <= a.y + a.h;
}

/** Distinct line positions, merging those closer than `tol` points. */
function distinct(values: number[], tol: number): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  const out: number[] = [];
  for (const v of sorted) {
    if (out.length && v - out[out.length - 1] <= tol) out[out.length - 1] = (out[out.length - 1] + v) / 2;
    else out.push(v);
  }
  return out;
}

/** Finds tables formed by ruling lines. Needs at least 2 horizontal and 2 vertical rules per grid. */
export function findRuledTables(words: readonly Word[], rules: { horizontal: Rule[]; vertical: Rule[] }, options: { page: number; pageWidth: number; pageHeight: number }): Table[] {
  const items = [
    ...rules.horizontal.filter(r => r.to - r.from >= options.pageWidth * 0.12).map(r => ({ r, horizontal: true })),
    ...rules.vertical.filter(r => r.to - r.from >= options.pageHeight * 0.03).map(r => ({ r, horizontal: false })),
  ];
  if (items.length < 4) return [];
  // cluster rules that touch each other
  const clusters: Cluster[] = [];
  for (const it of items) {
    const b = ruleBox(it.r, it.horizontal);
    const hits = clusters.filter(c => touch(c.box, b, 4));
    const merged: Cluster = { h: [], v: [], box: b };
    for (const c of hits) {
      merged.h.push(...c.h); merged.v.push(...c.v);
      merged.box = unionBox([merged.box, c.box]);
      clusters.splice(clusters.indexOf(c), 1);
    }
    (it.horizontal ? merged.h : merged.v).push(it.r);
    clusters.push(merged);
  }
  const tables: Table[] = [];
  for (const c of clusters) {
    const ys = distinct(c.h.map(r => r.at), 3);
    const xs = distinct(c.v.map(r => r.at), 3);
    if (ys.length < 3 || xs.length < 3) continue;
    const box = c.box;
    const inside = words.filter(w => {
      const cx = w.box.x + w.box.w / 2, cy = w.box.y + w.box.h / 2;
      return cx >= xs[0] - 2 && cx <= xs[xs.length - 1] + 2 && cy >= ys[0] - 2 && cy <= ys[ys.length - 1] + 2;
    });
    if (inside.length < 6) continue;
    const rowOf = (cy: number) => { let i = 0; while (i < ys.length - 2 && cy >= ys[i + 1]) i++; return i; };
    const colOf = (cx: number) => { let i = 0; while (i < xs.length - 2 && cx >= xs[i + 1]) i++; return i; };
    const nRows = ys.length - 1, nCols = xs.length - 1;
    const cells: Word[][][] = Array.from({ length: nRows }, () => Array.from({ length: nCols }, () => []));
    for (const w of inside) cells[rowOf(w.box.y + w.box.h / 2)][colOf(w.box.x + w.box.w / 2)].push(w);
    const text: string[][] = cells.map(row =>
      row.map(ws => {
        // reading order inside a cell: line by line
        const sorted = [...ws].sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
        const lines: Word[][] = [];
        for (const w of sorted) {
          const last = lines[lines.length - 1];
          if (last && Math.abs(last[0].box.y - w.box.y) < w.box.h * 0.6) last.push(w); else lines.push([w]);
        }
        return lines.map(l => l.sort((a, b) => a.box.x - b.box.x).map(w => w.text).join(' ')).join(' ');
      }),
    );
    // drop empty rows and columns
    const keepRows = text.map((r, i) => (r.some(Boolean) ? i : -1)).filter(i => i >= 0);
    const keepCols = Array.from({ length: nCols }, (_, j) => j).filter(j => keepRows.some(i => text[i][j]));
    if (keepRows.length < 2 || keepCols.length < 2) continue;
    const grid = keepRows.map(i => keepCols.map(j => text[i][j]));
    // header rows: leading rows with no numeric cell
    const isNumeric = (v: string) => describeCell(v).kind !== 'text' && v !== '';
    let firstData = grid.findIndex(r => r.slice(1).filter(isNumeric).length >= Math.max(1, Math.ceil(r.slice(1).filter(Boolean).length * 0.5)));
    if (firstData < 0) firstData = 1;
    const numericCols = keepCols.map((_, c) => {
      const vals = grid.slice(firstData).map(r => r[c]).filter(Boolean);
      return vals.length >= 2 && vals.filter(isNumeric).length / vals.length >= 0.6;
    });
    const data = grid.slice(firstData);
    const repaired = data.map(r => [...r]);
    numericCols.forEach((isNum, c) => {
      if (!isNum) return;
      repairDecimals(data.map(r => r[c])).forEach((v, k) => { repaired[k][c] = v; });
    });
    const rows: Cell[][] = repaired.map((r, k) => r.map((v, c) => {
      const cell = makeCell(v, numericCols[c]);
      if (v !== data[k][c] && cell.raw === undefined) cell.raw = data[k][c];
      return cell;
    }));
    const headerRows = grid.slice(0, firstData);
    const header = keepCols.map((_, c) => headerRows.map(r => r[c]).filter(Boolean).join(' ').trim());
    const all = rows.flat().filter(x => x.kind !== 'empty');
    tables.push({
      page: options.page,
      pages: [options.page],
      box,
      columnCount: keepCols.length,
      headerRows,
      header,
      rows,
      continued: false,
      columnEdges: keepCols.map(j => [xs[j], xs[j + 1]] as [number, number]),
      numericShare: all.length ? Math.round((all.filter(x => x.kind !== 'text').length / all.length) * 1000) / 1000 : 0,
      ruled: true,
    });
  }
  return tables.sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
}
