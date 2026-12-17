/**
 * De-hyphenation across line ends, and the out-of-vocabulary (OOV) measure.
 *
 * Rule for a hyphen that ends a line ("con-" / "tinued"):
 *  - the joined word is in the dictionary            -> join, drop the hyphen
 *  - the next piece starts a capital (Anglo-Saxon)    -> keep the hyphen
 *  - both pieces are words but the join is not        -> keep the hyphen (a real compound)
 *  - the first piece ends in a digit (1914-1918)      -> keep the hyphen
 *  - otherwise (neither side is known)                -> join (a split name or a rare word)
 */
import { isKnownWord, isRoman } from './lexicon';

const HYPHENS = '-‐‑­¬';
const END_HYPHEN = new RegExp(`([A-Za-z\\u00c0-\\u024f]+)[${HYPHENS}]\\s*$`);
const START_WORD = /^([A-Za-zÀ-ɏ]+)(.*)$/s;

export type HyphenDecision = 'join' | 'keep';

export function decideHyphen(first: string, second: string): HyphenDecision {
  const a = first;
  const b = second;
  if (!b) return 'keep';
  const joined = (a + b).toLowerCase();
  if (isKnownWord(joined)) return 'join';
  if (/^[A-Z]/.test(b) && !/^[A-Z]{2,}$/.test(b)) return 'keep';
  if (/^[A-Z]{2,}$/.test(a) && /^[A-Z]{2,}$/.test(b)) return 'join';
  if (isKnownWord(a) && isKnownWord(b)) return 'keep';
  return 'join';
}

export interface DehyphenResult {
  /** Lines after joining; the joined word sits on the earlier line, the later line loses it. */
  lines: string[];
  /** Hyphens removed (word was joined). */
  joined: number;
  /** Line-end hyphens left in place as real compounds. */
  kept: number;
}

/**
 * Joins words split across line ends. `lines` are the text lines of one
 * column or one paragraph in reading order. A hyphen at the end of the last
 * line is not touched here: use `carry` for a continuation on the next page.
 */
export function dehyphenateLines(lines: readonly string[]): DehyphenResult {
  const out: string[] = [];
  let joined = 0;
  let kept = 0;
  const work = [...lines];
  for (let i = 0; i < work.length; i++) {
    let line = work[i];
    const m = END_HYPHEN.exec(line);
    const nextIdx = i + 1;
    if (m && nextIdx < work.length && !/\d$/.test(line.slice(0, line.length - 1).trimEnd())) {
      const nm = START_WORD.exec(work[nextIdx].trimStart());
      if (nm) {
        const decision = decideHyphen(m[1], nm[1]);
        if (decision === 'join') {
          line = line.slice(0, m.index) + m[1] + nm[1];
          work[nextIdx] = nm[2].trimStart();
          joined++;
        } else {
          line = line.replace(new RegExp(`[${HYPHENS}]\\s*$`), '-');
          // keep the hyphen but still pull the second part up so the compound stays on one line
          line = line + nm[1];
          work[nextIdx] = nm[2].trimStart();
          kept++;
        }
      }
    }
    out.push(line);
  }
  return { lines: out, joined, kept };
}

export interface OovStats {
  /** Alphabetic tokens counted. */
  tokens: number;
  /** Tokens not in the dictionary (and not roman numerals). */
  oov: number;
  /** oov / tokens. */
  rate: number;
  /** Same, ignoring capitalised tokens (names). */
  tokensLower: number;
  oovLower: number;
  rateLower: number;
}

const TOKEN = /[A-Za-zÀ-ɏ]+(?:['’][A-Za-z]+)?/g;

/** Out-of-vocabulary measure of a text. Hyphen-broken pieces count as OOV, which is the point. */
export function measureOov(text: string): OovStats {
  let tokens = 0;
  let oov = 0;
  let tokensLower = 0;
  let oovLower = 0;
  for (const t of text.match(TOKEN) ?? []) {
    const word = t.replace(/’/g, "'");
    if (word.length === 1 && !/^[AaI]$/.test(word)) { tokens++; oov++; if (!/^[A-Z]/.test(word)) { tokensLower++; oovLower++; } continue; }
    const known = isKnownWord(word) || isRoman(word);
    tokens++;
    if (!known) oov++;
    if (!/^[A-Z]/.test(word)) {
      tokensLower++;
      if (!known) oovLower++;
    }
  }
  return { tokens, oov, rate: tokens ? oov / tokens : 0, tokensLower, oovLower, rateLower: tokensLower ? oovLower / tokensLower : 0 };
}

/** Counts line-end hyphens that follow a letter (candidates for de-hyphenation). */
export function countLineEndHyphens(text: string): number {
  return (text.match(new RegExp(`[A-Za-z][${HYPHENS}][ \\t]*(?:\\r?\\n)`, 'g')) ?? []).length;
}
