/**
 * Character-level text repair for old books and OCR: ligatures, long s,
 * odd spaces, quote and dash repair, and dictionary-checked OCR confusions.
 * Pure functions, deterministic.
 */
import { isKnownWord } from './lexicon';

const LIGATURES: Record<string, string> = {
  'ﬀ': 'ff', 'ﬁ': 'fi', 'ﬂ': 'fl', 'ﬃ': 'ffi', 'ﬄ': 'ffl', 'ﬅ': 'st', 'ﬆ': 'st',
  'Ĳ': 'IJ', 'ĳ': 'ij', 'ſ': 's', 'ẞ': 'SS',
};

/** Characters that are layout noise in running text and are removed outright. */
const NOISE = /[­​-‍⁠﻿\u0000-\u0008\u000b\u000c\u000e-\u001f]/g;

/** Ligatures, long s, soft hyphens, odd spaces and dash/quote forms. Never joins or splits lines. */
export function normalizeChars(text: string): string {
  let out = text.normalize('NFC');
  out = out.replace(/[ﬀ-ﬆĲĳſẞ]/g, c => LIGATURES[c] ?? c);
  out = out.replace(NOISE, '');
  out = out.replace(/[  -   　\t]/g, ' ');
  // dashes: figure dash and non-breaking hyphen become hyphen; two or three hyphens or a spaced hyphen become an em dash
  out = out.replace(/[‐‑‒]/g, '-');
  out = out.replace(/(?<=\w)\s?-{2,3}\s?(?=\w)/g, '—');
  out = out.replace(/(?<=[\w.,;:!?"'”’)])\s+-{1,3}\s+(?=[\w"'“‘(])/g, ' — ');
  // OCR renders curly double quotes as pairs of single marks
  out = out.replace(/``/g, '“').replace(/''/g, '”');
  out = out.replace(/,,/g, '„');
  // guillemets in English text are OCR's reading of curly double quotes
  if (!/[«»]\S*\s*[àâçéèêëîïôùûœ]/i.test(out)) out = out.replace(/«/g, '“').replace(/»/g, '”');
  out = out.replace(/[ ]{2,}/g, ' ');
  return out;
}

/** Straight quotes to curly ones by position; apostrophes inside words become right single quotes. */
export function curlyQuotes(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const prev = i > 0 ? text[i - 1] : '';
    const next = i + 1 < text.length ? text[i + 1] : '';
    const opensAfter = prev === '' || /[\s([{—–-]/.test(prev) || /[“‘]/.test(prev);
    if (c === '"') out += opensAfter && next !== '' && !/\s/.test(next) ? '“' : '”';
    else if (c === "'") {
      if (/[A-Za-z]/.test(prev) && /[A-Za-z]/.test(next)) out += '’';
      else if (opensAfter && next !== '' && !/\s/.test(next)) out += '‘';
      else out += '’';
    } else out += c;
  }
  return out;
}

/**
 * Makes quotes balanced inside one paragraph for text-to-speech: if the
 * paragraph opens more double quotes than it closes (or the reverse), the
 * stray marks are removed. A voice does not need the marks, a linter does not
 * like them dangling.
 */
export function balanceQuotes(paragraph: string): string {
  let s = paragraph.replace(/"/g, m => m); // placeholder to keep structure explicit
  const opens = (s.match(/“/g) ?? []).length;
  const closes = (s.match(/”/g) ?? []).length;
  const straight = (s.match(/"/g) ?? []).length;
  if (straight % 2 === 1) s = s.replace(/"/g, '');
  if (opens !== closes) {
    // drop the unmatched ones: leading unmatched openers at the start, unmatched closers anywhere beyond the balance
    let depth = 0;
    let out = '';
    for (const ch of s) {
      if (ch === '“') { depth++; out += ch; } else if (ch === '”') {
        if (depth > 0) { depth--; out += ch; } // else: stray closer dropped
      } else out += ch;
    }
    if (depth > 0) {
      // remove the last `depth` openers that never closed
      let toDrop = depth;
      const chars = [...out];
      for (let i = chars.length - 1; i >= 0 && toDrop > 0; i--) if (chars[i] === '“') { chars[i] = ''; toDrop--; }
      out = chars.join('');
    }
    s = out;
  }
  const sOpen = (s.match(/‘/g) ?? []).length;
  const sClose = (s.match(/’/g) ?? []).length;
  // single quotes double as apostrophes, so only fix a clearly dangling opener
  if (sOpen > sClose) s = s.replace(/‘(?=\S)/g, (m, off: number, all: string) => (all.indexOf('’', off) === -1 ? '' : m));
  return s;
}

export interface Confusion {
  from: string;
  to: string;
}

/** Look-alike letter groups OCR swaps on old type. Each is tried one occurrence at a time. */
export const CONFUSIONS: readonly Confusion[] = [
  { from: 'rn', to: 'm' }, { from: 'm', to: 'rn' }, { from: 'tb', to: 'th' }, { from: 'tli', to: 'th' }, { from: 'li', to: 'h' },
  { from: 'ii', to: 'n' }, { from: 'ii', to: 'u' }, { from: 'cl', to: 'd' }, { from: 'vv', to: 'w' }, { from: 'ni', to: 'm' },
  { from: 'b', to: 'h' },
];

function* variants(word: string): Generator<string> {
  // f read where long s stood: every subset of up to four f's
  const fs: number[] = [];
  for (let i = 0; i < word.length; i++) if (word[i] === 'f') fs.push(i);
  if (fs.length && fs.length <= 4) {
    for (let mask = 1; mask < 1 << fs.length; mask++) {
      const chars = [...word];
      fs.forEach((p, k) => { if (mask & (1 << k)) chars[p] = 's'; });
      yield chars.join('');
    }
  }
  for (const { from, to } of CONFUSIONS) {
    let at = word.indexOf(from);
    while (at !== -1) {
      yield word.slice(0, at) + to + word.slice(at + from.length);
      at = word.indexOf(from, at + 1);
    }
  }
  // digits read for letters inside a word
  if (/[a-z]/.test(word) && /[015]/.test(word)) yield word.replace(/0/g, 'o').replace(/1/g, 'l').replace(/5/g, 's');
}

/**
 * Repairs one OCR word that is not in the dictionary by trying single
 * look-alike swaps. Applies only when exactly one distinct swap result is a
 * known word. Keeps case of the first letter and any surrounding punctuation.
 */
export function repairOcrWord(token: string): string {
  const m = /^([^A-Za-z0-9À-ɏ]*)([A-Za-z0-9À-ɏ]+)([^A-Za-z0-9À-ɏ]*)$/.exec(token);
  if (!m) return token;
  const [, lead, core, trail] = m;
  if (core.length < 3 || /^\d+$/.test(core)) return token;
  if (isKnownWord(core) || /^[A-Z]{2,}$/.test(core)) return token;
  // a Capitalised unknown word is probably a name; only repair clear digit-for-letter slips
  const capital = /^[A-Z][a-z]+$/.test(core);
  const lower = core.toLowerCase();
  const found = new Set<string>();
  for (const v of variants(lower)) {
    if (v === lower) continue;
    if (isKnownWord(v)) found.add(v);
    if (found.size > 1) break;
  }
  if (found.size !== 1) return token;
  if (capital && !/[0-9]/.test(core)) return token;
  const fixed = [...found][0];
  const cased = /^[A-Z]/.test(core) ? fixed[0].toUpperCase() + fixed.slice(1) : fixed;
  return lead + (core === core.toUpperCase() && core.length > 1 ? cased.toUpperCase() : cased) + trail;
}

/** Repairs every word of a line. */
export function repairOcrLine(line: string): string {
  // "Twas", "Tis" with the elision's apostrophe lost (it was read as part of a dash, or not at all)
  line = line.replace(/(^|[\s\u2014\u2013-])["\u201c\u201d\u2018`\u00b4]?(Twas|Twere|Twill|Twould|Twixt|Tis)\b/g, "$1'$2");
  // a full stop after a word that cannot end a sentence ("with. Ophelia") is a speck read as a stop
  line = line.replace(/\b(with|the|an|and|or|my|your|their|its|his)\.(?=\s+\p{L})/giu, '$1');
  return line.split(/(\s+)/).map(t => (/^\s+$/.test(t) ? t : repairOcrWord(t))).join('');
}
