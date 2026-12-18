/**
 * Born-digital equation layout. The text layer of an equation is a pile of glyph boxes; reading order, spacing and
 * stacked parts (fractions, sum limits, hats) have to be rebuilt from geometry:
 *
 *  - rows: the main row is the one with the most ink; a row above or below made of full-size glyphs is a numerator or
 *    denominator ("Ĵ over (N − n)" is written Ĵ/(N − n));
 *  - scripts: smaller glyphs that sit a little above or below the glyph they follow; a subscript and a superscript on
 *    the same base are written subscript first ("pⱼᵀ" not "pᵀⱼ");
 *  - limits: small glyphs far above or below a big operator are its limits: Σ(j=1 to n);
 *  - spacing: a space is written where the typeset gap is a space, never from the word list alone. Binary operators and
 *    relations are always set off; brackets and punctuation hug their neighbours unless the page leaves a real gap.
 *
 * Everything is relative to the equation's own type size, nothing is page or document specific.
 */
import type { Word } from '../doc/model';
import { median, styleOf, type StructLine } from '../outline/lines';
import type { StructurePage } from '../outline/types';

/** One piece of laid-out text. `space` is a space before it; scripts never have one. */
export interface LaidToken { text: string; bold: boolean; italic: boolean; sub: boolean; sup: boolean; space: boolean }

export const ACCENT_MARKS: Record<string, string> = { 'ˆ': '̂', '^': '̂', '˜': '̃', '¯': '̄', 'ˉ': '̄', '‾': '̄', '˙': '̇', '¨': '̈', 'ˇ': '̌', '´': '́', '˘': '̆', '→': '⃗' };

const OPEN = new Set(['(', '[', '{', '⟨', '⌈', '⌊']);
const CLOSE = new Set([')', ']', '}', '⟩', '⌉', '⌋']);
const BIG_OPS = new Set(['Σ', 'Π', '∑', '∏', '∫', '∬', '∭', '∮', '⋃', '⋂']);
const BINARY = new Set(['=', '+', '−', '-', '±', '∓', '×', '÷', '·', '⋅', '∙', '≠', '≈', '≤', '≥', '<', '>', '≡', '∼', '∝', '→', '←', '⇒', '⇔', '∈', '∉', '⊂', '⊆', '∪', '∩', '≪', '≫']);
const TRAILING_PUNCT = /^(?:[,;:!?%]|\.(?!\.))/;

/**
 * Attaches lone accent marks (hat, bar, tilde, dot) to the one-letter word under them on born-digital pages: "J" with "ˆ"
 * above it becomes "Ĵ". Done on the page words so a hat that sits on its own text row never becomes a stray line.
 */
export function attachAccents(page: StructurePage): StructurePage {
  if (page.kind !== 'digital') return page;
  const words = page.words;
  const isAccent = (w: Word) => w.text.length === 1 && ACCENT_MARKS[w.text] !== undefined && w.text !== '→';
  if (!words.some(isAccent)) return page;
  const drop = new Set<number>();
  const text = new Map<number, string>();
  words.forEach((a, ai) => {
    if (!isAccent(a)) return;
    const cx = a.box.x + a.box.w / 2;
    let best = -1, bestD = Infinity;
    words.forEach((l, li) => {
      if (li === ai || !/^\p{L}$/u.test(l.text) || drop.has(li)) return;
      const lcx = l.box.x + l.box.w / 2;
      const d = Math.abs(lcx - cx);
      const rise = l.baseline - a.baseline; // the mark rides higher than the letter's baseline
      if (d <= Math.max(l.box.w, a.box.w) * 0.8 && rise >= -0.1 * l.box.h && rise <= 0.6 * l.box.h && d < bestD) { best = li; bestD = d; }
    });
    if (best >= 0) { text.set(best, ((text.get(best) ?? words[best].text) + ACCENT_MARKS[a.text]).normalize('NFC')); drop.add(ai); }
  });
  if (!drop.size) return page;
  return { ...page, words: words.flatMap((w, i) => (drop.has(i) ? [] : [text.has(i) ? { ...w, text: text.get(i)! } : w])) };
}

interface Tok {
  text: string; x0: number; x1: number; cy: number; base: number; h: number; bold: boolean; italic: boolean;
  delim: 'open' | 'close' | undefined;
  /** 0 main row, -1 row above (numerator), 1 row below (denominator). */
  row: -1 | 0 | 1;
  kind: 'normal' | 'script' | 'limit';
  host?: Tok;
  /** For limits: the operator and whether above. */
  op?: Tok; up?: boolean;
  sub?: boolean; sup?: boolean;
  scripts: Tok[];
  limits: Tok[];
}

/** Lays out the words of `lines` (an equation region). Undefined when the region is not a layout this code understands. */
/** Options for equation layout. */
export interface MathOptions {
  /**
   * Space after a bracket that carries a superscript (`]⁻¹ P`). Off by default: fitted on one file, it fired 8 times there and
   * 0 times on 9 held-out research files (review round 5b), so it waits for evidence before it ships on.
   */
  bracketScriptSpace?: boolean;
}

export interface MathLayout { tokens: LaidToken[]; /** Fractions or operator limits were written on one line. */ stacked: boolean }

export function layoutMath(page: StructurePage, lines: readonly StructLine[], mathOptions: MathOptions = {}): MathLayout | undefined {
  const words = lines.flatMap(l => l.words);
  if (!words.length) return undefined;
  const toks: Tok[] = words.map(w => {
    const st = styleOf(page, w);
    const t = w.text;
    return {
      text: t.replace(/[∑∏µ]/g, c => ({ '∑': 'Σ', '∏': 'Π', 'µ': 'μ' }[c] ?? c)), x0: w.box.x, x1: w.box.x + w.box.w, cy: w.box.y + w.box.h / 2, base: w.baseline, h: w.box.h,
      bold: !!st?.bold, italic: !!st?.italic,
      delim: t.length === 1 ? (OPEN.has(t) ? 'open' : CLOSE.has(t) ? 'close' : undefined) : undefined,
      row: 0, kind: 'normal', scripts: [], limits: [],
    } as Tok;
  }).sort((a, b) => a.x0 - b.x0 || a.cy - b.cy);

  const glyphs = toks.filter(t => !t.delim);
  if (!glyphs.length) return undefined;
  const hs = glyphs.map(t => t.h).sort((a, b) => a - b);
  const H = hs[Math.floor(0.7 * (hs.length - 1))];
  if (!(H > 0)) return undefined;

  // Rows from the full-size glyphs.
  const normal = glyphs.filter(t => t.h >= H * 0.97);
  const clusters: Array<{ cy: number; toks: Tok[]; width: number }> = [];
  for (const t of [...normal].sort((a, b) => a.cy - b.cy)) {
    const c = clusters[clusters.length - 1];
    if (c && t.cy - c.cy <= H * 0.3) { c.toks.push(t); c.width += t.x1 - t.x0; c.cy = median(c.toks.map(x => x.cy)); }
    else clusters.push({ cy: t.cy, toks: [t], width: t.x1 - t.x0 });
  }
  if (!clusters.length) return undefined;
  const main = clusters.reduce((a, b) => (b.width > a.width ? b : a));
  const above = clusters.filter(c => c.cy < main.cy - H * 0.3 && c !== main);
  const below = clusters.filter(c => c.cy > main.cy + H * 0.3 && c !== main);
  if (above.length > 1 || below.length > 1 || above.length + below.length + 1 !== clusters.length) return undefined;
  const rowCy: Record<number, number> = { 0: main.cy, [-1]: above[0]?.cy ?? NaN, 1: below[0]?.cy ?? NaN };
  for (const c of above) c.toks.forEach(t => { t.row = -1; });
  for (const c of below) c.toks.forEach(t => { t.row = 1; });
  const rowBase = (row: number) => {
    const c = row === 0 ? main : row < 0 ? above[0] : below[0];
    return c ? median(c.toks.map(t => t.base)) : main.toks.length ? median(main.toks.map(t => t.base)) : 0;
  };

  // Delimiters take the row whose centre line they are nearest to.
  for (const d of toks.filter(t => t.delim)) {
    let best: -1 | 0 | 1 = 0, bd = Infinity;
    for (const r of [0, -1, 1] as const) {
      if (Number.isNaN(rowCy[r])) continue;
      const dist = Math.abs(d.cy - rowCy[r]);
      if (dist < bd) { bd = dist; best = r; }
    }
    d.row = best;
  }

  // Small glyphs: limits of a big operator, or scripts of the glyph they follow.
  const hosts = toks.filter(t => (t.h >= H * 0.97 || t.delim));
  const ops = hosts.filter(t => BIG_OPS.has(t.text));
  for (const s of toks.filter(t => !t.delim && t.h < H * 0.97)) {
    const mx = (s.x0 + s.x1) / 2;
    const dyMain = s.base - rowBase(0);
    const op = ops.find(o => mx >= o.x0 - (o.x1 - o.x0) * 0.25 && mx <= o.x1 + (o.x1 - o.x0) * 0.25 && Math.abs(s.base - o.base) >= H * 0.7);
    if (op && Math.abs(dyMain) >= H * 0.7) { s.kind = 'limit'; s.op = op; s.up = s.base < op.base; op.limits.push(s); continue; }
    // host: the nearest full-size glyph or bracket whose right edge is at or left of this glyph's middle
    let host: Tok | undefined;
    for (const h of hosts) if (h.x1 <= mx + 0.5 && (!host || h.x1 > host.x1 || (h.x1 === host.x1 && h.x0 > host.x0))) host = h;
    if (!host && !hosts.length) return undefined;
    if (host && s.x0 - host.x1 <= H * 0.6) {
      const dy = s.base - rowBase(host.row);
      if (Math.abs(dy) >= H * 0.18 && Math.abs(dy) < H * 1.3) { s.kind = 'script'; s.host = host; s.sub = dy > 0; s.sup = dy < 0; host.scripts.push(s); continue; }
    }
    // A stray small glyph: set it on the nearest row as an ordinary token.
    s.row = Math.abs(s.cy - rowCy[0]) <= Math.abs(s.cy - (Number.isNaN(rowCy[-1]) ? Infinity : rowCy[-1])) ? 0 : -1;
  }
  // Scripts of scripts are not understood.
  if (toks.some(t => t.kind === 'script' && t.host?.kind === 'script')) return undefined;

  // Items on the main line: atoms with their scripts, stacked fractions, operators with limits.
  interface Item { x0: number; x1: number; toks: LaidAtom[] }
  interface LaidAtom { text: string; x0: number; x1: number; bold: boolean; italic: boolean; scripts: Array<{ text: string; sub: boolean; sup: boolean; x1: number }>; delim?: 'open' | 'close'; frac?: boolean; compound?: boolean }

  const atomOf = (t: Tok): LaidAtom => {
    // sub first when a sub and a sup are stacked on the same base, otherwise left to right
    const ss = [...t.scripts].sort((a, b) => a.x0 - b.x0);
    const subs = ss.filter(s => s.sub), sups = ss.filter(s => s.sup);
    const stacked = subs.length && sups.length && sups.some(p => subs.some(q => Math.abs(p.x0 - q.x0) < H * 0.6));
    const ordered = stacked ? [...subs, ...sups] : ss;
    const merged: LaidAtom['scripts'] = [];
    for (const s of ordered) {
      const last = merged[merged.length - 1];
      if (last && !!last.sub === !!s.sub && !!last.sup === !!s.sup) { last.text += s.text; last.x1 = Math.max(last.x1, s.x1); }
      else merged.push({ text: s.text, sub: !!s.sub, sup: !!s.sup, x1: s.x1 });
    }
    return { text: t.text, x0: t.x0, x1: t.x1, bold: t.bold, italic: t.italic, scripts: merged, delim: t.delim };
  };
  const rowAtoms = (row: -1 | 0 | 1, pred: (t: Tok) => boolean = () => true): Tok[] => toks.filter(t => t.kind === 'normal' && t.row === row && pred(t));

  // Big operators with limits become one atom.
  const opAtom = (o: Tok): LaidAtom => {
    const a = atomOf(o);
    const up = o.limits.filter(l => l.up).sort((p, q) => p.x0 - q.x0).map(l => l.text).join('');
    const down = o.limits.filter(l => !l.up).sort((p, q) => p.x0 - q.x0).map(l => l.text).join('');
    if (up || down) { a.text = `${o.text}(${down}${down && up ? ' to ' : ''}${up})`; a.compound = true; }
    return a;
  };

  const mainToks = rowAtoms(0);
  const upToks = rowAtoms(-1);
  const downToks = rowAtoms(1);
  const items: Item[] = [];
  const chain = (list: Tok[]) => {
    const cl: Tok[][] = [];
    for (const t of [...list].sort((a, b) => a.x0 - b.x0)) {
      const c = cl[cl.length - 1];
      const right = c ? Math.max(...c.flatMap(x => [x.x1, ...x.scripts.map(s => s.x1)])) : 0;
      if (c && t.x0 - right <= H * 1.2) c.push(t); else cl.push([t]);
    }
    return cl;
  };
  const span = (c: Tok[]) => ({ x0: Math.min(...c.map(t => t.x0)), x1: Math.max(...c.flatMap(t => [t.x1, ...t.scripts.map(s => s.x1)])) });
  const upClusters = chain(upToks), downClusters = chain(downToks);
  const usedDown = new Set<Tok[]>();
  const pairedUp = new Set<Tok[]>();
  const fractions: Array<{ num: Tok[]; den: Tok[] }> = [];
  for (const u of upClusters) {
    const us = span(u);
    let best: Tok[] | undefined, bestOv = 0;
    for (const d of downClusters) {
      if (usedDown.has(d)) continue;
      const ds = span(d);
      const ov = Math.min(us.x1, ds.x1) - Math.max(us.x0, ds.x0);
      if (ov > bestOv) { bestOv = ov; best = d; }
    }
    if (best && bestOv >= Math.min(us.x1 - us.x0, span(best).x1 - span(best).x0) * 0.3) { usedDown.add(best); pairedUp.add(u); fractions.push({ num: u, den: best }); }
  }
  const strays = [...upClusters.filter(c => !pairedUp.has(c)), ...downClusters.filter(c => !usedDown.has(c))].flat();

  const wrap = (c: Tok[]): LaidAtom[] => {
    const atoms = c.map(t => (BIG_OPS.has(t.text) ? opAtom(t) : atomOf(t)));
    const bracketed = atoms.length > 0 && atoms[0].delim === 'open' && atoms[atoms.length - 1].delim === 'close' && (() => {
      let depth = 0;
      for (let i = 0; i < atoms.length; i++) {
        if (atoms[i].delim === 'open') depth++; else if (atoms[i].delim === 'close') depth--;
        if (depth === 0 && i < atoms.length - 1) return false;
      }
      return true;
    })();
    const simple = atoms.length === 1 || bracketed;
    if (simple) return atoms;
    return [{ text: '(', x0: atoms[0].x0, x1: atoms[0].x0, bold: false, italic: false, scripts: [], delim: 'open' }, ...atoms, { text: ')', x0: atoms[atoms.length - 1].x1, x1: atoms[atoms.length - 1].x1, bold: false, italic: false, scripts: [], delim: 'close' }];
  };

  for (const t of [...mainToks, ...strays]) {
    if (t.kind !== 'normal') continue;
    const a = BIG_OPS.has(t.text) ? opAtom(t) : atomOf(t);
    items.push({ x0: a.x0, x1: Math.max(a.x1, ...a.scripts.map(s => s.x1)), toks: [a] });
  }
  for (const f of fractions) {
    const n = wrap(f.num), d = wrap(f.den);
    const s1 = span(f.num), s2 = span(f.den);
    const slash: LaidAtom = { text: '/', x0: 0, x1: 0, bold: false, italic: false, scripts: [], frac: true };
    items.push({ x0: Math.min(s1.x0, s2.x0), x1: Math.max(s1.x1, s2.x1), toks: [...n, slash, ...d] });
  }
  items.sort((a, b) => a.x0 - b.x0);

  // Spacing and flattening.
  const out: LaidToken[] = [];
  type Prev = { atom: LaidAtom; right: number; unary: boolean };
  let prev: Prev | undefined;
  for (const item of items) {
    item.toks.forEach((a, i) => {
      const gap = i === 0 ? item.x0 - (prev?.right ?? item.x0) : a.x0 - (prev?.right ?? a.x0);
      const space = prev ? spaceBetween(prev, a, gap, H, mathOptions) : false;
      out.push({ text: a.text, bold: a.bold, italic: a.italic, sub: false, sup: false, space });
      for (const s of a.scripts) out.push({ text: s.text, bold: a.bold, italic: a.italic, sub: s.sub, sup: s.sup, space: false });
      prev = { atom: a, right: Math.max(a.x1, ...a.scripts.map(s => s.x1)), unary: isUnaryAfter(prev, a) };
    });
    if (prev) prev = { ...prev, right: Math.max(prev.right, item.x1) };
  }
  return out.length ? { tokens: out, stacked: fractions.length > 0 || ops.some(o => o.limits.length > 0) || strays.length > 0 } : undefined;
}

function isBinaryAtom(a: { text: string; scripts: unknown[] }): boolean {
  return a.scripts.length === 0 && BINARY.has(a.text);
}

/** True when `a` is a sign in front of an operand ("−x", "(−1"), so no space follows it. */
function isUnaryAfter(prev: { atom: { text: string; delim?: string; scripts: unknown[] }; unary: boolean } | undefined, a: { text: string; scripts: unknown[] }): boolean {
  if (!/^[−+±∓-]$/.test(a.text) || a.scripts.length) return false;
  if (!prev) return true;
  const p = prev.atom;
  return p.delim === 'open' || isBinaryAtom(p) || p.text === ',' || p.text === ';';
}

function spaceBetween(prev: { atom: { text: string; delim?: string; frac?: boolean; scripts: unknown[] }; unary: boolean } | undefined, a: { text: string; delim?: string; frac?: boolean; scripts: unknown[] }, gap: number, H: number, mathOptions: MathOptions = {}): boolean {
  if (!prev) return false;
  const p = prev.atom;
  if (a.frac || p.frac) return false;
  if (p.delim === 'open') return false;
  if (prev.unary) return false;
  if (a.delim === 'close' || TRAILING_PUNCT.test(a.text)) return gap >= H * 0.45;
  if (/[,;]$/.test(p.text)) return true;
  if (isUnaryAfter(prev, a)) return true;
  if (isBinaryAtom(a) || isBinaryAtom(p)) return true;
  if (mathOptions.bracketScriptSpace && p.delim === 'close' && p.scripts.length > 0) return true;
  return gap >= H * 0.18;
}
