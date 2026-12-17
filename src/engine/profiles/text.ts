// Text helpers for matching form boxes to profile details. Pure functions.

/**
 * Lowercase words only: splits camelCase and letter/digit runs, turns
 * punctuation and underscores into spaces. "EmpPhone_2" -> "emp phone 2".
 */
export function normalize(text: string | undefined | null, splitCamel = true): string {
  if (!text) return '';
  let out = text
    // XFA paths: "form1[0].Page1[0].Name[0]".
    .replace(/\[\d+\]/g, ' ');
  // Field names are camelCase; printed text with odd capitals ("POSITiON") is not.
  if (splitCamel) out = out.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');
  return out
    .replace(/([A-Za-z])(\d)/g, '$1 $2')
    .replace(/(\d)([A-Za-z])/g, '$1 $2')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const GENERIC_WORDS = new Set([
  'text', 'field', 'fill', 'in', 'box', 'check', 'checkbox', 'cb', 'chk', 'radio', 'button', 'btn', 'group',
  'undefined', 'untitled', 'form', 'subform', 'topmost', 'page', 'pg', 'p', 'row', 'col', 'column', 'line', 'txt',
  'tf', 'f', 't', 'combo', 'list', 'choice', 'option', 'opt', 'dropdown', 'value', 'data', 'input', 'entry', 'item',
  'blank', 'edit', 'textbox', 'fld', 'x', 'null', 'new', 'copy', 'of', 'the', 'and', 'a', 'no',
]);

/** "Text12", "Check Box 3", "undefined": names that say nothing about the box. */
export function isGenericName(normalized: string) {
  const words = normalized.split(' ').filter(Boolean);
  return words.length === 0 || words.every(word => GENERIC_WORDS.has(word) || /^\d+$/.test(word));
}

/** Tooltips are often junk: "undefined", or the field name again. */
export function usefulTooltip(tooltip: string | undefined, name: string) {
  const text = normalize(tooltip);
  if (!text || text === 'undefined' || text === 'null' || text === normalize(name)) return '';
  return tooltip!.trim();
}

const ORDINALS: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6 };
const BLOCK_WORDS = 'employer|employment|emp|company|job|position|reference|ref|school|college|university|certification|certificate|license|licence|cert';

/**
 * The number of a repeated block a box belongs to, written into its name or
 * label: "Employer 2", "Employer_2", "Emp2Phone", "Reference #3", "2nd
 * employer", or a trailing "(2)" / "_2" / " 2" (how split boxes get renamed).
 * Continuation lines ("(line 2)") are not block numbers. `loose` allows the
 * trailing forms, which only make sense in a field name.
 */
export function blockNumber(raw: string | undefined, loose = true): number | null {
  if (!raw) return null;
  const text = raw
    .replace(/\(?\s*\b(?:line|ln|row)\s*#?\s*\d+\s*\)?/gi, ' ')
    .replace(/\[\d+\]/g, ' ')
    .trim();
  const keyword = new RegExp(`(?:^|[^a-z])(?:${BLOCK_WORDS})s?\\s*(?:no\\.?|number|#)?\\s*[_#-]?\\s*(\\d)(?!\\d)`, 'i').exec(text);
  if (keyword) return Number(keyword[1]);
  const ordinal = new RegExp(`\\b(\\d)\\s*(?:st|nd|rd|th)\\b|\\b(first|second|third|fourth|fifth|sixth)\\s+(?:${BLOCK_WORDS})`, 'i').exec(text);
  if (ordinal) return ordinal[1] ? Number(ordinal[1]) : ORDINALS[ordinal[2].toLowerCase()];
  if (!loose) return null;
  const trailing = /\(\s*(\d)\s*\)\s*$|[_#]\s*(\d)\s*$|[a-z)]\s+(\d)\s*$|[a-z](\d)$/i.exec(text);
  if (trailing) return Number(trailing[1] ?? trailing[2] ?? trailing[3] ?? trailing[4]);
  return null;
}

/** The name without its block number, to find siblings: "Supervisor_2" -> "supervisor". */
export function baseName(raw: string) {
  return normalize(raw
    .replace(/\(\s*\d\s*\)\s*$/, '')
    .replace(/[_#]\s*\d\s*$/, '')
    .replace(/([a-z)])\s*\d\s*$/i, '$1')
    .replace(new RegExp(`((?:${BLOCK_WORDS})s?)\\s*(?:no\\.?|number|#)?\\s*[_#-]?\\s*\\d(?!\\d)`, 'gi'), '$1'));
}

/** "Skills (line 2)" -> { base: "Skills", line: 2 }. */
export function continuationLine(raw: string): { base: string; line: number } | null {
  const match = /^(.*?)\s*[(\[-]?\s*\b(?:line|ln)\s*#?\s*(\d+)\s*[)\]]?\s*$/i.exec(raw.trim());
  if (!match || !match[1].trim()) return null;
  return { base: match[1].trim(), line: Number(match[2]) };
}

/**
 * Do all words of `phrase` appear in `text` (both normalized)? Words of five
 * letters or more also match as the start of a longer word ("eligib" matches
 * "eligibility"); shorter words must match exactly.
 */
export function hasPhrase(text: string, phrase: string) {
  const words = text.split(' ');
  const wanted = normalize(phrase).split(' ').filter(Boolean);
  if (!wanted.length) return false;
  return wanted.every(part => words.some(word => word === part || (part.length >= 5 && word.startsWith(part))));
}

export function phraseLength(phrase: string) {
  return normalize(phrase).split(' ').filter(Boolean).length;
}

export const YES_WORDS = new Set(['yes', 'y', 'si', 'true', 'on']);
export const NO_WORDS = new Set(['no', 'n', 'false', 'off']);

/** "yes" / "no" when a word or option means that, otherwise null. */
export function yesNoWord(text: string | undefined): 'yes' | 'no' | null {
  const word = normalize(text);
  if (YES_WORDS.has(word)) return 'yes';
  if (NO_WORDS.has(word)) return 'no';
  return null;
}

// Helvetica widths in 1/1000 em for ASCII; close enough for wrapping estimates.
const WIDTHS = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556,
  556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500,
  667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556,
  556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500,
  500, 500, 334, 260, 334, 584];

export function textWidth(text: string, size: number) {
  let total = 0;
  for (const char of text) {
    const code = char.charCodeAt(0);
    total += code >= 32 && code < 127 ? WIDTHS[code - 32] : 556;
  }
  return total * size / 1000;
}

/**
 * Splits text over several one-line boxes of the given widths (points),
 * breaking between words. The last box takes whatever is left.
 */
export function flowIntoLines(text: string, widths: number[], size = 10): string[] {
  const words = text.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const lines: string[] = [];
  let index = 0;
  widths.forEach((width, line) => {
    if (index >= words.length) return;
    if (line === widths.length - 1) {
      lines.push(words.slice(index).join(' '));
      index = words.length;
      return;
    }
    let current = words[index];
    index += 1;
    while (index < words.length && textWidth(`${current} ${words[index]}`, size) <= width) {
      current = `${current} ${words[index]}`;
      index += 1;
    }
    lines.push(current);
  });
  return lines;
}
