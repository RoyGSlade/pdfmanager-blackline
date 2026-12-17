/**
 * Text-to-speech stream: prose only, no page numbers or symbol noise, notes
 * moved to the end of the chapter, roman numerals spoken as words, and chunks
 * that end on sentence boundaries.
 */
import { balanceQuotes } from '../textclean/normalize';
import { isKnownWord } from '../textclean/lexicon';
import type { Element, ReflowDocument } from './model';

const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const ORD_ONES = ['zeroth', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth', 'thirteenth', 'fourteenth', 'fifteenth', 'sixteenth', 'seventeenth', 'eighteenth', 'nineteenth'];
const ORD_TENS = ['', '', 'twentieth', 'thirtieth', 'fortieth', 'fiftieth', 'sixtieth', 'seventieth', 'eightieth', 'ninetieth'];

export function numberToWords(n: number): string {
  if (n < 0 || !Number.isInteger(n)) return String(n);
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? '-' + ONES[n % 10] : '');
  if (n < 1000) return ONES[Math.floor(n / 100)] + ' hundred' + (n % 100 ? ' ' + numberToWords(n % 100) : '');
  if (n < 1000000) return numberToWords(Math.floor(n / 1000)) + ' thousand' + (n % 1000 ? ' ' + numberToWords(n % 1000) : '');
  return String(n);
}

export function numberToOrdinal(n: number): string {
  if (n < 20) return ORD_ONES[n];
  if (n < 100) return n % 10 === 0 ? ORD_TENS[n / 10] : TENS[Math.floor(n / 10)] + '-' + ORD_ONES[n % 10];
  const head = numberToWords(n - (n % 100));
  return n % 100 === 0 ? head.replace(/hundred$/, 'hundredth') : head + ' ' + numberToOrdinal(n % 100);
}

const ROMAN_VAL: Record<string, number> = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 };

/** Value of a well-formed roman numeral, or 0 when the token is not one. */
export function romanToInt(token: string): number {
  const t = token.toLowerCase();
  if (!/^m{0,4}(cm|cd|d?c{0,3})(xc|xl|l?x{0,3})(ix|iv|v?i{0,3})$/.test(t) || !t) return 0;
  let total = 0;
  for (let i = 0; i < t.length; i++) {
    const v = ROMAN_VAL[t[i]];
    const next = ROMAN_VAL[t[i + 1]] ?? 0;
    total += v < next ? -v : v;
  }
  return total;
}

const LABEL_WORDS = '(Chapter|Chap\\.|Book|Part|Volume|Vol\\.|Section|Sec\\.|Act|Scene|Canto|Appendix|Plate|Table|Figure|Fig\\.|Article|Art\\.|Psalm|Epistle|Lecture|Letter|Stanza|Number|No\\.)';
const LABEL_EXPAND: Record<string, string> = { 'chap.': 'Chapter', 'vol.': 'Volume', 'sec.': 'Section', 'fig.': 'Figure', 'art.': 'Article', 'no.': 'Number' };

/** Roman numerals spoken as words: "Chapter IV" -> "Chapter four", "Henry VIII" -> "Henry the eighth", "p. xii" -> "page twelve". */
export function speakRomanNumerals(text: string): string {
  let t = text;
  t = t.replace(new RegExp(`\\b${LABEL_WORDS}\\s+([IVXLCDM]{1,8})\\b(?![a-z])`, 'gi'), (m, label: string, num: string) => {
    const v = romanToInt(num);
    if (!v) return m;
    const expanded = LABEL_EXPAND[label.toLowerCase()];
    const word = expanded ? (label === label.toUpperCase() ? expanded.toUpperCase() : expanded) : label;
    return `${word} ${numberToWords(v)}`;
  });
  t = t.replace(/\b(pp?\.|pages?)\s+([ivxlcdm]{1,8})(?:\s*[–—-]\s*([ivxlcdm]{1,8}))?\b/g, (m, p: string, a: string, b?: string) => {
    const va = romanToInt(a);
    if (!va) return m;
    const word = p.startsWith('pp') || p === 'pages' ? 'pages' : 'page';
    if (b) {
      const vb = romanToInt(b);
      return vb ? `${word} ${numberToWords(va)} to ${numberToWords(vb)}` : m;
    }
    return `${word} ${numberToWords(va)}`;
  });
  // regnal and name numbers: "Henry VIII", "Louis XIV", "Pius IX", "Henry V"
  t = t.replace(/\b([A-Z][a-z]{2,})\s+([IVX]{1,5})\b(?![a-z])/g, (m, name: string, num: string) => {
    if (num === 'I') return m;
    const v = romanToInt(num);
    return v && v <= 30 ? `${name} the ${numberToOrdinal(v)}` : m;
  });
  return t;
}

const ABBREV = new Set(['mr', 'mrs', 'ms', 'dr', 'st', 'mt', 'col', 'gen', 'capt', 'lieut', 'lt', 'sgt', 'maj', 'rev', 'hon', 'gov', 'sen', 'rep', 'prof', 'vs', 'etc', 'co', 'inc', 'jr', 'sr', 'no', 'vol', 'ch', 'pp', 'p', 'fig', 'viz', 'cf', 'ed', 'eds', 'dept', 'esq', 'mme', 'messrs', 'pres', 'supt', 'ft', 'sq', 'approx', 'ca', 'lat', 'long', 'cr', 'ult', 'inst', 'prox', 'a.m', 'p.m', 'i.e', 'e.g', 'u.s', 'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sept', 'sep', 'oct', 'nov', 'dec']);

/** Splits prose into sentences, leaving abbreviations and initials alone. */
export function splitSentences(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  const re = /([.?!…]+)(["”’')\]]*)(\s+)(?=["“‘(\[]?[A-Z0-9])/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const end = m.index + m[1].length + m[2].length;
    const before = text.slice(start, m.index);
    const lastWord = /([A-Za-z.]+)$/.exec(before)?.[1]?.toLowerCase().replace(/\.$/, '') ?? '';
    if (m[1] === '.' && (ABBREV.has(lastWord) || /^[a-z]$/.test(lastWord))) continue;
    out.push(text.slice(start, end).trim());
    start = m.index + m[0].length;
  }
  const rest = text.slice(start).trim();
  if (rest) out.push(rest);
  return out;
}

/** Packs sentences into chunks of at most `maxChars`. A sentence longer than that is split at clause marks or spaces. */
export function chunkText(text: string, maxChars = 1000): string[] {
  const chunks: string[] = [];
  let cur = '';
  const push = () => { if (cur.trim()) chunks.push(cur.trim()); cur = ''; };
  for (const sentence of splitSentences(text)) {
    if (sentence.length > maxChars) {
      push();
      let rest = sentence;
      while (rest.length > maxChars) {
        let cut = Math.max(rest.lastIndexOf('; ', maxChars), rest.lastIndexOf(': ', maxChars), rest.lastIndexOf(', ', maxChars));
        if (cut < maxChars * 0.4) cut = rest.lastIndexOf(' ', maxChars);
        if (cut <= 0) cut = maxChars;
        chunks.push(rest.slice(0, cut + 1).trim());
        rest = rest.slice(cut + 1);
      }
      cur = rest;
      continue;
    }
    if (cur && cur.length + 1 + sentence.length > maxChars) push();
    cur = cur ? `${cur} ${sentence}` : sentence;
  }
  push();
  return chunks;
}

/** Footnote and reference marks that stick to words: "word*", "word†", "word[12]", "word¹". */
export function stripNoteMarks(text: string): string {
  return text
    .replace(/\[\d{1,3}\]/g, '')
    .replace(/(?<=[A-Za-z.,;:!?"”’)])[*†‡§¶¹²³⁰-⁹]+/g, '')
    .replace(/(?<=[A-Za-z])\^\d{1,3}\b/g, '');
}

/** Removes symbols a voice would read aloud as noise. Keeps normal punctuation. */
export function stripOrphanSymbols(text: string): string {
  let t = text;
  // runs of ornaments ("* * *", "~~~~", "_____", "= = =") are dropped
  t = t.replace(/(?:^|\s)(?:[*•·⁃~=_#^|<>\\/+—–-]\s*){3,}(?=\s|$)/g, ' ');
  // stray symbol tokens standing alone
  t = t.replace(/(?<=^|\s)[^\p{L}\p{N}\s.,;:!?'"“”‘’()\-—–…]+(?=\s|$)/gu, ' ');
  // pipes and backslashes inside text
  t = t.replace(/[|\\~^_<>{}¦‖]+/g, ' ');
  return t.replace(/\s{2,}/g, ' ').trim();
}

/** Imprint lines of a title or copyright page: not part of what the author wrote, and a voice should not read them. */
const IMPRINT = /\b(?:copyright|all rights reserved|entered according to act|printed in (?:the )?(?:u\.?s\.?a|united states|great britain|england)|university press|library of congress|electrotyped|stereotyped by)\b/i;
/** Headings of pages that are lists of titles and page numbers. */
const LIST_HEADING = /^\W*(?:list of (?:illustrations|plates|maps|figures|tables)|(?:table of )?contents|illustrations|index)\W*$/i;

/** True when a paragraph is an imprint line (short, with an imprint phrase). */
export function isImprintLine(text: string): boolean {
  return text.length < 240 && (IMPRINT.test(text) || /^\W*(?:1[5-9]\d\d|20[0-2]\d)\W+[Bb][Yy]\s+[A-Z][A-Z .,&'-]{4,}$/.test(text.trim()));
}

/** Scan debris read as text ("Ro eee oe se ee ee"): four or more words, under a third of them real. */
export function isDebris(text: string): boolean {
  const toks = text.split(/\s+/).map(w => w.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '')).filter(w => w.length > 0);
  if (toks.length < 4) return false;
  const real = toks.filter(w => w.length >= 3 && isKnownWord(w.toLowerCase())).length;
  const tiny = toks.filter(w => w.length <= 2).length;
  return real / toks.length < 0.34 && tiny / toks.length >= 0.4;
}

/**
 * A scrap of ornament or stanza mark read as a paragraph ("J! 4 erst.", "Vrs 0."): at most four tokens, a stray number among
 * them, and nothing else that is a word. "Chapter 4" and "Part 2" keep their words, so they stay.
 */
export function isStrayMarks(text: string): boolean {
  const toks = text.split(/\s+/).filter(Boolean);
  if (toks.length < 2 || toks.length > 4) return false;
  if (!toks.some(t => /^\W*\d{1,3}\W*$/.test(t))) return false;
  const words = toks.filter(t => !/^\W*\d{1,3}\W*$/.test(t)).map(t => t.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, ''));
  return words.length > 0 && words.every(w => w.length <= 4 && !(w.length >= 3 && isKnownWord(w.toLowerCase()) && /^\p{Ll}|^\p{Lu}\p{Ll}+$/u.test(w)) || w.length === 0);
}

/** An entry of a list of titles: short, and it ends in a page number, a dot leader or a plate word. */
function isListEntry(text: string): boolean {
  const t = text.trim();
  // several entries run together: page numbers and dot leaders all through it
  const words = t.split(/\s+/).length;
  const leaders = (t.match(/(?:\s\.){2,}|\.{3,}|\s\d{1,3}(?=\s+["\u201c\u2018A-Z]|\W*$)/g) ?? []).length;
  if (words >= 12 && leaders >= 3 && leaders / words >= 0.1) return true;
  return t.length < 100 || t.length < 170 && (/[\s.\u2026]\d{1,4}\W*$/.test(t) || /(?:frontispiece|tail-?piece|vignette)\W*$/i.test(t) || t.split(/\s+/).length <= 4);
}

function speakable(text: string): string {
  // plain quotes and apostrophes: they are what the text says, and voices read them the same
  let t = stripNoteMarks(text).replace(/[\u201c\u201d]/g, '"').replace(/[\u2018\u2019]/g, "'");
  t = speakRomanNumerals(t);
  t = t.replace(/&c\./g, 'et cetera').replace(/\s&\s/g, ' and ');
  // dashes stay: voices pause on them, and they are part of the sentence as printed
  t = t.replace(/\s*\u2014\s*/g, '\u2014').replace(/\s+,/g, ',').replace(/,\s*,/g, ',');
  t = stripOrphanSymbols(t);
  t = balanceQuotes(t);
  return t.replace(/\s{2,}/g, ' ').trim();
}

/** ALL-CAPS headings are read letter by letter by some voices; set them in title case. */
function unshout(spoken: string, original: string): string {
  const letters = original.replace(/[^A-Za-z]/g, '');
  if (letters.length < 3 || letters !== letters.toUpperCase()) return spoken;
  return spoken.toLowerCase().replace(/\b([a-z])([a-z']*)/g, (_m, a: string, rest: string) => a.toUpperCase() + rest);
}

function terminate(s: string): string {
  if (/[.?!…:;]["”’')]*$/.test(s)) return s;
  // a line of verse or a clipped sentence ends on a comma or dash: close it with a full stop in its place
  return /[,\-—–]$/.test(s) ? s.replace(/[,\-—–]+$/, '.') : s + '.';
}

export interface TtsChunk {
  index: number;
  chapter: number;
  text: string;
}

export interface TtsResult {
  /** Spoken text, paragraphs separated by a blank line. */
  text: string;
  chunks: TtsChunk[];
  chapters: number;
  /** Footnotes moved to the end of their chapter. */
  notesMoved: number;
  skipped: { captions: number; figures: number; tables: number; ads: number };
}

export interface TtsOptions {
  /** Longest chunk in characters. Default 1000. */
  maxChars?: number;
  /** Read captions (default false: treated as marginalia). */
  includeCaptions?: boolean;
}

/** Builds the speech stream from a reflowed document. */
export function buildTts(doc: ReflowDocument, options: TtsOptions = {}): TtsResult {
  const maxChars = options.maxChars ?? 1000;
  const chapters: { blocks: string[]; notes: string[] }[] = [{ blocks: [], notes: [] }];
  const skipped = { captions: 0, figures: 0, tables: 0, ads: 0 };
  let notesMoved = 0;
  const cur = () => chapters[chapters.length - 1];
  let inList = false;
  for (const el of doc.elements as Element[]) {
    // a list of illustrations or contents is not read: skip its entries until prose or the next heading
    if (inList) {
      if (el.kind === 'paragraph' && isListEntry(el.text)) continue;
      if (el.kind === 'caption' || el.kind === 'figure' || el.kind === 'table' || el.kind === 'pageBreak') { if (el.kind === 'caption') skipped.captions++; continue; }
      inList = false;
    }
    switch (el.kind) {
      case 'heading': {
        if (LIST_HEADING.test(el.text.trim())) { inList = true; break; }
        if (isStrayMarks(el.text)) break;
        const text = unshout(speakable(el.text), el.text);
        if (!text) break;
        if (el.level === 1 && (cur().blocks.length || cur().notes.length)) chapters.push({ blocks: [], notes: [] });
        cur().blocks.push(terminate(text));
        break;
      }
      case 'paragraph': {
        if (isImprintLine(el.text) || /\.{5,}|(?:\.\s){4,}/.test(el.text) || isDebris(el.text) || isStrayMarks(el.text)) break;
        const t = speakable(el.text);
        // a lone number or numeral is a stanza or page mark, not speech
        if (!t || /^[\W_]*(?:\d{1,4}|[ivxlcdm]{1,7})[\W_]*$/i.test(t) || t.replace(/[^\p{L}\p{N}]/gu, '').length < 2) break;
        cur().blocks.push(terminate(t));
        break;
      }
      case 'step': { const t = speakable(el.item.text); if (t) cur().blocks.push(terminate(`Step ${/^\d+/.test(el.item.marker) || /^\(\d/.test(el.item.marker) ? el.item.marker.replace(/\D/g, '') : el.item.marker.replace(/[^a-z]/gi, '')}. ${t}`)); break; }
      case 'callout': { const t = speakable(el.text); if (t) cur().blocks.push(terminate(`${(el.label ?? 'note').charAt(0) + (el.label ?? 'note').slice(1).toLowerCase()}. ${t}`)); break; }
      case 'footnote': { const t = speakable(el.text); if (t) { cur().notes.push(terminate(t)); notesMoved++; } break; }
      case 'caption': if (options.includeCaptions) { const t = speakable(el.text); if (t) cur().blocks.push(terminate(t)); } else skipped.captions++; break;
      case 'figure': skipped.figures++; break;
      case 'table': skipped.tables++; break;
      case 'ad': skipped.ads++; break;
      case 'pageBreak': break;
    }
  }
  const paragraphs: string[] = [];
  const chunks: TtsChunk[] = [];
  let idx = 0;
  chapters.forEach((ch, ci) => {
    const items = [...ch.blocks];
    if (ch.notes.length) items.push('Notes.', ...ch.notes);
    for (const p of items) {
      paragraphs.push(p);
      for (const c of chunkText(p, maxChars)) chunks.push({ index: idx++, chapter: ci + 1, text: c });
    }
  });
  return { text: paragraphs.join('\n\n') + (paragraphs.length ? '\n' : ''), chunks, chapters: chapters.filter(c => c.blocks.length || c.notes.length).length, notesMoved, skipped };
}

export interface TtsIssue {
  rule: 'orphan-symbol' | 'stray-numeral' | 'unclosed-quote' | 'line-end-hyphen' | 'chunk-boundary' | 'control-char';
  detail: string;
}

/** Automated TTS lint: the things that make a voice stumble. Empty list = clean. */
export function lintTts(result: Pick<TtsResult, 'text' | 'chunks'>): TtsIssue[] {
  const issues: TtsIssue[] = [];
  const paras = result.text.split(/\n{2,}/).map(p => p.trim()).filter(Boolean);
  for (const p of paras) {
    const sym = /(?:^|\s)([^\p{L}\p{N}\s.,;:!?'"“”‘’()\-—–…]+)(?=\s|$)/u.exec(p);
    if (sym) issues.push({ rule: 'orphan-symbol', detail: `"${sym[1]}" in: ${p.slice(0, 50)}` });
    if (/^[\W_]*(?:\d{1,4}|[ivxlcdm]{1,6})[\W_]*$/i.test(p) && !/^[a-z]{2,}$/i.test(p)) issues.push({ rule: 'stray-numeral', detail: p });
    const open = (p.match(/“/g) ?? []).length;
    const close = (p.match(/”/g) ?? []).length;
    const straight = (p.match(/"/g) ?? []).length;
    if (open !== close || straight % 2 === 1) issues.push({ rule: 'unclosed-quote', detail: p.slice(0, 60) });
    if (/[A-Za-z][-‐]\s*$/.test(p) || /[A-Za-z]-\s+[a-z]/.test(p)) issues.push({ rule: 'line-end-hyphen', detail: p.slice(0, 60) });
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f�]/.test(p)) issues.push({ rule: 'control-char', detail: p.slice(0, 40) });
  }
  for (const c of result.chunks) {
    if (!/[.?!…:;]["”’')]*$/.test(c.text)) issues.push({ rule: 'chunk-boundary', detail: `chunk ${c.index} ends: ...${c.text.slice(-30)}` });
  }
  return issues;
}

/** Minimal SSML: one <p> per paragraph, one <s> per sentence. */
export function toSsml(result: Pick<TtsResult, 'text'>): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const paras = result.text.split(/\n{2,}/).map(p => p.trim()).filter(Boolean);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<speak version="1.1" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="en-US">\n${paras.map(p => `<p>${splitSentences(p).map(s => `<s>${esc(s)}</s>`).join('')}</p>`).join('\n')}\n</speak>\n`;
}
