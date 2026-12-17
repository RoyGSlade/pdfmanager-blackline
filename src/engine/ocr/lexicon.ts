/**
 * Document-vocabulary correction.
 *
 * The words a scan reads confidently, and more than once, are its own
 * dictionary: a word that appears nowhere else but differs by one letter from
 * a frequent word of the same document is almost always a misread of it
 * ("thankseiving" next to nine "thanksgiving"). No outside word list, no
 * corpus-specific entries: the vocabulary is built from the text being read.
 *
 * Only plain alphabetic words of 4 or more letters are touched; anything with
 * digits, codes, or a one-off rare spelling that is itself frequent is left alone.
 */
import type { Word } from '../doc/model';

export interface Vocabulary {
  /** lower-case word -> times seen (all confidences). */
  counts: Map<string, number>;
  /** lower-case words trusted as correct: seen with confidence and often enough. */
  trusted: Map<string, number>;
  /** deletion index: word with one letter removed -> trusted words that produce it. */
  deletes: Map<string, string[]>;
}

export interface VocabularyOptions {
  /** Confidence a reading needs to count toward the trusted vocabulary. Default 70. */
  minConfidence?: number;
  /** Times a word must be read to be trusted. Default 2. */
  minCount?: number;
}

const SPLIT = /^([^A-Za-z]*)([A-Za-z]+)([^A-Za-z]*)$/;

/** Splits a token into leading punctuation, a purely alphabetic core and trailing punctuation; undefined if it is not that shape. */
export function splitToken(text: string): { pre: string; core: string; post: string } | undefined {
  const m = SPLIT.exec(text);
  if (!m) return undefined;
  if (/[0-9]/.test(text)) return undefined;
  return { pre: m[1], core: m[2], post: m[3] };
}

function* oneDeletes(w: string): Generator<string> {
  for (let i = 0; i < w.length; i++) yield w.slice(0, i) + w.slice(i + 1);
}

/** Builds the vocabulary of one or more pages' words. */
export function buildVocabulary(words: readonly Word[], options: VocabularyOptions = {}): Vocabulary {
  const minConf = options.minConfidence ?? 70;
  const minCount = options.minCount ?? 2;
  const counts = new Map<string, number>();
  const confident = new Map<string, number>();
  for (const w of words) {
    const t = splitToken(w.text);
    if (!t || t.core.length < 3) continue;
    const k = t.core.toLowerCase();
    counts.set(k, (counts.get(k) ?? 0) + 1);
    if (w.confidence >= minConf) confident.set(k, (confident.get(k) ?? 0) + 1);
  }
  const trusted = new Map<string, number>();
  for (const [k, n] of confident) if (n >= minCount && k.length >= 3) trusted.set(k, n);
  const deletes = new Map<string, string[]>();
  for (const k of trusted.keys()) {
    if (k.length < 4) continue;
    for (const d of oneDeletes(k)) (deletes.get(d) ?? deletes.set(d, []).get(d)!).push(k);
    (deletes.get(k) ?? deletes.set(k, []).get(k)!).push(k);
  }
  return { counts, trusted, deletes };
}

/** Frequent words of the vocabulary within one edit (substitution, insertion, deletion, adjacent swap) of `w`. */
function neighbours(w: string, vocab: Vocabulary): string[] {
  const out = new Set<string>();
  const add = (cands: string[] | undefined, ok: (c: string) => boolean) => { if (cands) for (const c of cands) if (c !== w && ok(c)) out.add(c); };
  // w is one letter longer than c (c = w minus a letter): w's deletes include c.
  for (const d of oneDeletes(w)) add(vocab.deletes.get(d)?.filter(c => c === d), () => true);
  // c is one letter longer than w: c's deletes include w.
  add(vocab.deletes.get(w)?.filter(c => c.length === w.length + 1), () => true);
  // same length, one substitution or one adjacent swap: share a deleted-letter form.
  for (const d of oneDeletes(w)) add(vocab.deletes.get(d)?.filter(c => c.length === w.length), c => {
    let diff = 0;
    for (let i = 0; i < w.length; i++) if (w[i] !== c[i]) diff++;
    if (diff === 1) return true;
    if (diff === 2) for (let i = 0; i + 1 < w.length; i++) if (w[i] === c[i + 1] && w[i + 1] === c[i] && w.slice(0, i) === c.slice(0, i) && w.slice(i + 2) === c.slice(i + 2)) return true;
    return false;
  });
  return [...out];
}

function matchCase(orig: string, cand: string): string {
  if (orig.length > 1 && orig === orig.toUpperCase()) return cand.toUpperCase();
  if (orig[0] === orig[0].toUpperCase() && orig.slice(1) === orig.slice(1).toLowerCase()) return cand[0].toUpperCase() + cand.slice(1);
  return cand;
}

export interface CorrectionOptions {
  /** Shortest word (letters) that is corrected. Default 4. */
  minLength?: number;
  /** The replacement must be seen at least this many times. Default 3. */
  minCandidateCount?: number;
  /** ... and at least this many times more often than the word itself. Default 4. */
  ratio?: number;
  /** Words read at or above this confidence are left alone unless the word is unseen elsewhere. Default 101 (always consider). */
  keepConfidence?: number;
}

/** Corrects one word text against the vocabulary; returns the new text, or the same one. */
export function correctWordText(text: string, confidence: number, vocab: Vocabulary, options: CorrectionOptions = {}): string {
  const minLength = options.minLength ?? 4;
  const t = splitToken(text);
  if (!t || t.core.length < minLength) return text;
  const low = t.core.toLowerCase();
  const own = vocab.counts.get(low) ?? 0;
  if (vocab.trusted.has(low)) return text;
  if (confidence >= (options.keepConfidence ?? 101)) return text;
  const need = Math.max(options.minCandidateCount ?? 3, (options.ratio ?? 4) * own);
  let best: string | undefined;
  let bestN = 0;
  for (const c of neighbours(low, vocab)) {
    const n = vocab.trusted.get(c) ?? 0;
    if (n >= need && n > bestN) { best = c; bestN = n; }
  }
  if (!best) return text;
  return t.pre + matchCase(t.core, best) + t.post;
}

/** Corrects every word in place of a copy; boxes and confidences are kept. */
export function correctWithVocabulary(words: readonly Word[], vocab: Vocabulary, options: CorrectionOptions = {}): Word[] {
  return words.map(w => {
    const text = correctWordText(w.text, w.confidence, vocab, options);
    return text === w.text ? w : { ...w, text };
  });
}
