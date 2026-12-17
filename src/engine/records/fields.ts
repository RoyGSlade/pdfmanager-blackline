/**
 * Field typing for list-style records (shipping lists, market quotes,
 * notices): dates, numbers and amounts, proper names and places, and the
 * small words that mark a role ("from", "for", "per"). Everything is general
 * English print vocabulary (month and weekday names, prepositions); nothing
 * here knows a particular newspaper.
 */

export type FieldType = 'date' | 'number' | 'proper' | 'text' | 'empty';

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MONTH_ABBR = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec'];
const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const WEEKDAY_ABBR = ['mon', 'tue', 'tues', 'wed', 'thu', 'thur', 'thurs', 'fri', 'sat', 'sun'];

/** Role words that open a field ("from Maui", "for Kahului"). */
export const ROLE_WORDS = ['from', 'for', 'to', 'via', 'per', 'at', 'bound'];

/** Words that are too common in running prose to count as an entry opener. */
export const STOPWORDS = new Set(['the', 'and', 'of', 'to', 'in', 'a', 'an', 'is', 'was', 'for', 'on', 'at', 'by', 'with', 'from', 'that', 'this', 'it', 'as', 'he', 'she', 'his', 'her', 'they', 'we', 'i', 'be', 'are', 'but', 'or', 'not', 'if', 'when', 'there', 'then', 'all', 'no', 'so', 'one', 'who', 'which', 'have', 'has', 'had', 'will']);

export function editDistance(a: string, b: string, max = 2): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

function wordKey(token: string): string {
  return token.toLowerCase().replace(/[^a-z]/g, '');
}

/** True when the token is a month name (full or abbreviated; one OCR slip allowed in names of 5+ letters). */
export function isMonth(token: string): boolean {
  const k = wordKey(token);
  if (k.length < 3) return false;
  if (MONTH_ABBR.includes(k) || MONTHS.includes(k)) return true;
  return k.length >= 5 && MONTHS.some(m => editDistance(k, m, 1) <= 1);
}

export function isWeekday(token: string): boolean {
  const k = wordKey(token);
  if (k.length < 3) return false;
  if (WEEKDAY_ABBR.includes(k) || WEEKDAYS.includes(k)) return true;
  return k.length >= 5 && WEEKDAYS.some(m => editDistance(k, m, 1) <= 1);
}

/** A day number, tolerant of the OCR slips l/I/O for 1/0 and a trailing punctuation mark. */
function isDayNumber(token: string): boolean {
  const t = token.replace(/[.,;:]+$/, '').replace(/[lI|]/g, '1').replace(/[Oo]/g, '0');
  return /^\d{1,2}(st|nd|rd|th)?$/.test(t) && Number.parseInt(t, 10) >= 1 && Number.parseInt(t, 10) <= 31;
}

/** "October 23", "Jan. 12", "Friday, January 28", "12 Oct", "3/14/98": a date and nothing else. */
export function isDateText(text: string): boolean {
  const tokens = text.trim().replace(/[.;:]+$/, '').split(/\s+/).filter(Boolean);
  if (!tokens.length || tokens.length > 5) return false;
  if (/^\d{1,2}[/-]\d{1,2}([/-]\d{2,4})?$/.test(tokens.join(''))) return true;
  let months = 0, days = 0, weekdays = 0, other = 0;
  for (const t of tokens) {
    if (isMonth(t)) months++;
    else if (isWeekday(t)) weekdays++;
    else if (isDayNumber(t)) days++;
    else if (/^(18|19|20)\d\d[.,]?$/.test(t)) days++;
    else other++;
  }
  return other === 0 && (months > 0 || (weekdays > 0 && days > 0));
}

/** A heading made of a weekday and/or a date only ("Sunday, January 30."). */
export function isDateHeading(text: string): boolean {
  const tokens = text.trim().replace(/[.;:]+$/, '').split(/\s+/).filter(Boolean);
  if (!tokens.length || tokens.length > 5) return false;
  return isDateText(text) && tokens.some(t => isMonth(t) || isWeekday(t));
}

export function isNumberText(text: string): boolean {
  const t = text.trim().replace(/[.;:]+$/, '');
  return /^[$£]?\s?\d[\d,.\s]*(?:\s?(?:c|cts?|cents|lbs?|tons?|oz|per\s+\w+|%))?$/i.test(t) || /^\d+\s*(?:\d\/\d)$/.test(t);
}

export function fieldType(text: string): FieldType {
  const t = text.trim();
  if (!t) return 'empty';
  if (isDateText(t)) return 'date';
  if (isNumberText(t)) return 'number';
  if (/^[A-Z][A-Za-z'.\-]*(\s+[A-Za-z][A-Za-z'.\-]*)*$/.test(t)) return 'proper';
  return 'text';
}

/** Leading role word of a field ("from" in "from Maui"), lower case; undefined when the field has none. */
export function roleWord(text: string): string | undefined {
  const m = /^([A-Za-z]+)\.?\s+\S/.exec(text.trim());
  if (!m) return undefined;
  const w = m[1].toLowerCase();
  return ROLE_WORDS.includes(w) ? w : undefined;
}
