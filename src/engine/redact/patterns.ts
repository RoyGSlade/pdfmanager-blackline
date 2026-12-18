/** What to look for: sensitive-number patterns plus the caller's own words and expressions. */

export type PiiKind = 'ssn' | 'ein' | 'id9' | 'account' | 'card';

export interface RedactTarget {
  /** Stable id used in reports: "pii:ssn", "keyword:Secret", "regex:..." */
  id: string;
  kind: 'pii' | 'keyword' | 'regex';
  label: string;
  /** Global regex; tested on page text and on string values. */
  regex: RegExp;
  /** Extra check on a match (Luhn for cards). */
  accept?: (match: string) => boolean;
}

const luhn = (s: string) => {
  const d = s.replace(/\D/g, '');
  if (d.length < 13 || d.length > 19) return false;
  let sum = 0;
  for (let i = 0; i < d.length; i++) {
    let n = Number(d[d.length - 1 - i]);
    if (i % 2 === 1) { n *= 2; if (n > 9) n -= 9; }
    sum += n;
  }
  return sum % 10 === 0;
};

export const PII_TARGETS: Record<PiiKind, RedactTarget> = {
  ssn: { id: 'pii:ssn', kind: 'pii', label: 'Social Security number (123-45-6789)', regex: /(?<!\d)\d{3}[- ]\d{2}[- ]\d{4}(?!\d)/g },
  ein: { id: 'pii:ein', kind: 'pii', label: 'Employer ID number (12-3456789)', regex: /(?<!\d)\d{2}-\d{7}(?!\d)/g },
  id9: { id: 'pii:id9', kind: 'pii', label: 'Nine-digit number (SSN, EIN or routing number without dashes)', regex: /(?<!\d)\d{9}(?!\d)/g },
  account: { id: 'pii:account', kind: 'pii', label: 'Account number (8 to 17 digits)', regex: /(?<![\d-])(?:\d{4}[- ]\d{4}[- ]\d{4}[- ]\d{1,6}|\d{8}|\d{10,17})(?![\d-])/g },
  card: { id: 'pii:card', kind: 'pii', label: 'Payment card number', regex: /(?<!\d)\d{4}[- ]?\d{4}[- ]?\d{4}[- ]?\d{1,7}(?!\d)/g, accept: luhn },
};

export const ALL_PII: PiiKind[] = ['ssn', 'ein', 'id9', 'account', 'card'];

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export interface TargetSpec {
  pii?: PiiKind[] | 'all';
  keywords?: string[];
  /** JavaScript regular expression sources. */
  regex?: string[];
  ignoreCase?: boolean;
  wholeWord?: boolean;
}

export function compileTargets(spec: TargetSpec): RedactTarget[] {
  const out: RedactTarget[] = [];
  const kinds = spec.pii === 'all' ? ALL_PII : spec.pii ?? [];
  for (const k of kinds) out.push({ ...PII_TARGETS[k], regex: new RegExp(PII_TARGETS[k].regex.source, 'g') });
  const flags = spec.ignoreCase === false ? 'g' : 'gi';
  for (const word of spec.keywords ?? []) {
    const trimmed = word.trim();
    if (!trimmed) continue;
    const body = trimmed.split(/\s+/).map(escapeRe).join('\\s+');
    out.push({ id: `keyword:${trimmed}`, kind: 'keyword', label: trimmed, regex: new RegExp(spec.wholeWord ? `(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])` : body, flags + 'u') });
  }
  for (const source of spec.regex ?? []) {
    let re: RegExp;
    try { re = new RegExp(source, flags.includes('i') ? 'gi' : 'g'); } catch { throw new Error(`"${source}" is not a valid regular expression.`); }
    out.push({ id: `regex:${source}`, kind: 'regex', label: source, regex: re });
  }
  return out;
}

/** All matches of one target in a text, as [start, end) character ranges. */
export function findMatches(target: RedactTarget, text: string): [number, number][] {
  const out: [number, number][] = [];
  const re = new RegExp(target.regex.source, target.regex.flags.includes('g') ? target.regex.flags : target.regex.flags + 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m[0].length === 0) { re.lastIndex++; continue; }
    if (!target.accept || target.accept(m[0])) out.push([m.index, m.index + m[0].length]);
  }
  return out;
}
