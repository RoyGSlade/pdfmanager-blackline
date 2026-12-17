/**
 * OCR post-correction tuned for codes and numbers. Generic character rules
 * only: no word lists, no per-document tables.
 *
 * - A token shaped like an identifier (CAT11098984033, FM 17-71, TM-5-9000)
 *   is kept verbatim, never "corrected".
 * - A token that is mostly digits has its look-alike letters turned into
 *   digits (O -> 0, l/I/| -> 1, S -> 5, B -> 8, Z -> 2), because "1O3" is
 *   far more likely 103 than a word.
 * - A lone look-alike between two numbers becomes a digit.
 * - A word of lower-case letters with a 0 or 1 buried inside gets o / l back.
 */
import type { Word } from '../doc/model';

const DIGIT_FOR: Record<string, string> = { O: '0', o: '0', Q: '0', D: '0', l: '1', I: '1', i: '1', '|': '1', '!': '1', S: '5', s: '5', B: '8', Z: '2', z: '2' };

/** Well-formed identifier: letters then digit groups joined by - / . , or pure digit groups. */
const ID_PATTERNS: RegExp[] = [
  /^[A-Z]{1,8}[-/]?\d+[A-Z]?([-/.]\d+[A-Z]?)*$/, // CAT11098984033, FM17-71, TM-5-9000, T2A
  /^\d+[A-Z]?([-/.]\d+[A-Z]?)+$/, // 17-71, 5-9000-A, 12/34.5
  /^\d{1,3}(,\d{3})+(\.\d+)?$/, // 1,000.50
];

/** True when the whole token is a well-formed identifier or number (so it must never be touched). */
export function isIdPattern(token: string): boolean {
  return ID_PATTERNS.some(re => re.test(token));
}

function splitPunct(token: string): [string, string, string] {
  const m = /^([^A-Za-z0-9|]*)(.*?)([^A-Za-z0-9|]*)$/s.exec(token);
  return m ? [m[1], m[2], m[3]] : ['', token, ''];
}

function digitShare(s: string): { digits: number; alnum: number } {
  let digits = 0;
  let alnum = 0;
  for (const ch of s) {
    if (/\d/.test(ch)) { digits++; alnum++; } else if (/[A-Za-z|]/.test(ch)) alnum++;
  }
  return { digits, alnum };
}

function isNumberish(core: string): boolean {
  const { digits, alnum } = digitShare(core);
  return digits >= 1 && digits >= alnum * 0.6;
}

/** Corrects one token. `prev`/`next` are neighbouring tokens on the line (for lone look-alikes). */
export function correctToken(token: string, prev?: string, next?: string): string {
  const [lead, core, trail] = splitPunct(token);
  if (!core) return token;
  if (isIdPattern(core)) return token;

  // A hyphen read as '=' or '~' between digits of a number-like token (371=2): make it a hyphen.
  if (/^\d+[=~]\d+$/.test(core)) return lead + core.replace(/[=~]/, '-') + trail;

  // Lone look-alike between numbers: "12 l 5" -> "12 1 5"
  if (core.length === 1 && DIGIT_FOR[core] !== undefined && prev && next) {
    const p = splitPunct(prev)[1];
    const n = splitPunct(next)[1];
    if (/^\d+$/.test(p) && /^\d+$/.test(n)) return lead + DIGIT_FOR[core] + trail;
  }

  const { digits, alnum } = digitShare(core);
  if (digits >= 2 && digits >= alnum * 0.6) {
    // Mostly digits: look-alikes between the first and last real digit become digits, and so do look-alikes
    // touching that run; real letters (a prefix like CAT, a suffix like A) stay.
    let first = core.search(/\d/);
    let last = core.length - 1 - [...core].reverse().join('').search(/\d/);
    while (first > 0 && DIGIT_FOR[core[first - 1]] !== undefined) first--;
    while (last < core.length - 1 && DIGIT_FOR[core[last + 1]] !== undefined) last++;
    let out = '';
    for (let i = 0; i < core.length; i++) {
      const sub = DIGIT_FOR[core[i]];
      out += i >= first && i <= last && sub !== undefined ? sub : core[i];
    }
    return lead + out + trail;
  }

  if (digits >= 1 && /^[a-z0-9]+$/.test(core) && /[a-z]/.test(core)) {
    // Lower-case word with a buried 0 or 1: he1p -> help, fo0d -> food. "1st", "2nd", "3rd" and "5th" have the digit at the start and stay.
    let out = '';
    for (let i = 0; i < core.length; i++) {
      const ch = core[i];
      const inner = i > 0 && i < core.length - 1 && /[a-z]/.test(core[i - 1]) && /[a-z]/.test(core[i + 1]);
      if (inner && ch === '0') out += 'o';
      else if (inner && ch === '1') out += 'l';
      else out += ch;
    }
    return lead + out + trail;
  }
  return token;
}

/** Applies `correctToken` to every word in reading order (neighbours taken from the same array). */
export function correctWords(words: Word[]): Word[] {
  return words.map((w, i) => {
    const fixed = correctToken(w.text, words[i - 1]?.text, words[i + 1]?.text);
    return fixed === w.text ? w : { ...w, text: fixed };
  });
}

/** Corrects a text string line by line (tokens split on spaces). */
export function correctText(text: string): string {
  return text
    .split('\n')
    .map(line => {
      const toks = line.split(' ');
      return toks.map((t, i) => (t ? correctToken(t, toks[i - 1], toks[i + 1]) : t)).join(' ');
    })
    .join('\n');
}
