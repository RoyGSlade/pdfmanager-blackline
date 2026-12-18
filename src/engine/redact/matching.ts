/** Finding targets in page text and in OCR words, and the boxes they occupy. */
import { groupWordsIntoLines, type Word } from '../doc/model';
import type { UserRect } from './geometry';
import { findMatches, type RedactTarget } from './patterns';
import { RUN_PAD, textView, type Glyph } from './textmap';

export const pad = (r: UserRect, by: number): UserRect => [r[0] - by, r[1] - by, r[2] + by, r[3] + by];

/** Merges the boxes of matched glyphs into one box per line of text. */
export function lineBoxes(glyphs: Glyph[]): UserRect[] {
  const sorted = [...glyphs].sort((a, b) => b.baseline - a.baseline || a.box[0] - b.box[0]);
  const lines: { base: number; size: number; rect: UserRect }[] = [];
  for (const g of sorted) {
    const line = lines.find(l => Math.abs(l.base - g.baseline) <= 0.5 * Math.max(l.size, g.size, 1));
    if (line) {
      line.rect = [Math.min(line.rect[0], g.box[0]), Math.min(line.rect[1], g.box[1]), Math.max(line.rect[2], g.box[2]), Math.max(line.rect[3], g.box[3])];
    } else lines.push({ base: g.baseline, size: g.size, rect: [...g.box] as UserRect });
  }
  // Wider than the glyph boxes: ascenders, descenders and accents can reach past the font's nominal ascent and descent.
  return lines.map(l => {
    const v = Math.max(1, 0.15 * l.size);
    return [l.rect[0] - RUN_PAD, l.rect[1] - v, l.rect[2] + RUN_PAD, l.rect[3] + v] as UserRect;
  });
}

export interface MatchSet { target: RedactTarget; glyphs: Glyph[]; text: string }

export function matchGlyphs(glyphs: Glyph[], targets: RedactTarget[]): MatchSet[] {
  const out: MatchSet[] = [];
  const covered = new Set<Glyph>();
  for (const compact of [false, true]) {
    const { text, map } = textView(glyphs, compact);
    for (const target of targets) {
      for (const [a, b] of findMatches(target, text)) {
        const hit = new Set<Glyph>();
        for (let i = a; i < b; i++) if (map[i] >= 0) hit.add(glyphs[map[i]]);
        if (!hit.size) continue;
        // A match already found in the spaced view is not counted again in the compact view.
        if (compact && [...hit].every(g => covered.has(g))) continue;
        [...hit].forEach(g => covered.add(g));
        out.push({ target, glyphs: [...hit], text: text.slice(a, b).replace(/\n/g, ' ') });
      }
    }
  }
  return out;
}

const alnum = (ch: string) => /[\p{L}\p{N}]/u.test(ch);

/** How many character errors a keyword of this length may have when it is read from pixels. */
export const fuzzyBudget = (len: number) => (len < 5 ? 0 : Math.floor(len * 0.3));

/**
 * Best approximate occurrences of `needle` inside `hay` (both already compact), as [start, end) ranges with at most
 * `budget` insertions, deletions or substitutions. Local minima only, so one misread word gives one range.
 */
export function approxFind(needle: string, hay: string, budget: number): [number, number][] {
  const n = needle.length, m = hay.length;
  if (!n || !m || n - budget > m) return [];
  let prev = new Array<number>(m + 1).fill(0);
  let prevStart = Array.from({ length: m + 1 }, (_, j) => j);
  for (let i = 1; i <= n; i++) {
    const cur = new Array<number>(m + 1);
    const curStart = new Array<number>(m + 1);
    cur[0] = i; curStart[0] = 0;
    for (let j = 1; j <= m; j++) {
      const sub = prev[j - 1] + (needle[i - 1] === hay[j - 1] ? 0 : 1);
      const del = prev[j] + 1;
      const ins = cur[j - 1] + 1;
      if (sub <= del && sub <= ins) { cur[j] = sub; curStart[j] = prevStart[j - 1]; }
      else if (del <= ins) { cur[j] = del; curStart[j] = prevStart[j]; }
      else { cur[j] = ins; curStart[j] = curStart[j - 1]; }
    }
    prev = cur; prevStart = curStart;
  }
  const cost = prev, startAt = prevStart;
  const out: [number, number][] = [];
  let lastCost = 0;
  for (let j = 1; j <= m; j++) {
    if (cost[j] > budget) continue;
    if ((j > 1 && cost[j - 1] < cost[j]) || (j < m && cost[j + 1] < cost[j])) continue;
    const start = startAt[j];
    if (j - start < Math.max(2, n - budget)) continue;
    const last = out[out.length - 1];
    if (last && start < last[1]) {
      if (cost[j] >= lastCost) continue;
      out.pop();
    }
    out.push([start, j]);
    lastCost = cost[j];
  }
  return out;
}

/**
 * Words read from pixels are often a letter or two off ("ADJUSTMENT" read as "ADIUGTMENT"); a redaction that only hits exact
 * spellings leaves those words readable. Keywords (not numbers or expressions) are therefore also matched approximately,
 * line by line, and the near-miss words are covered too. It can cover a similar-looking neighbour: the safe direction.
 */
export function fuzzyOcrMatches(words: Word[], targets: RedactTarget[]): { target: RedactTarget; words: Word[]; text: string }[] {
  const out: { target: RedactTarget; words: Word[]; text: string }[] = [];
  const lines = groupWordsIntoLines(words);
  for (const target of targets) {
    if (target.kind !== 'keyword') continue;
    const needle = [...target.label.toLowerCase()].filter(alnum).join('');
    const budget = fuzzyBudget(needle.length);
    if (!budget) continue;
    for (const line of lines) {
      let hay = '';
      const owner: number[] = [];
      line.words.forEach((w, wi) => { for (const ch of w.text.toLowerCase()) if (alnum(ch)) { hay += ch; owner.push(wi); } });
      for (const [a, b] of approxFind(needle, hay, budget)) {
        const idx = new Set<number>();
        for (let i = a; i < b; i++) idx.add(owner[i]);
        if (!idx.size) continue;
        const ws = [...idx].sort((x, y) => x - y).map(i => line.words[i]);
        out.push({ target, words: ws, text: ws.map(w => w.text).join(' ') });
      }
    }
  }
  return out;
}

export function ocrMatches(words: Word[], targets: RedactTarget[]): { target: RedactTarget; words: Word[]; text: string }[] {
  const out: { target: RedactTarget; words: Word[]; text: string }[] = [];
  const lines = groupWordsIntoLines(words);
  const covered = new Set<Word>();
  for (const compact of [false, true]) {
    let text = '';
    const map: number[] = [];
    const flat: Word[] = [];
    for (const line of lines) {
      line.words.forEach((w, i) => {
        if (i > 0 && !compact) { text += ' '; map.push(-1); }
        for (const ch of w.text) { text += ch; map.push(flat.length); }
        flat.push(w);
      });
      text += '\n'; map.push(-1);
    }
    for (const target of targets) {
      for (const [a, b] of findMatches(target, text)) {
        const ws = new Set<Word>();
        for (let i = a; i < b; i++) if (map[i] >= 0) ws.add(flat[map[i]]);
        if (!ws.size || (compact && [...ws].every(w => covered.has(w)))) continue;
        ws.forEach(w => covered.add(w));
        out.push({ target, words: [...ws], text: text.slice(a, b) });
      }
    }
  }
  return out;
}

