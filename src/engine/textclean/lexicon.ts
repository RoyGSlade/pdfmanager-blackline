/** English lexicon backed by the bundled word list (see wordlist.ts and LICENSE-wordlist.txt). */
import { WORDS_EN_TEXT } from './wordlist';

let cache: Set<string> | undefined;

/** The word set (lowercase, a-z). Built once on first use. */
export function lexicon(): Set<string> {
  cache ??= new Set(WORDS_EN_TEXT.split('\n'));
  return cache;
}

/** Common short forms and old spellings the list lacks. Kept tiny and general (not tied to any file). */
const EXTRA = new Set([
  'ye', 'thou', 'thee', 'thy', 'thine', 'doth', 'hath', 'hast', 'art', 'dost', 'shalt', 'wilt', 'whence', 'hence', 'thence', 'wherein',
  'unto', 'upon', 'amongst', 'whilst', 'o', 'oh', 'ere', 'nay', 'yea', 'verily', 'tis', 'twas', 'twere', 'neer', 'eer', 'oer',
  'to-day', 'to-morrow', 'to-night',
]);

/** True when `word` (letters only, any case) is a known English word. Possessives and plain plurals of known words count. */
export function isKnownWord(word: string): boolean {
  const lower = word.toLowerCase();
  const lex = lexicon();
  if (lex.has(lower) || EXTRA.has(lower)) return true;
  if (lower.endsWith("'s") || lower.endsWith('’s')) return lex.has(lower.slice(0, -2));
  if (lower.endsWith('s') && lower.length > 3 && lex.has(lower.slice(0, -1))) return true;
  return false;
}

/** Roman numeral shaped token (i, ii, xiv, mcmxii). */
export function isRoman(word: string): boolean {
  return /^(?=[ivxlcdm])m{0,4}(cm|cd|d?c{0,3})(xc|xl|l?x{0,3})(ix|iv|v?i{0,3})$/i.test(word);
}
