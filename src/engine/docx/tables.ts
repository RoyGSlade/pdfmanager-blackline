import type { Box } from '../doc/model';
import type { StructLine } from '../outline/lines';

export interface DetectedTable {
  rows: string[][];
  lines: Set<StructLine>;
  box: Box;
  /** Index (in the input) of the first line of the table. */
  firstIndex: number;
}

/**
 * Finds tables made of ruled-less text: three or more consecutive visual rows
 * that each split into 3+ cells at wide gaps, whose cells start at a shared set of
 * x positions. `lines` must be in reading order (top to bottom).
 */
export function detectTables(lines: readonly StructLine[], tolerance = 14): DetectedTable[] {
  // Group line segments by visual row.
  const rowsMap = new Map<number, StructLine[]>();
  const order: number[] = [];
  for (const l of lines) {
    if (!rowsMap.has(l.row)) { rowsMap.set(l.row, []); order.push(l.row); }
    rowsMap.get(l.row)!.push(l);
  }
  const rows = order.map(r => rowsMap.get(r)!.sort((a, b) => a.box.x - b.box.x));
  const tables: DetectedTable[] = [];
  let run: StructLine[][] = [];
  const flush = () => {
    if (run.length >= 3) {
      const t = makeTable(run, tolerance, lines);
      if (t) tables.push(t);
    }
    run = [];
  };
  for (const row of rows) {
    const cellish = row.length >= 3 && row.every(s => s.words.length <= 8);
    if (cellish) {
      const prev = run[run.length - 1];
      if (prev && row[0].box.y - (prev[0].box.y + prev[0].box.h) > prev[0].height * 2.5) flush();
      run.push(row);
    } else flush();
  }
  flush();
  return tables;
}

function makeTable(run: StructLine[][], tolerance: number, all: readonly StructLine[]): DetectedTable | undefined {
  // Column anchors: left edges clustered across rows.
  const edges = run.flatMap(r => r.map(s => s.box.x)).sort((a, b) => a - b);
  const anchors: number[] = [];
  for (const x of edges) {
    const last = anchors[anchors.length - 1];
    if (last === undefined || x - last > tolerance) anchors.push(x); else anchors[anchors.length - 1] = (last + x) / 2;
  }
  // Keep anchors used by at least half of the rows.
  const used = anchors.filter(a => run.filter(r => r.some(s => Math.abs(s.box.x - a) <= tolerance)).length >= Math.ceil(run.length / 2));
  if (used.length < 3) return undefined;
  const rows: string[][] = run.map(r => {
    const cells: string[] = used.map(() => '');
    for (const s of r) {
      let best = 0;
      for (let i = 1; i < used.length; i++) if (Math.abs(used[i] - s.box.x) < Math.abs(used[best] - s.box.x)) best = i;
      cells[best] = (cells[best] ? cells[best] + ' ' : '') + s.text;
    }
    return cells;
  });
  const lines = new Set(run.flat());
  const x0 = Math.min(...[...lines].map(l => l.box.x)), x1 = Math.max(...[...lines].map(l => l.box.x + l.box.w));
  const y0 = Math.min(...[...lines].map(l => l.box.y)), y1 = Math.max(...[...lines].map(l => l.box.y + l.box.h));
  return { rows, lines, box: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, firstIndex: all.indexOf(run[0][0]) };
}
