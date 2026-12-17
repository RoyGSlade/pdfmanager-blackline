/**
 * Index and catalog entries from word boxes: periodical and book indexes
 * (entry, sub-entry, page references, dotted leaders), and numbered catalog
 * items ("Number 4207 ... Price: $350"). Reads columns, strips leaders, keeps
 * hanging-indent continuation lines with their entry.
 */
import { groupWordsIntoLines, type Line, type Word } from '../doc/model';
import { repairDigits, stripLeaders } from './cells';
import { median, splitColumns, typicalHeight } from './geometry';
import { mergeNumberColumns } from './leaders';

export interface PageRef {
  /** As read, e.g. "144" or "21-25"; OCR letters read for digits are already turned into digits (the original is in `raw`). */
  text: string;
  /** The reference as OCR returned it, only when it was repaired. */
  raw?: string;
  from: number;
  to?: number;
  /** True when OCR letters were turned into digits to read it. */
  repaired?: boolean;
}

export interface IndexEntry {
  /** Entry text without leaders and page numbers. */
  heading: string;
  pages: PageRef[];
  /** Entries indented under this one. */
  subEntries: IndexEntry[];
  /** Letter heading seen above the entry in the source, if any. */
  letter?: string;
  /** 1-based PDF page the entry starts on. */
  sourcePage: number;
  /** 0-based text column on that page. */
  column: number;
}

export interface IndexPageInput {
  pageNumber: number;
  width: number;
  height: number;
  words: Word[];
}

export interface IndexParse {
  entries: IndexEntry[];
  stats: {
    pages: number;
    entries: number;
    subEntries: number;
    withPageRefs: number;
    /** Share of entries (including sub-entries) that end in at least one page reference. */
    refShare: number;
    repairedRefs: number;
  };
}

const JUNK = /^[.\-_·•'`‘’“”"=,:;~*^<>()|{}\[\]\\/!?]+$/;
const REF_ITEM = String.raw`(?:\d{1,4}|[0-9OlISBZ]{2,4}|(?=[^\s\d]*\d)[0-9OolISsBZzgG|!i§&]{2,4})(?:\s*[-–—]\s*(?:\d{1,4}|[0-9OlISBZ]{1,4}))?`;
const REF_TAIL = new RegExp(String.raw`(?:^|[\s.,;:…])((?:${REF_ITEM})(?:\s*[,;]\s*(?:${REF_ITEM}))*)[\s.,;:]*$`);

/** Splits a refs string such as "144, 180, 21-25" into page refs; undefined if it is not plausible. */
export function parsePageRefs(text: string): PageRef[] | undefined {
  const refs: PageRef[] = [];
  for (const part of text.split(/\s*[,;]\s*/)) {
    const p = part.trim();
    if (!p) continue;
    const range = /^(.+?)\s*[-–—]\s*(.+)$/.exec(p);
    const one = (s: string): { n: number; repaired: boolean; text: string } | undefined => {
      if (/^\d{1,4}$/.test(s)) return { n: Number(s), repaired: false, text: s };
      const fixed = repairDigits(s);
      return fixed && /^\d{1,4}$/.test(fixed) ? { n: Number(fixed), repaired: true, text: fixed } : undefined;
    };
    if (range) {
      const a = one(range[1].trim()), b = one(range[2].trim());
      if (!a || !b) return undefined;
      const fixed = a.repaired || b.repaired;
      refs.push({ text: fixed ? `${a.text}-${b.text}` : p, ...(fixed ? { raw: p } : {}), from: a.n, to: b.n, repaired: fixed || undefined });
    } else {
      const a = one(p);
      if (!a) return undefined;
      refs.push({ text: a.text, ...(a.repaired ? { raw: p } : {}), from: a.n, repaired: a.repaired || undefined });
    }
  }
  return refs.length ? refs : undefined;
}

interface Parsed {
  text: string;
  refs: PageRef[];
  /** line left edge in points */
  x: number;
  /** text height */
  h: number;
  /** Line ended in leaders (dots) before its refs. */
  leader: boolean;
}

/** Separates the page references at the end of a line from its text. */
export function splitLineRefs(rawText: string): { text: string; refs: PageRef[]; leader: boolean } {
  const { text: noLeader, hadLeader } = stripLeaders(rawText.replace(/(^|\s)['‘’`´]+(?=\d)/g, '$1'));
  const m = REF_TAIL.exec(noLeader);
  if (m) {
    const refs = parsePageRefs(m[1]);
    // A bare number glued to a title ("Vol 3") only counts when a leader, a comma or a sentence stop precedes it, or it is clearly a ref list.
    if (refs) {
      const head = noLeader.slice(0, m.index + (m[0].startsWith(m[1]) ? 0 : m[0].indexOf(m[1]))).replace(/[\s.,;:…-]+$/, '').trim();
      const plausible = hadLeader || refs.length > 1 || /[.,;:]\s*$/.test(noLeader.slice(0, m.index + 1)) || /\s/.test(m[0].charAt(0)) || head.length > 0;
      if (plausible && head.length > 0) return { text: head, refs, leader: hadLeader };
      // The whole line is page references (the list of an entry that wrapped): no text, only refs.
      if (head.length === 0 && (refs.length > 1 || refs[0].from > 0) && /^[\d\s,;.\-–—OlIS]+$/.test(noLeader)) return { text: '', refs, leader: hadLeader };
    }
  }
  return { text: noLeader.replace(/[\s.,;:…]+$/, '').trim() || noLeader, refs: [], leader: hadLeader };
}

function lineText(line: Line): string {
  return line.words.filter(w => !JUNK.test(w.text)).map(w => w.text).join(' ').replace(/\s{2,}/g, ' ').trim();
}

function isFurniture(text: string, line: Line, pageHeight: number): boolean {
  const t = text.trim();
  if (!t) return true;
  if (/^(?:page|pagr|p\.?)\.?(?:\s+page\.?)*$/i.test(t)) return true;
  if (/^index(?:\s+to\s+volume\s+[IVXLC0-9]+)?\.?$/i.test(t)) return true;
  if (/^[ivxlc]+$/i.test(t) && t.length <= 4) return true;
  if (/^\d{1,4}$/.test(t) && (line.box.y < pageHeight * 0.1 || line.box.y > pageHeight * 0.9)) return true;
  if (line.box.y < pageHeight * 0.08 && /index|volume|vol\./i.test(t) && !/\d{2,}\s*$/.test(t)) return true;
  return false;
}

/**
 * Page numbers line up on the column's right edge. Words that start beyond that edge are not part of the
 * column (the next page's margin, a binding shadow) and would otherwise hide the page number behind junk.
 */
export function trimBeyondRefColumn(words: Word[]): Word[] {
  const refs = words.filter(w => /^\d{1,4}[,.;]?$/.test(w.text.trim()));
  if (refs.length < 5) return words;
  const rights = refs.map(w => w.box.x + w.box.w).sort((a, b) => a - b);
  const edge = rights[Math.floor(rights.length * 0.75)];
  return words.filter(w => w.box.x <= edge);
}

/** Parses index pages into entries. */
export function parseIndexPages(pages: IndexPageInput[]): IndexParse {
  const entries: IndexEntry[] = [];
  let current: { entry: IndexEntry; target: IndexEntry; complete: boolean } | undefined;
  let letter: string | undefined;

  for (const page of [...pages].sort((a, b) => a.pageNumber - b.pageNumber)) {
    // The blank gap left by erased leaders can look like a gutter; a strip of page numbers belongs to the column before it.
    const cols = mergeNumberColumns(splitColumns(page.words, page.width, { minGutter: 6, maxColumns: 3 }));
    cols.forEach((col, ci) => {
      const lines = groupWordsIntoLines(trimBeyondRefColumn(col.words).filter(w => !JUNK.test(w.text) || /^[.]$/.test(w.text) === false));
      const textLines = lines
        .map(l => ({ line: l, text: lineText(l) }))
        .filter(l => !isFurniture(l.text, l.line, page.height));
      if (!textLines.length) return;
      const h = typicalHeight(col.words);
      const xs = textLines.map(l => l.line.box.x).sort((a, b) => a - b);
      const margin = xs[Math.floor(xs.length * 0.15)];
      const indentStep = Math.max(h * 0.9, 6);
      for (const { line, text } of textLines) {
        // single capital letter heading
        if (/^[A-Z]\.?$/.test(text)) { letter = text[0]; continue; }
        const indent = (line.box.x - margin) / indentStep;
        const { text: head, refs, leader } = splitLineRefs(text);
        const p: Parsed = { text: head, refs, x: line.box.x, h, leader };
        if (!head && refs.length && current) {
          // wrapped list of page references belongs to the entry above
          current.target.pages.push(...refs);
          current.complete = true;
          continue;
        }
        const startsLower = /^[a-z]/.test(head);
        const isIndented = indent >= 0.8;
        if (current && !current.complete && (isIndented || startsLower) && head) {
          // hanging-indent continuation of the entry above
          current.target.heading = joinText(current.target.heading, head);
          if (refs.length) { current.target.pages.push(...refs); current.complete = true; }
          continue;
        }
        if (current && current.complete && isIndented && head && !startsLower) {
          const sub: IndexEntry = { heading: head, pages: refs, subEntries: [], letter, sourcePage: page.pageNumber, column: ci };
          current.entry.subEntries.push(sub);
          current = { entry: current.entry, target: sub, complete: refs.length > 0 };
          continue;
        }
        if (!head) continue;
        if (!current && startsLower && entries.length === 0) continue; // leading fragment of a column cut
        if (current && !current.complete && !isIndented && !startsLower && refs.length === 0 && /[,]$/.test(current.target.heading)) {
          current.target.heading = joinText(current.target.heading, head);
          continue;
        }
        const entry: IndexEntry = { heading: head, pages: refs, subEntries: [], letter, sourcePage: page.pageNumber, column: ci };
        entries.push(entry);
        current = { entry, target: entry, complete: refs.length > 0 };
        void p;
      }
    });
  }
  const all = entries.flatMap(e => [e, ...e.subEntries]);
  const withRefs = all.filter(e => e.pages.length > 0).length;
  return {
    entries,
    stats: {
      pages: pages.length,
      entries: entries.length,
      subEntries: entries.reduce((s, e) => s + e.subEntries.length, 0),
      withPageRefs: withRefs,
      refShare: all.length ? Math.round((withRefs / all.length) * 1000) / 1000 : 0,
      repairedRefs: all.reduce((s, e) => s + e.pages.filter(r => r.repaired).length, 0),
    },
  };
}

function joinText(a: string, b: string): string {
  if (/[a-z]-$/.test(a) && /^[a-z]/.test(b)) return a.slice(0, -1) + b;
  return `${a} ${b}`.replace(/\s{2,}/g, ' ');
}

// ---- catalog entries ("Number 4207 ... Price: $350") ----

export interface CatalogEntry {
  /** Heading line above the number (maker, place, year). */
  heading: string;
  /** Catalog number as printed. */
  number: string;
  /** Description text between the number line and the price. */
  description: string;
  price?: string;
  /** Page label printed on the page ("28"), when found. */
  pageLabel?: string;
  /** 1-based PDF page. */
  sourcePage: number;
}

const NUMBER_LINE = /^(?:number|no\.?|item|lot|cat(?:alog)?\.?\s*no\.?)\s*[:.]?\s*([0-9OlIrt|!]{2,6}[A-Za-z]?)\b[.:,]?\s*(.*)$/i;
const PRICE = /\b(price|pr\.?)\s*[:.]?\s*(\$?\s?[0-9][0-9,.]*)/i;

/** Parses numbered catalog items (rare book / instrument dealers' catalogs). */
export function parseCatalogEntries(pages: IndexPageInput[]): CatalogEntry[] {
  const out: CatalogEntry[] = [];
  for (const page of [...pages].sort((a, b) => a.pageNumber - b.pageNumber)) {
    const lines = groupWordsIntoLines(page.words).map(l => ({ l, t: l.words.map(w => w.text).join(' ').replace(/\s+/g, ' ').trim() })).filter(x => x.t);
    const pageLabel = findPageLabel(lines.map(x => x.l), page.height);
    for (let i = 0; i < lines.length; i++) {
      const m = NUMBER_LINE.exec(lines[i].t);
      if (!m) continue;
      const numRaw = m[1];
      // the keyword before the figure ("Number ...") is evidence enough to read an italic 1 that came out as r or t
      if ((numRaw.match(/\d/g) ?? []).length < 2) continue;
      const asDigits = numRaw.replace(/[rt]/g, '1');
      const number = /^\d+[A-Za-z]?$/.test(numRaw) ? numRaw : /^\d+$/.test(asDigits) ? asDigits : (repairDigits(asDigits) ?? numRaw);
      // heading: nearest line above that is not a price / description of the previous entry
      let heading = '';
      for (let k = i - 1; k >= Math.max(0, i - 2); k--) {
        const t = lines[k].t;
        if (PRICE.test(t) || NUMBER_LINE.test(t)) break;
        if (lines[i].l.box.y - (lines[k].l.box.y + lines[k].l.box.h) > typicalHeight(lines[i].l.words) * 2.2) break;
        if (t.length >= 4) { heading = t; break; }
      }
      const desc: string[] = [];
      if (m[2]) desc.push(m[2]);
      let price: string | undefined;
      for (let j = i + 1; j < lines.length; j++) {
        const t = lines[j].t;
        const pm = PRICE.exec(t);
        if (pm) { price = pm[2].replace(/\s+/g, ''); break; }
        if (NUMBER_LINE.test(t)) break;
        if (lines[j].l.box.y - (lines[j - 1].l.box.y + lines[j - 1].l.box.h) > typicalHeight(lines[j].l.words) * 2.6) break;
        desc.push(t);
        if (desc.length > 12) break;
      }
      out.push({ heading: heading.replace(/\s+/g, ' '), number, description: desc.join(' ').replace(/(\w)- (\w)/g, '$1$2'), price, pageLabel, sourcePage: page.pageNumber });
    }
  }
  return out;
}

function findPageLabel(lines: Line[], pageHeight: number): string | undefined {
  const top = lines.filter(l => l.box.y < pageHeight * 0.14 || l.box.y > pageHeight * 0.9);
  for (const l of top) {
    const t = l.words.map(w => w.text).join(' ');
    const m = /^\[?\s*(\d{1,4})\s*[\]|]|[\[|]\s*(\d{1,4})\s*\]?\s*$|^(\d{1,4})\s+[A-Za-z]/.exec(t) ?? /^\s*(\d{1,4})\s*$/.exec(t);
    if (m) return m[1] ?? m[2] ?? m[3];
  }
  return undefined;
}

export { median };
