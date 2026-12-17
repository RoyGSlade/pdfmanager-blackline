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

