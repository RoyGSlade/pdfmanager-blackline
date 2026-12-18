/**
 * Stub-and-numbers tables read from rows of numbers: a run of lines that each
 * end in the same count of numbers (8 values, say), with the row's label
 * wrapped over the lines above and to the left. Needs no ruling lines and no
 * clean column gaps, which suits skewed or sideways scans whose rules break
 * OCR. The label of each row is the text left of the first number column;
 * a leading 1-2 digit item number becomes its own column.
 */
import { unionBox, type Word } from '../doc/model';
import { makeCell, repairDecimals, stripLeaders, type Cell } from './cells';
import { typicalHeight } from './geometry';
import { groupLines, isValueWord } from './leaders';
import type { Table } from './finder';

interface NLine {
  words: Word[];
  y: number;
  top: number;
  bottom: number;
  /** Trailing value words and the words before them. */
  nums: Word[];
  left: Word[];
}

/** Numbers lose OCR bracket and bar debris glued to them; words keep their punctuation. */
const clean = (w: Word): Word => (/\d/.test(w.text) && !/[A-Za-z]{2,}/.test(w.text) ? { ...w, text: w.text.replace(/^[|)(\]\[]+|[|)(\]\[]+$/g, '').replace(/[.,;]+$/, '') } : w);

const isNum = (l: NLine) => l.nums.length >= 4 && l.left.length <= 3;

export function findNumberRowTables(words: readonly Word[], options: { page: number; pageWidth: number; pageHeight: number }): Table[] {
  const real = words.filter(w => /[A-Za-z0-9]/.test(w.text));
  if (real.length < 20) return [];
  const h = typicalHeight(real);
  const lines: NLine[] = groupLines(real.filter(w => w.box.h >= h * 0.55).map(clean), h).map(l => {
    let k = l.words.length;
    while (k > 0 && isValueWord(l.words[k - 1])) k--;
    return { words: l.words, y: l.box.y + l.box.h / 2, top: l.box.y, bottom: l.box.y + l.box.h, nums: l.words.slice(k), left: l.words.slice(0, k) };
  });
  const steps = lines.slice(1).map((l, i) => l.y - lines[i].y).filter(d => d > 0 && d < h * 4).sort((a, b) => a - b);
  const pitch = steps.length ? steps[Math.floor(steps.length / 2)] : h * 1.5;
  const tables: Table[] = [];
  let i = 0;
  while (i < lines.length) {
    if (!isNum(lines[i])) { i++; continue; }
    // the run of numeric lines (a few label-only lines may sit between them)
    const idx = [i];
    let j = i + 1, misses = 0;
    while (j < lines.length && misses < 3) {
      if (lines[j].y - lines[j - 1].y > pitch * 2.2) break;
      if (isNum(lines[j])) { idx.push(j); misses = 0; } else misses++;
      j++;
    }
    const counts = new Map<number, number>();
    for (const k of idx) counts.set(lines[k].nums.length, (counts.get(lines[k].nums.length) ?? 0) + 1);
    const [n, c] = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0];
    const t = c >= 3 ? build(lines, idx, n, h, options) : undefined;
    if (t) { tables.push(t); i = idx[idx.length - 1] + 1; } else i = idx[0] + 1;
  }
  return tables;
}

/** Joins label words, dropping a trailing low-confidence fragment (leader remains read as a word). */
function dropJunkTail(parts: Word[][]): string {
  const flat = parts.flat();
  while (flat.length >= 4 && flat[flat.length - 1].confidence < 30) flat.pop();
  return flat.map(w => w.text).join(' ');
}

function median(a: number[]): number {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
}

function build(lines: NLine[], rowIdx: number[], n: number, h: number, options: { page: number }): Table | undefined {
  const exact = rowIdx.filter(k => lines[k].nums.length === n);
  const centers = Array.from({ length: n }, (_, c) => median(exact.map(k => lines[k].nums[c].box.x + lines[k].nums[c].box.w / 2)));
  // values must sit in their own column: centres at least a text height apart
  for (let c = 1; c < n; c++) if (centers[c] - centers[c - 1] < h * 1.5) return undefined;
  const colWidth = median(centers.slice(1).map((v, c) => v - centers[c]));
  const tol = Math.max(h * 2.5, colWidth * 0.45);
  const aligned = rowIdx;
  const rows = aligned;
  const numLeft = Math.min(...rows.map(k => lines[k].nums[0].box.x)) - 1;
  const labelWords = (l: NLine) => l.words.filter(w => w.box.x + w.box.w <= numLeft + 2 && !(lines[rows[0]] === l && false));
  // label x origin: where the left parts of the rows start
  const starts = rows.map(k => (labelWords(lines[k])[0]?.box.x ?? Infinity)).filter(Number.isFinite);
  const startX = starts.length ? median(starts) : 0;
  const out: Array<{ label: string; vals: string[] }> = [];
  rows.forEach((k, r): void => {
    const from = r === 0 ? Math.max(0, k - 3) : rows[r - 1] + 1;
    const parts: Word[][] = [];
    for (let m = from; m <= k; m++) {
      if (r === 0 && m < k) {
        // above the first row only lines that start where the labels start are part of its label
        const ws = labelWords(lines[m]);
        if (!ws.length || ws[0].box.x > startX + h * 2.5 || isNum(lines[m]) || lines[k].top - lines[m].bottom > h * 2.5) continue;
      }
      if (m < k && isNum(lines[m])) continue;
      const ws = labelWords(lines[m]);
      if (ws.length) parts.push(ws);
    }
    const vals = centers.map(cx => {
      const near = lines[k].nums.filter(w => Math.abs(w.box.x + w.box.w / 2 - cx) <= tol).sort((a, b) => Math.abs(a.box.x + a.box.w / 2 - cx) - Math.abs(b.box.x + b.box.w / 2 - cx))[0];
      return near ? near.text : '';
    });
    if (vals.filter(Boolean).length < n - 1) return;
    out.push({ label: stripLeaders(dropJunkTail(parts)).text.replace(/\s+/g, ' ').trim(), vals });
  });
  // item numbers: a leading 1-2 digit token on most labels becomes its own column
  const stub = out.map(r => /^(\d{1,2})\s+(?=\S)/.exec(r.label));
  const hasStub = stub.filter(Boolean).length >= Math.ceil(out.length * 0.7);
  const items = out.map((r, k) => {
    // leader-stripped sentence labels keep their full stop ("... discolored......")
    if (/^[A-Z\d]/.test(r.label) && r.label.split(/\s+/).length >= 7 && !/[.:;]$/.test(r.label)) r = { ...r, label: `${r.label}.` };
    let item = '';
    let label = r.label;
    if (hasStub && stub[k]) { item = stub[k]![1]; label = label.slice(stub[k]![0].length); }
    return { item, label, vals: r.vals };
  });
  if (hasStub) {
    // OCR reads a footnote mark glued to the first number ("11"): numbers run 1, 2, 3, ...
    const nums = items.map(r => Number(r.item));
    for (let k = 0; k < items.length; k++) {
      const next = nums[k + 1];
      if (items[k].item.length === 2 && items[k].item[0] === items[k].item[1] && next === Number(items[k].item[0]) + 1) items[k].item = items[k].item[0];
    }
  }
  const cols = (hasStub ? 2 : 1) + n;
  const raw = items.map(r => [...(hasStub ? [r.item] : []), r.label, ...r.vals]);
  const numericCols = Array.from({ length: cols }, (_, c) => c >= cols - n);
  const repaired = raw.map(r => [...r]);
  numericCols.forEach((isN, c) => { if (isN) repairDecimals(raw.map(r => r[c])).forEach((v, k) => { repaired[k][c] = v; }); });
  const cells: Cell[][] = repaired.map((r, k) => r.map((v, c) => {
    const cell = makeCell(v, numericCols[c]);
    if (v !== raw[k][c] && cell.raw === undefined) cell.raw = raw[k][c];
    return cell;
  }));
  const header = unitsHeader(lines, rows[0], centers, cols - n, h);
  const box = unionBox(rows.map(k => lines[k].words.length ? unionBox(lines[k].words.map(w => w.box)) : { x: 0, y: 0, w: 0, h: 0 }));
  const all = cells.flat().filter(c => c.kind !== 'empty');
  return {
    page: options.page,
    pages: [options.page],
    box,
    columnCount: cols,
    headerRows: header.some(Boolean) ? [header] : [],
    header: header.some(Boolean) ? header : [],
    rows: cells,
    continued: false,
    columnEdges: Array.from({ length: cols }, (_, c) => [c < cols - n ? 0 : centers[c - (cols - n)] - 5, c < cols - n ? 0 : centers[c - (cols - n)] + 5] as [number, number]),
    numericShare: all.length ? Math.round((all.filter(x => x.kind !== 'text').length / all.length) * 1000) / 1000 : 0,
  };
}

/** Unit words ("Pounds.", "Per cent.") printed just above the first row, one per value column. */
function unitsHeader(lines: NLine[], first: number, centers: number[], lead: number, h: number): string[] {
  const UNIT = /^(?:pounds?\.?|per|cent\.?|lbs?\.?|percent|%|inches|feet|bushels?\.?)$/i;
  const cand = lines.slice(Math.max(0, first - 2), first + 1).flatMap(l => l.words).filter(w => UNIT.test(w.text.replace(/[|\[\]()]/g, '')));
  if (cand.length < Math.ceil(centers.length / 2)) return [];
  const half = Math.max(h * 2, median(centers.slice(1).map((v, c) => v - centers[c])) / 2);
  const cells = centers.map(cx => cand.filter(w => Math.abs(w.box.x + w.box.w / 2 - cx) <= half).sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x).map(w => w.text.replace(/[|\[\]()]/g, '')).join(' ').trim());
  const fixed = cells.map(t => (/^cent\.?$/i.test(t) ? 'Per cent.' : t));
  if (fixed.filter(Boolean).length < Math.ceil(centers.length / 2)) return [];
  return [...Array.from({ length: lead }, () => ''), ...fixed];
}
