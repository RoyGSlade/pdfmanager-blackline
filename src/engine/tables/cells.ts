/**
 * Cell text handling: keeps signs, exponents, fractions and units exactly as
 * read, and (optionally) gives a typed value next to the text. Nothing here
 * drops characters from a cell; repairs of OCR digit slips are only applied
 * in numeric columns and the unrepaired text is kept as `raw`.
 */

export type CellKind = 'empty' | 'number' | 'fraction' | 'quantity' | 'range' | 'list' | 'text';

export interface Cell {
  /** Cell text as written (after sign and leader clean-up). */
  text: string;
  /** Text before any OCR digit repair; only present when different from `text`. */
  raw?: string;
  kind: CellKind;
  /** Numeric value when the cell is a number, fraction, or number with a unit. */
  value?: number;
  /** Unit when the cell is a quantity ("12.5 lb"), else absent. */
  unit?: string;
}

const VULGAR: Record<string, number> = { '½': 0.5, '⅓': 1 / 3, '⅔': 2 / 3, '¼': 0.25, '¾': 0.75, '⅕': 0.2, '⅛': 0.125, '⅜': 0.375, '⅝': 0.625, '⅞': 0.875 };
const SUPERSCRIPT: Record<string, string> = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9', '⁻': '-', '⁺': '+' };

/** Maps typographic minus/dash and superscript digits to plain characters. Does not change a dash that is between words. */
export function normaliseSigns(text: string): string {
  let t = text;
  // A dash directly before a digit and not after a digit/letter is a sign.
  t = t.replace(/(^|[\s(\[=,;:])[−–—‒﹣－](?=\.?\d)/g, '$1-');
  t = t.replace(/^([−–—‒﹣－])(?=\s*\.?\d)/, '-');
  return t;
}

/** Superscript characters to plain ones, for parsing only: cell text keeps the exponents as printed ("10⁵", "ft²"). */
function plainSupers(text: string): string {
  return text
    .replace(/(10)\s*([⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺]+)/g, (_m, b: string, e: string) => `${b}^${[...e].map(c => SUPERSCRIPT[c]).join('')}`)
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺]/g, c => SUPERSCRIPT[c]);
}

const NUM = String.raw`[-+]?(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d*\.?\d+)`;
const EXP = String.raw`(?:[eE][-+]?\d+|\s*[x×*]\s*10\s*\^?\s*[-+]?\d+)`;
const numberRe = new RegExp(`^\\(?(${NUM})(${EXP})?\\)?%?$`);

/** Parses a plain number token (also "1.5E-3", "3.24 x 10 6" and "(12)" negatives). Returns undefined if it is not one. */
export function parseNumber(text: string): number | undefined {
  const t = plainSupers(normaliseSigns(text)).trim().replace(/\s+/g, ' ');
  if (!t) return undefined;
  const sci = /^([-+]?\d*\.?\d+)\s*[x×*]\s*10\s*\^?\s*([-+]?\d+)$/.exec(t);
  if (sci) return Number(sci[1]) * 10 ** Number(sci[2]);
  // "(1,234)" is an accounting negative; "(13)" is an equation or footnote number, not a value.
  const paren = /^\((\d[\d,]*\.?\d*)\)$/.exec(t);
  if (paren) return /[.,]/.test(paren[1]) || paren[1].length >= 4 ? -Number(paren[1].replace(/,/g, '')) : undefined;
  if (/^\d+\.$/.test(t)) return undefined; // list marker "2."
  if (/^\(\d+\)$/.test(t)) return undefined;
  if (!numberRe.test(t)) return undefined;
  const cleaned = t.replace(/[()%]/g, '').replace(/,/g, '').replace(/\s+/g, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : undefined;
}

/** Parses "1/2", "3 1/2", "3-1/2", "½", "3½". */
export function parseFraction(text: string): number | undefined {
  const t = text.trim();
  const v = /^(\d+)?\s*([½⅓⅔¼¾⅕⅛⅜⅝⅞])$/.exec(t);
  if (v) return (v[1] ? Number(v[1]) : 0) + VULGAR[v[2]];
  const m = /^(?:(\d+)[\s-])?(\d+)\s*\/\s*(\d+)$/.exec(t);
  if (m && Number(m[3]) > 0) return (m[1] ? Number(m[1]) : 0) + Number(m[2]) / Number(m[3]);
  return undefined;
}

/** Splits "12.5 lb", "3.7* 10 -7 lbf s / ft 2" or "56.9 ℉" into number and unit text. */
export function parseQuantity(text: string): { value: number; unit: string } | undefined {
  const t = plainSupers(normaliseSigns(text)).trim();
  const sci = /^([-+]?\d*\.?\d+)\s*[x×*∗]\s*10\s*\^?\s*([-+]?\d+)\s*(.*)$/.exec(t);
  const plain = /^([-+]?(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d*\.?\d+)(?:[eE][-+]?\d+)?)\s*(.*)$/.exec(t);
  let value: number, rest: string;
  if (sci) { value = Number(sci[1]) * 10 ** Number(sci[2]); rest = sci[3]; }
  else if (plain) { value = Number(plain[1].replace(/,/g, '')); rest = plain[2]; }
  else {
    const f = /^((?:\d+[\s-])?\d+\s*\/\s*\d+|\d*[½⅓⅔¼¾⅛⅜⅝⅞])\s*(.*)$/.exec(t);
    const fv = f ? parseFraction(f[1]) : undefined;
    if (!f || fv === undefined) return undefined;
    value = fv; rest = f[2];
  }
  rest = rest.replace(/^\.\s*/, '').trim();
  if (!rest || rest.length > 28 || !/^[A-Za-z°℉℃%µ]/.test(rest)) return undefined;
  if (rest.split(/\s+/).length > 6) return undefined;
  if (/^[A-Za-z]\d+$/.test(rest) || /^\w*\d\w*$/.test(rest) && /^[A-Za-z]{1}[0-9]/.test(rest)) return undefined; // "O5" is a misread number, not a unit
  if (!Number.isFinite(value)) return undefined;
  return { value, unit: rest };
}

/** "15-30%", "1.5 - 2.0": a range of two numbers. */
export function parseRange(text: string): boolean {
  return /^\(?[-+]?\d[\d,]*\.?\d*\s*[-–—]\s*[-+]?\d[\d,]*\.?\d*\s*%?\)?$/.test(text.trim());
}

/** Classifies a cell and attaches a value where it has one. */
export function describeCell(raw: string): Cell {
  const text = normaliseSigns(raw.replace(/\s+/g, ' ').trim());
  if (!text) return { text: '', kind: 'empty' };
  const n = parseNumber(text);
  if (n !== undefined) return { text, kind: 'number', value: n };
  const f = parseFraction(text);
  if (f !== undefined) return { text, kind: 'fraction', value: f };
  const q = parseQuantity(text);
  if (q) return { text, kind: 'quantity', value: q.value, unit: q.unit };
  if (parseRange(text)) return { text, kind: 'range' };
  if (/^\[?\s*[-+]?\d*\.?\d+(?:\s*,\s*[-+]?\d*\.?\d+)+\s*,?\s*\]?$/.test(text)) return { text, kind: 'list' };
  return { text, kind: 'text' };
}

/** Letter-to-digit slips OCR makes inside numbers. */
const DIGIT_FIX: Record<string, string> = { O: '0', o: '0', D: '0', Q: '0', l: '1', I: '1', '|': '1', i: '1', '!': '1', S: '5', s: '5', B: '8', Z: '2', z: '2', g: '9', G: '6', '§': '5', '&': '8' };

/**
 * Repairs OCR letter-for-digit slips in one token that is "almost" a number:
 * at least half its characters are digits and the rest are look-alike letters.
 * Returns the repaired token or undefined if it should be left alone.
 */
export function repairDigits(token: string): string | undefined {
  if (!/\d/.test(token) && token.length < 2) return undefined;
  const chars = [...token];
  const digits = chars.filter(c => /\d/.test(c)).length;
  const fixable = chars.filter(c => DIGIT_FIX[c] !== undefined).length;
  const other = chars.filter(c => !/\d/.test(c) && DIGIT_FIX[c] === undefined && !/[.,\-+()%\s]/.test(c)).length;
  if (other > 0 || fixable === 0) return undefined;
  if (digits === 0 && chars.length < 3) return undefined;
  if (digits < fixable && digits === 0) return undefined;
  const fixed = chars.map(c => DIGIT_FIX[c] ?? c).join('');
  return parseNumber(fixed) !== undefined ? fixed : undefined;
}

/** Builds a Cell, repairing digit slips when `numericColumn` says the column holds numbers. */
export function makeCell(raw: string, numericColumn = false): Cell {
  let cell = describeCell(raw);
  if (numericColumn && cell.kind === 'text') {
    const fixed = repairDigits(cell.text);
    if (fixed !== undefined) {
      const repaired = describeCell(fixed);
      cell = { ...repaired, raw: cell.text };
    }
  }
  return cell;
}

/** Strips dotted leaders (and OCR'd look-alikes) from the end of an entry; returns the cleaned text and whether a leader was present. */
export function stripLeaders(text: string): { text: string; hadLeader: boolean } {
  const re = /(?:\s*[.·•…‥∙]\s*){3,}|(?:\s+[.,'`‘’_~-]\s*){4,}|\.{2,}/g;
  let had = false;
  const out = text.replace(re, () => { had = true; return ' '; }).replace(/\s{2,}/g, ' ').trim();
  return { text: out, hadLeader: had };
}

/**
 * Puts back a lost decimal point. In a column where almost every cell has the
 * same shape (say one digit, a point, two digits) a cell made only of digits with
 * exactly that many digits is read as having lost its point ("545" -> "5.45").
 * Returns repaired text per cell (unchanged where nothing applies).
 */
export function repairDecimals(values: readonly string[]): string[] {
  const shapes = values
    .map(v => /^[-+]?(\d+)\.(\d+)$/.exec(v.trim()))
    .filter((m): m is RegExpExecArray => m !== null)
    .map(m => `${m[1].length}.${m[2].length}`);
  const nonEmpty = values.filter(v => v.trim() !== '').length;
  // Four decimals in a column is plenty of evidence; two are enough when they are half the column and a whole-number cell needs the point to fit.
  if (shapes.length < 2 || shapes.length / Math.max(1, nonEmpty) < (shapes.length >= 4 ? 0.7 : 0.5)) return [...values];
  const counts = new Map<string, number>();
  for (const sh of shapes) counts.set(sh, (counts.get(sh) ?? 0) + 1);
  const [modal, n] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  if (n / shapes.length < 0.7) return [...values];
  const [ints, decs] = modal.split('.').map(Number);
  if (decs < 1) return [...values];
  return values.map(v => {
    const m = /^([-+]?)(\d+)$/.exec(v.trim());
    if (m && m[2].length === ints + decs) return `${m[1]}${m[2].slice(0, ints)}.${m[2].slice(ints)}`;
    return v;
  });
}
