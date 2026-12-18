/**
 * Keep a PDF's own text layer unless it is missing or unusable.
 *
 * A scan from an archive often carries a hidden text layer (invisible text over the page image). Reading the page again
 * (OCR) throws that layer away, and the new text is usually no better. So the batch pipeline keeps the existing layer by
 * default and reads a page only when it has no usable text, or when the user asks to read again.
 *
 * "Usable text" is one stated, general rule (no document-specific numbers):
 *   1. at least MIN_USABLE_WORDS words, and
 *   2. at least MIN_WORD_SHARE of the words have 2 or more letters or digits (a layer of single letters is not text), and
 *   3. at most MAX_JUNK_SHARE of the characters are junk (replacement character, control or private-use characters).
 * The numbers are deliberately plain and conservative: a page that is borderline is read again rather than kept.
 */
import type { Word } from '../doc/model';

export const MIN_USABLE_WORDS = 10;
export const MIN_WORD_SHARE = 0.6;
export const MAX_JUNK_SHARE = 0.1;

const ALNUM = /[\p{L}\p{N}]/gu;
const JUNK = /[�\p{Cc}\p{Co}\p{Cn}]/gu;

export interface TextUsability { usable: boolean; words: number; wordShare: number; junkShare: number; reason: string }

export function assessExistingText(words: readonly Pick<Word, 'text'>[]): TextUsability {
  const n = words.length;
  if (n === 0) return { usable: false, words: 0, wordShare: 0, junkShare: 0, reason: 'no text' };
  let wordLike = 0;
  let chars = 0;
  let junk = 0;
  for (const w of words) {
    chars += [...w.text].length;
    junk += (w.text.match(JUNK) ?? []).length;
    if ((w.text.match(ALNUM) ?? []).length >= 2) wordLike++;
  }
  const wordShare = wordLike / n;
  const junkShare = chars ? junk / chars : 1;
  if (n < MIN_USABLE_WORDS) return { usable: false, words: n, wordShare, junkShare, reason: `only ${n} word(s)` };
  if (wordShare < MIN_WORD_SHARE) return { usable: false, words: n, wordShare, junkShare, reason: 'mostly single characters' };
  if (junkShare > MAX_JUNK_SHARE) return { usable: false, words: n, wordShare, junkShare, reason: 'mostly unreadable characters' };
  return { usable: true, words: n, wordShare, junkShare, reason: 'readable text' };
}

export function hasUsableText(words: readonly Pick<Word, 'text'>[]): boolean {
  return assessExistingText(words).usable;
}

export interface KeepPageInfo { pageNumber: number; source: string; /** The page had hidden text of its own before this run. */ hadLayer: boolean }

export interface KeepReport {
  kept: number[];
  reread: number[];
  /** Pages whose existing hidden text layer was replaced by a new reading. */
  replaced: number[];
  /** One plain sentence for the run report, or '' when there is nothing to say. */
  sentence: string;
}

function ranges(pages: number[]): string {
  const p = [...pages].sort((a, b) => a - b);
  const out: string[] = [];
  for (let i = 0; i < p.length;) {
    let j = i;
    while (j + 1 < p.length && p[j + 1] === p[j] + 1) j++;
    out.push(j > i ? `${p[i]}-${p[j]}` : String(p[i]));
    i = j + 1;
  }
  return out.join(',');
}

/** Which pages kept their own text, which were read again, and which lost an existing layer by it. Only OCR-read pages count as re-read. */
export function keepReport(pages: readonly (KeepPageInfo & { kept?: boolean })[], replacing: boolean): KeepReport {
  const kept = pages.filter(p => p.kept).map(p => p.pageNumber);
  const reread = pages.filter(p => p.source === 'ocr').map(p => p.pageNumber);
  const replaced = replacing ? pages.filter(p => p.source === 'ocr' && p.hadLayer).map(p => p.pageNumber) : [];
  const bits: string[] = [];
  if (kept.length) bits.push(`kept the text already in the PDF on ${kept.length} page(s) (${ranges(kept)})`);
  if (reread.length) bits.push(`read ${reread.length} page(s) again (${ranges(reread)})`);
  if (replaced.length) bits.push(`REPLACED the existing text layer on ${replaced.length} page(s) (${ranges(replaced)})`);
  return { kept, reread, replaced, sentence: bits.join('; ') };
}
