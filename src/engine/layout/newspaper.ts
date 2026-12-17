/**
 * Newspaper column detector: finds the equal-width text columns of a
 * broadsheet scan from the page bitmap alone. Columns on a newspaper page are
 * separated by thin vertical rules (and white gutters); headlines, ads and
 * pictures break a rule for a stretch, speckle and a tilt blur it. So the
 * rules are not looked for as unbroken lines but as narrow peaks in the
 * vertical ink profile, and the peaks must form a regular lattice (columns of
 * one width), which a stray word-gap or a picture edge does not.
 *
 * Pure TypeScript. Input is a grey page already levelled (see imaging/skew);
 * output is in page points, origin left.
 */
import type { Word } from '../doc/model';
import type { GrayImage } from '../imaging/gray';

export interface NewspaperColumns {
  /** x (points) of every gutter between neighbouring columns, left to right. */
  gutters: number[];
  /** Column width on the lattice, points. */
  period: number;
  /** x (points) of the left edge of the first and the right edge of the last column. */
  left: number;
  right: number;
  /** Gutters found as real peaks (the others are filled in on the lattice). */
  measured: number;
}

export interface NewspaperOptions {
  /** Fewest columns for a page to count as a newspaper. Default 4. */
  minColumns?: number;
  /** Ink level below which a pixel is ink. Default 150. */
  threshold?: number;
  /** x positions (points) of vertical rules already found on the page image; each counts as a gutter peak. */
  ruleXs?: readonly number[];
}

export interface Peak { x: number; s: number }

/** Column gutters of a broadsheet page, or undefined when the page does not look like one. Needs the page bitmap, the OCR words, or both. */
export function detectNewspaperColumns(gray: GrayImage | undefined, words: readonly Word[] = [], pageWidth?: number, pageHeight?: number, options: NewspaperOptions = {}): NewspaperColumns | undefined {
  const minColumns = options.minColumns ?? 4;
  const pw = pageWidth ?? (gray ? gray.width * 72 / gray.dpi : 0);
  const ph = pageHeight ?? (gray ? gray.height * 72 / gray.dpi : 0);
  if (pw < 800 || ph < 1000) return undefined; // not broadsheet sized (letter and A4 pages never are)
  const peaks: Peak[] = [];
  if (gray) peaks.push(...rulePeaks(gray, options.threshold ?? 150));
  for (const x of options.ruleXs ?? []) peaks.push({ x, s: 0.3 });
  const gap = words.length >= 400 ? wordGapScore(words, pw, ph) : undefined;
  if (gap) peaks.push(...wordGapPeaks(words, pw, ph));
  // peaks from the two sources that sit on the same gutter count once
  peaks.sort((a, b) => a.x - b.x);
  const merged: Peak[] = [];
  for (const p of peaks) {
    const last = merged[merged.length - 1];
    if (last && p.x - last.x <= 5) { if (p.s > last.s) merged[merged.length - 1] = { x: (p.x + last.x) / 2, s: p.s }; } else merged.push(p);
  }
  if (merged.length < minColumns - 1) return undefined;
  // A weaker trace of a gutter: words are clear there through at least 40% of the text stretches, and clearly more often than on either side.
  const weak = gap ? (x: number) => {
    const c = Math.round(x);
    let m = 0;
    for (let i = c - 3; i <= c + 3; i++) m = Math.max(m, gap[i] ?? 0);
    return m >= 0.4 && m - (surround(gap, c - 2, c + 2, 'max') + surround(gap, c - 2, c + 2, 'min')) / 2 >= 0.25;
  } : undefined;
  return fitLattice(merged, pw, minColumns, weak);
}

/** Narrow vertical ink peaks (printed column rules), as strength = excess ink share of the text band. */
export function rulePeaks(gray: GrayImage, thr = 150): Peak[] {
  const { width: W, height: H, dpi, data } = gray;
  const k = 72 / dpi; // pixel -> point
  // Text band: leave the margins out (scanner speckle and archive stamps live there).
  const yTop = Math.round(H * 0.07), yBot = Math.round(H * 0.97);
  const band = yBot - yTop;
  const prof = new Float64Array(W);
  for (let y = yTop; y < yBot; y++) {
    const row = y * W;
    for (let x = 0; x < W; x++) if (data[row + x] < thr) prof[x]++;
  }
  // A rule is a narrow excess over the ink level around it.
  const half = Math.max(3, Math.round(6 / k)); // neighbourhood half-width, 6 pt
  const base = rollingMedian(prof, half);
  const w1 = Math.max(1, Math.round(1.5 / k)); // pixels around the peak that carry the rule
  const score = new Float64Array(W);
  for (let x = 0; x < W; x++) {
    let best = 0;
    for (let a = Math.max(0, x - w1); a <= Math.min(W - 1, x + w1); a++) best = Math.max(best, prof[a]);
    score[x] = (best - base[x]) / band;
  }
  const floor = 0.1;
  const peaks: Peak[] = [];
  const reach = Math.round(8 / k);
  for (let x = 1; x < W - 1; x++) {
    if (score[x] < floor) continue;
    let top = true;
    for (let a = Math.max(0, x - reach); a <= Math.min(W - 1, x + reach); a++) if (score[a] > score[x] || (score[a] === score[x] && a < x)) { top = false; break; }
    if (top) peaks.push({ x: x * k, s: score[x] });
  }
  return peaks;
}

/**
 * Narrow strips that no word covers through a good share of the page's text stretches
 * (80 pt windows), standing out against empty-looking surroundings on both sides.
 * Catches columns separated by white gutters alone or by rules too faint for the bitmap profile.
 */
export function wordGapPeaks(words: readonly Word[], pageWidth: number, pageHeight: number): Peak[] {
  const score = wordGapScore(words, pageWidth, pageHeight);
  if (!score) return [];
  const W = score.length;
  const peaks: Peak[] = [];
  for (let x = 4; x < W - 4;) {
    if (score[x] < 0.28) { x++; continue; }
    const s0 = x;
    let top = 0;
    while (x < W - 4 && score[x] >= 0.28) { top = Math.max(top, score[x]); x++; }
    if (x - s0 > 18) continue; // a wide clear stretch is a margin or a blank, not a gutter
    if (surround(score, s0, x) > 0.15) continue; // must stand out against covered strips on both sides
    peaks.push({ x: (s0 + x) / 2, s: top * 0.4 });
  }
  return peaks;
}

/** Mean clear share of the strips 8 to 20 pt either side of [a, b): the larger side, or the smaller with `min`. */
function surround(score: ArrayLike<number>, a: number, b: number, pick: 'max' | 'min' = 'max'): number {
  const side = (lo: number, hi: number) => { let t = 0, n = 0; for (let i = Math.max(0, lo); i <= Math.min(score.length - 1, hi); i++) { t += score[i]; n++; } return n ? t / n : 1; };
  return pick === 'max' ? Math.max(side(a - 20, a - 8), side(b + 8, b + 20)) : Math.min(side(a - 20, a - 8), side(b + 8, b + 20));
}

/** Share of text stretches in which each x (points) is free of words; undefined when the page has too little text. */
export function wordGapScore(words: readonly Word[], pageWidth: number, pageHeight: number): Float64Array | undefined {
  const real = words.filter(w => w.text.trim().length > 0 && w.box.w > 0);
  const W = Math.ceil(pageWidth) + 2;
  const winH = 80, step = 40;
  const clear = new Float64Array(W);
  let wins = 0;
  const occ = new Uint8Array(W);
  for (let y0 = pageHeight * 0.07; y0 + winH <= pageHeight * 0.97; y0 += step) {
    const sel = real.filter(w => w.box.y + w.box.h / 2 >= y0 && w.box.y + w.box.h / 2 < y0 + winH);
    if (sel.length < 20) continue;
    wins++;
    occ.fill(0);
    for (const w of sel) for (let x = Math.max(0, Math.floor(w.box.x)); x <= Math.min(W - 1, Math.floor(w.box.x + w.box.w)); x++) occ[x] = 1;
    for (let x = 0; x < W; x++) if (!occ[x]) clear[x]++;
  }
  if (wins < 6) return undefined;
  return Float64Array.from(clear, v => v / wins);
}

/** Finds the equal-spacing run of peaks that explains the most rules; null-ish result when fewer than a newspaper's worth. */
export function fitLattice(peaks: Array<{ x: number; s: number }>, pageWidth: number, minColumns: number, weak?: (x: number) => boolean): NewspaperColumns | undefined {
  const xs = peaks.map(p => p.x);
  let best: { period: number; origin: number; matched: number[]; score: number } | undefined;
  const lo = pageWidth * 0.07, hi = pageWidth * 0.4;
  const periods = new Set<number>();
  for (let i = 0; i < xs.length; i++) {
    for (let j = i + 1; j < xs.length; j++) {
      const d = xs[j] - xs[i];
      for (let m = 1; m <= 3; m++) {
        const p = d / m;
        if (p >= lo && p <= hi) periods.add(Math.round(p * 2) / 2);
      }
    }
  }
  for (const p of periods) {
    const tol = Math.max(3, p * 0.045);
    for (const origin of xs) {
      // lattice points origin + i * p, i any integer; a point is matched by the nearest peak within tol
      const matched = new Map<number, number>();
      for (let idx = 0; idx < xs.length; idx++) {
        const i = Math.round((xs[idx] - origin) / p);
        if (Math.abs(xs[idx] - (origin + i * p)) <= tol) {
          const prev = matched.get(i);
          if (prev === undefined || peaks[idx].s > peaks[prev].s) matched.set(i, idx);
        }
      }
      if (matched.size < minColumns - 1) continue;
      const idxs = [...matched.keys()].sort((a, b) => a - b);
      // the matched rules must sit in one run: gaps of at most one missing rule
      const span = idxs[idxs.length - 1] - idxs[0] + 1;
      if (matched.size < span - Math.floor(span / 3)) continue;
      const strength = [...matched.values()].reduce((s, pi) => s + peaks[pi].s, 0);
      const score = matched.size * 10 + strength;
      if (!best || score > best.score || (score === best.score && p > best.period)) best = { period: p, origin, matched: [...matched.values()].map(pi => peaks[pi].x), score };
    }
  }
  if (!best) return undefined;
  // Refit the lattice on the matched peaks (least squares) and fill the interior.
  const { period, origin } = best;
  const indexed = best.matched.map(x => ({ i: Math.round((x - origin) / period), x })).sort((a, b) => a.i - b.i);
  const n = indexed.length;
  const mi = indexed.reduce((s, v) => s + v.i, 0) / n;
  const mx = indexed.reduce((s, v) => s + v.x, 0) / n;
  let num = 0, den = 0;
  for (const v of indexed) { num += (v.i - mi) * (v.x - mx); den += (v.i - mi) ** 2; }
  const p = den > 0 ? num / den : period;
  const o = mx - p * mi;
  const i0 = indexed[0].i, i1 = indexed[n - 1].i;
  const gutters: number[] = [];
  for (let i = i0; i <= i1; i++) gutters.push(round(o + i * p));
  // The lattice reaches past the measured gutters only where a weaker trace of a gutter sits on a lattice point (ads and pictures hide the rest).
  if (weak) {
    for (let i = i0 - 1; o + i * p > p * 0.6 && weak(o + i * p); i--) gutters.unshift(round(o + i * p));
    for (let i = i1 + 1; o + i * p < pageWidth - p * 0.6 && weak(o + i * p); i++) gutters.push(round(o + i * p));
  }
  // Gutters between the first and the last one found.
  // A lattice point hugging the page edge is the margin, not a gutter.
  const inner = gutters.filter(x => x >= p * 0.6 && pageWidth - x >= p * 0.6);
  if (inner.length + 1 < minColumns) return undefined;
  return { gutters: inner, period: round(p), left: Math.max(0, round(inner[0] - p)), right: Math.min(round(pageWidth), round(inner[inner.length - 1] + p)), measured: n };
}

function round(n: number): number {
  return Math.round(n * 10) / 10;
}

function rollingMedian(a: Float64Array, half: number): Float64Array {
  const out = new Float64Array(a.length);
  const win: number[] = [];
  for (let i = 0; i < a.length; i++) {
    win.length = 0;
    for (let j = Math.max(0, i - half); j <= Math.min(a.length - 1, i + half); j++) win.push(a[j]);
    win.sort((x, y) => x - y);
    out[i] = win[win.length >> 1];
  }
  return out;
}
