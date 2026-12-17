/**
 * Running headers, running footers and printed page numbers.
 * Repeated top/bottom lines are "furniture": they are not headings and not body text.
 */
import { median, normKey, similarity, type StructLine } from './lines';
import type { StructurePage } from './types';

export interface Furniture {
  /** Per page (same order as the input pages): lines to ignore as headings and body text. */
  skip: Set<StructLine>[];
  /** Per page: the page number printed on it (arabic digits or lowercase roman), when read. */
  printed: (string | undefined)[];
}

const NUM_ONLY = /^\W*(\d{1,3}|[ivxlc]{1,7})\W*$/i;
const NUM_LEAD = /^\W{0,2}(\d{1,3})[\s.,:;|-]+(\p{L}.{3,})$/u;
const NUM_TRAIL = /^(.{4,}?\p{L})[\s.,:;|-]+(\d{1,3})\W{0,2}$/u;

interface Candidate { page: number; line: StructLine; stripped: string; num?: string; zone: 'top' | 'bottom' }

const ROMAN = /^(?=.)(c{0,3})(xc|xl|l?x{0,3})(ix|iv|v?i{0,3})$/i;
export function isRoman(s: string): boolean { return ROMAN.test(s); }

export function detectFurniture(pages: readonly StructurePage[], lines: readonly StructLine[][]): Furniture {
  const skip = pages.map(() => new Set<StructLine>());
  const printedRaw: (string | undefined)[] = pages.map(() => undefined);
  const cands: Candidate[] = [];
  pages.forEach((page, pi) => {
    const ls = lines[pi];
    const H = page.height;
    for (const line of ls) {
      const cy = line.box.y + line.box.h / 2;
      // Top/bottom of the page: the first and last two text rows count too (scans have wide margins).
      const rows = [...new Set(ls.map(l => l.row))].sort((a, b) => a - b);
      const rank = rows.indexOf(line.row);
      const fixedZone = cy < H * 0.13 ? 'top' : cy > H * 0.88 ? 'bottom' : undefined;
      const rankZone = rank < 2 ? 'top' : rank >= rows.length - 2 ? 'bottom' : undefined;
      // A row at the very edge of the text counts only when it stands apart from the body (scans have wide margins).
      let apart = false;
      if (!fixedZone && rankZone) {
        const others = ls.filter(l => l.row !== line.row);
        const nearest = rankZone === 'top'
          ? others.filter(l => l.box.y > line.box.y).sort((a, b) => a.box.y - b.box.y)[0]
          : others.filter(l => l.box.y < line.box.y).sort((a, b) => b.box.y - a.box.y)[0];
        apart = !nearest || Math.abs(rankZone === 'top' ? nearest.box.y - (line.box.y + line.box.h) : line.box.y - (nearest.box.y + nearest.box.h)) > line.height * 1.2;
      }
      const zone = fixedZone ?? (apart ? rankZone : undefined);
      if (!zone) continue;
      const text = line.text.trim();
      let stripped = text;
      let num: string | undefined;
      let m: RegExpExecArray | null;
      if ((m = NUM_ONLY.exec(text))) { stripped = ''; num = m[1]; }
      else if ((m = NUM_LEAD.exec(text))) { stripped = m[2]; num = m[1]; }
      else if ((m = NUM_TRAIL.exec(text))) { stripped = m[1]; num = m[2]; }
      cands.push({ page: pi, line, stripped, num, zone });
    }
  });
  // Pure page numbers are always furniture.
  for (const c of cands) {
    if (c.stripped === '' && c.num) {
      skip[c.page].add(c.line);
      if (printedRaw[c.page] === undefined || c.zone === 'bottom') printedRaw[c.page] = c.num.toLowerCase();
    }
  }
  // Repeated header/footer text across pages.
  const need = pages.length <= 4 ? 2 : Math.max(3, Math.min(6, Math.round(pages.length * 0.12)));
  // Chapter and part headings look alike on purpose; they are never running headers.
  const texts = cands.filter(c => c.stripped && normKey(c.stripped).length >= 4 && !/^(chapter|part|book|section|article|appendix|lesson)\b/i.test(c.stripped.trim()));
  const used = new Set<Candidate>();
  for (const c of texts) {
    if (used.has(c)) continue;
    const group = texts.filter(o => !used.has(o) && o.zone === c.zone && (o === c || similarity(o.stripped, c.stripped) >= 0.8));
    const pagesIn = new Set(group.map(g => g.page));
    if (pagesIn.size >= need) {
      for (const g of group) {
        used.add(g);
        skip[g.page].add(g.line);
        if (g.num && (printedRaw[g.page] === undefined)) printedRaw[g.page] = g.num.toLowerCase();
      }
    }
  }
  // A lone number printed beside a header the matcher kept (OCR splits "12" off): covered by NUM_ONLY above.
  return { skip, printed: smoothPrinted(printedRaw) };
}

/** Fix OCR slips and fill gaps so printed page numbers follow `physical + offset`. */
export function smoothPrinted(raw: (string | undefined)[]): (string | undefined)[] {
  const n = raw.length;
  const offsets: (number | undefined)[] = raw.map((r, i) => (r && /^\d+$/.test(r) ? Number(r) - (i + 1) : undefined));
  // Printed numbers grow with the page: keep the longest increasing run of readings, drop OCR slips.
  const idx = offsets.map((o, i) => (o === undefined ? -1 : i)).filter(i => i >= 0);
  const val = (i: number) => Number(raw[i]);
  const best: number[] = idx.map(() => 1);
  const prev: number[] = idx.map(() => -1);
  for (let a = 0; a < idx.length; a++) for (let b = 0; b < a; b++) if (val(idx[b]) < val(idx[a]) && best[b] + 1 > best[a]) { best[a] = best[b] + 1; prev[a] = b; }
  let end = best.indexOf(Math.max(0, ...best));
  const keepSet = new Set<number>();
  while (end >= 0 && idx.length) { keepSet.add(idx[end]); end = prev[end]; }
  idx.forEach(i => { if (!keepSet.has(i)) offsets[i] = undefined; });
  const known = offsets.filter((o): o is number => o !== undefined);
  const result: (string | undefined)[] = raw.map(r => (r && isRoman(r) && !/^\d+$/.test(r) ? r : undefined));
  if (!known.length) return result;
  // Consensus offset in a sliding window of 7 pages; ties go to the nearest reading.
  const local: (number | undefined)[] = [];
  for (let i = 0; i < n; i++) {
    const win: { o: number; d: number }[] = [];
    for (let j = Math.max(0, i - 3); j < Math.min(n, i + 4); j++) { const o = offsets[j]; if (o !== undefined) win.push({ o, d: Math.abs(j - i) }); }
    if (!win.length) { local.push(undefined); continue; }
    const tally = new Map<number, { n: number; d: number }>();
    for (const w of win) { const t = tally.get(w.o) ?? { n: 0, d: 99 }; t.n++; t.d = Math.min(t.d, w.d); tally.set(w.o, t); }
    local.push([...tally.entries()].sort((a, b) => b[1].n - a[1].n || a[1].d - b[1].d || a[0] - b[0])[0][0]);
  }
  for (let i = 0; i < n; i++) {
    if (result[i]) continue;
    const off = local[i];
    if (off === undefined) continue;
    const value = i + 1 + off;
    if (value >= 1) result[i] = String(value);
  }
  // A page whose own reading disagrees with the local consensus is a misread: consensus wins (done above).
  // Pages before the first number or beyond reach with no neighbours stay undefined.
  return result.map((v, i) => (raw[i] && /^\d+$/.test(raw[i]!) && offsets[i] !== undefined && local[i] === undefined ? raw[i] : v));
}
