/**
 * Bibliographic metadata of a technical report from its first pages: title,
 * authors, report number, date, abstract, lists of figures and tables.
 * Works on words (text layer for born-digital reports, OCR for scans), so it
 * never uses a scan's hidden text layer.
 *
 * All rules are generic (layout and wording patterns of NASA / NACA / AIAA
 * reports); there is no per-file knowledge.
 */
import { groupWordsIntoLines, type Line, type Word } from '../doc/model';
import { splitColumns, median } from '../tables/geometry';
import { stripLeaders } from '../tables/cells';

export interface ReportPage {
  pageNumber: number;
  width: number;
  height: number;
  words: Word[];
}

export interface ListEntry {
  /** "1", "2a", "A-3": the number as printed. */
  id: string;
  title: string;
  /** Page the entry points to: from a list of figures/tables, else the page where the caption was found. */
  page?: number;
  /** Where the entry came from. */
  from: 'list' | 'caption';
}

export interface ReportMetadata {
  title: string;
  authors: string[];
  /** Report number as printed, e.g. "NASA/TM-20250006213" or "ACR No. L4H11". */
  reportNumber: string;
  /** Normalised report id such as "NASA-TM-20250006213", "NACA-ACR-L4H11". */
  reportId: string;
  /** Publication date, "YYYY-MM" or "YYYY" ("" when none found). */
  date: string;
  /** Date as printed. */
  dateText: string;
  abstract: string;
  figures: ListEntry[];
  tables: ListEntry[];
  /** What was read: source pages and notes about weak fields. */
  notes: string[];
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

function linesOfPage(page: ReportPage): Line[] {
  const cols = splitColumns(page.words, page.width);
  // cover pages are single column in practice; only split dense pages
  if (cols.length < 2) return groupWordsIntoLines(page.words);
  return cols.flatMap(c => groupWordsIntoLines(c.words));
}

function lineHeight(line: Line): number {
  return median(line.words.map(w => w.box.h));
}

function avgConfidence(line: Line): number {
  return line.words.reduce((s, w) => s + w.confidence, 0) / Math.max(1, line.words.length);
}

/** Words that mark a line as boilerplate, not a title. */
const BOILERPLATE = /^(?:national\s+(?:advisory|aeronautics)|nasa\b|technical\s+(?:memorandum|note|paper|publication)|wartime\s+report|originally\s+issued|advance\s+(?:confidential|restricted)|property\s+of|www\.|http|for\s+permission|aiaa|acc\s|paper\s+id|semi-?\s*annual|annual|final\s+report|progress\s+report|washington|langley|california|institute|national\s+center|\d+(?:st|nd|rd|th)\s+|conference|workshop|symposium|american\s+control|prepared\s+for|contractor\s+report|ames\s+research|lewis\s+research|glenn\s+research|principal\s+investigator|project\s+no|technical\s+officer|cooperative\s+agreement|prepared\s+by|submitted\s+to|grant\s+no|contract\s+no)/i;

function isAffiliation(text: string): boolean {
  return /\b(center|centre|university|laboratory|laboratories|institute|department|division|branch|field,|va\.|calif|ohio|moffett|hampton|cleveland|washington|nasa|inc\.|corporation|ncser|school|student|dept\.?|engineer|aerospace engineer)\b/i.test(text);
}

function isDateLine(text: string): boolean {
  return new RegExp(`\\b(${MONTHS.join('|')})\\b[\\s,]*(?:\\d{1,2},?\\s*)?(1[89]\\d\\d|20\\d\\d)\\b`, 'i').test(text);
}

const NAME = /^(?:(?:Dr|Mr|Mrs|Ms|Prof)\.?\s+)?[A-Z][A-Za-z.'’-]+(?:\s+(?:[A-Z]\.?|[A-Z][A-Za-z'’-]+|de|van|von|Jr\.?|Sr\.?|II|III))+,?$/;

function allCapsWord(w: string): boolean {
  return w.length > 3 && w === w.toUpperCase() && /[A-Z]{4}/.test(w);
}

function looksLikeAuthors(text: string): boolean {
  if (text.split(/\s+/).some(allCapsWord)) return false;
  const t = text.replace(/^by\s+/i, '').replace(/\b(and|&)\b/g, ',').replace(/\*+|["“”]|\d+$/g, '');
  const parts = t.split(/\s*,\s*(?![A-Z]\.?\s*$)/).map(s => s.trim()).filter(Boolean);
  if (!parts.length) return false;
  return parts.every(p => NAME.test(p) && p.split(/\s+/).length <= 5);
}

function splitAuthors(text: string): string[] {
  const t = text.replace(/^by\s+/i, '').replace(/[*"“”†‡§]+/g, '').replace(/\s+\d+$/, '');
  return t
    .split(/\s*(?:,\s*(?:and\s+)?|\s+(?:and|end|aud|arid)\s+|\s*&\s*)/)
    .map(s => s.trim())
    .filter(s => s && !/^(jr\.?|sr\.?|ii|iii)$/i.test(s))
    .reduce<string[]>((out, s) => {
      if (/^(jr\.?|sr\.?)$/i.test(s) && out.length) { out[out.length - 1] += ', ' + s; return out; }
      out.push(s);
      return out;
    }, []);
}

function titleCase(text: string): string {
  const small = new Set(['a', 'an', 'and', 'as', 'at', 'but', 'by', 'for', 'in', 'of', 'on', 'or', 'the', 'to', 'with', 'from', 'vs']);
  const letters = text.replace(/[^A-Za-z]/g, '');
  if (!letters || letters !== letters.toUpperCase()) return text;
  return text
    .toLowerCase()
    .split(/(\s+)/)
    .map((w, i, all) => {
      if (/^\s+$/.test(w)) return w;
      const firstWord = all.slice(0, i).every(x => /^\s*$/.test(x));
      if (!firstWord && small.has(w)) return w;
      return w.replace(/(^|[-(/])([a-z])/g, (_m, a: string, b: string) => a + b.toUpperCase());
    })
    .join('');
}

/** Cleans OCR noise from a title: stray bars, doubled spaces, a trailing semicolon from specks. */
function cleanTitle(text: string): string {
  return text.replace(/[|]+/g, ' ').replace(/\s*;\s*(?=[A-Z])/g, ' ').replace(/\s{2,}/g, ' ').replace(/^[^A-Za-z0-9"“(]+|[^A-Za-z0-9"”)?.]+$/g, '').trim();
}

interface TitleGuess { title: string; endY: number; lines: Line[] }

const GLUE = /^(?:for|of|and|the|in|on|to|with|a|an|from|by|at|vs\.?)$/i;

/** The title is the biggest-text block in the top 70% of the first page that is not boilerplate. */
function guessTitle(page: ReportPage): TitleGuess | undefined {
  const all = groupWordsIntoLines(page.words).filter(l => l.box.y < page.height * 0.75);
  const maxHeight = Math.max(...all.filter(l => l.text.trim().length >= 6 && !BOILERPLATE.test(l.text.trim()) && avgConfidence(l) >= 60 && !isAffiliation(l.text)).map(lineHeight), 1);
  const okLine = (l: Line): boolean => {
    const t = l.text.replace(/\s+/g, ' ').trim();
    const isGlue = t.split(' ').every(w => GLUE.test(w));
    if (t.length < 6 && !isGlue) return false;
    if (BOILERPLATE.test(t) || isDateLine(t) || /^by\s/i.test(t) || isAffiliation(t)) return false;
    if (avgConfidence(l) < 45) return false;
    const letters = (t.match(/[A-Za-z]/g) ?? []).length;
    if (letters < t.replace(/\s/g, '').length * 0.6) return false;
    if (/^(?:report|no\.?|vol)/i.test(t) || /^[A-Z]{1,5}[-\s]?\d[\d-]{3,}$/.test(t)) return false;
    // junk lines: mostly very short "words"
    const wordsN = t.split(' ');
    if (wordsN.length >= 3 && wordsN.filter(w => w.replace(/[^A-Za-z]/g, '').length >= 3).length < wordsN.length * 0.34) return false;
    if (/\bby\s+[A-Z][a-z]+\s+[A-Z]/i.test(t)) return false;
    const segs = segmentsOf(l, Math.max(8, lineHeight(l) * 1.2));
    if (segs.length >= 2 && segs.every(sg => looksLikeAuthors(sg))) return false;
    if (segs.length === 1 && looksLikeAuthors(t) && !/\b(of|and|for|the|in|on)\b/.test(t) && lineHeight(l) < maxHeight * 0.92) return false;
    return true;
  };
  const typical = median(all.map(lineHeight));
  // Group consecutive usable lines of similar height into blocks.
  const blocks: Line[][] = [];
  const okAll = all.filter(okLine);
  for (const l of okAll) {
    const last = blocks[blocks.length - 1];
    const prev = last?.[last.length - 1];
    const h = lineHeight(l);
    const near = !!prev;
    const tol = l.words[0]?.source === 'textLayer' ? h * 0.12 : Math.max(2, h * 0.45);
    const sameBlock = prev && near && Math.abs(lineHeight(prev) - h) <= tol && l.box.y - (prev.box.y + prev.box.h) < Math.max(h, lineHeight(prev)) * 2.4;
    if (sameBlock) last.push(l); else blocks.push([l]);
  }
  let best: { block: Line[]; score: number } | undefined;
  for (const b of blocks) {
    const h = median(b.map(lineHeight));
    const chars = b.reduce((s, l) => s + l.text.length, 0);
    if (chars < 12 || chars > 260) continue;
    const words = b.reduce((s, l) => s + l.words.length, 0);
    if (words < 2) continue;
    const score = h * h * h * Math.log(chars + 8) * (1 + Math.min(b.length, 4) * 0.08) * (1 - (b[0].box.y / page.height) * 0.35) * (h >= typical * 0.95 ? 1 : 0.6);
    if (!best || score > best.score) best = { block: b, score };
  }
  if (!best) return undefined;
  // Grow the block over neighbouring acceptable lines of similar size (a subtitle, a wrapped last line).
  let block = best.block;
  const bh = median(block.map(lineHeight));
  // Looser test for growing: same-size lines are part of the title even when they read like names.
  const looseOk = (l: Line): boolean => {
    const t = l.text.replace(/\s+/g, ' ').trim();
    return (t.length >= 6 || t.split(' ').every(w => GLUE.test(w))) && !BOILERPLATE.test(t) && !isDateLine(t) && !/^by\s/i.test(t) && !isAffiliation(t) && !/^[A-Z]{1,5}[-\s]?\d[\d-]{3,}$/.test(t) && avgConfidence(l) >= 45 && !/\bby\s+[A-Z][a-z]+\s+[A-Z]/i.test(t);
  };
  const looseAll = all.filter(looseOk);
  const idxAll = (l: Line) => looseAll.indexOf(l);
  for (let guard = 0; guard < 4; guard++) {
    const first = block[0], last = block[block.length - 1];
    const before = looseAll[idxAll(first) - 1], after = looseAll[idxAll(last) + 1];
    const lo = block[0].words[0]?.source === 'textLayer' ? 0.92 : 0.8, hi = block[0].words[0]?.source === 'textLayer' ? 1.1 : 1.3;
    const fits = (l: Line | undefined, gapTo: number) => !!l && gapTo < bh * 2.4 && lineHeight(l) >= bh * lo && lineHeight(l) <= bh * hi;
    if (before && !block.includes(before) && fits(before, first.box.y - (before.box.y + before.box.h))) { block = [before, ...block]; continue; }
    if (after && !block.includes(after) && fits(after, after.box.y - (last.box.y + last.box.h))) { block = [...block, after]; continue; }
    break;
  }
  const text = cleanTitle(block.map(l => l.text).join(' '));
  const lastLine = block[block.length - 1];
  return { title: titleCase(text), endY: lastLine.box.y + lastLine.box.h * 0.4, lines: block };
}

function guessAuthors(page: ReportPage, titleEndY: number): string[] {
  const lines = groupWordsIntoLines(page.words).filter(l => l.box.y > titleEndY && l.box.y < page.height * 0.85);
  const out: string[] = [];
  let started = false;
  for (const l of lines) {
    const t = l.text.replace(/\s+/g, ' ').trim();
    const by = /\bby\s+([A-Z][^]*)$/i.exec(t);
    if (by && !started) {
      const rest = by[1];
      const cut = rest.split(/\s{2,}/)[0];
      if (/[A-Z][a-z]+/.test(cut)) { out.push(...splitAuthors(cut)); started = true; continue; }
    }
    if (/^(abstract|summary|introduction|key\s*words?)\b/i.test(t)) break;
    if (isAffiliation(t) || isDateLine(t) || BOILERPLATE.test(t)) continue;
    // One line may carry several authors side by side: judge each wide-gap segment on its own.
    const h = lineHeight(l);
    const segs = segmentsOf(l, Math.max(8, h * 1.2));
    const names = segs.filter(sg => looksLikeAuthors(sg));
    if (names.length && names.length === segs.length && avgConfidence(l) >= 50) { for (const n of names) out.push(...splitAuthors(n)); started = true; continue; }
    if (started) break;
  }
  return [...new Set(out)].filter(a => a.length > 3);
}

function segmentsOf(line: Line, minGap: number): string[] {
  const segs: string[][] = [[]];
  line.words.forEach((w, i) => {
    const prev = line.words[i - 1];
    if (prev && w.box.x - (prev.box.x + prev.box.w) >= minGap) segs.push([]);
    segs[segs.length - 1].push(w.text);
  });
  return segs.map(x => x.join(' ')).filter(Boolean);
}

/** Report number candidates, most specific first. */
const NUMBER_PATTERNS: Array<{ re: RegExp; build: (m: RegExpExecArray) => { printed: string; id: string; clean?: boolean } | undefined }> = [
  {
    re: /\bNASA[\s/-]*(TM|TP|CR|SP|TN|TT|CP|RP|TR)[\s—–/-]*(X[-\s]?)?(\d{3,}[A-Za-z]?(?:-\d+)?)/,
    build: m => ({ printed: m[0].trim(), id: `NASA-${m[1]}-${m[2] ? 'X-' : ''}${m[3]}` }),
  },
  {
    re: /\b(ARR|ACR|MR|WR|TN|TR|RM|TM)\s*(?:No[.,]?|Number)?\s*([A-Z1|]{1,2}\s?[0-9ilOS]\s?[A-Z]\s?[0-9ilO]{1,3}[a-z]?)\b/,
    build: m => { const f = fixNaca(m[2]); return f ? { printed: m[0].trim().replace(m[2], f), id: `NACA-${m[1]}-${f}`, clean: !/[ilIOS|]/.test(m[2]) } : undefined; },
  },
  {
    re: /\bAdvance\s+(Restricted|Confidential)\s+Report\s+([A-Z1|]{1,2}[0-9ilOS][A-Z][0-9ilO]{1,3}[a-z]?)\b/,
    build: m => { const f = fixNaca(m[2]); return f ? { printed: m[0].trim().replace(m[2], f), id: `NACA-${/^R/i.test(m[1]) ? 'ARR' : 'ACR'}-${f}`, clean: !/[ilIOS|]/.test(m[2]) } : undefined; },
  },
  { re: /\bPaper\s*ID\s*:?\s*([A-Za-z0-9][A-Za-z0-9-]{3,})/, build: m => ({ printed: m[0].trim(), id: m[1] }) },
  { re: /\b(AIAA)[\s-]*(?:Paper\s*)?(\d{4}[-\s]\d{3,5})\b/, build: m => ({ printed: m[0].trim(), id: `AIAA-${m[2].replace(/\s/g, '-')}` }) },
  { re: /\b([A-Z]{2,4}-\d{2}-\d{3,5}(?:-\d+)?)\b/, build: m => ({ printed: m[1], id: m[1] }) },
];

function fixNaca(raw: string): string | undefined {
  let s = raw.replace(/\s+/g, '');
  if (/^[A-Z]{2}[0-9ilOS][A-Z]/.test(s) && s[0] === s[1]) s = s.slice(1); // "LL4H11": the first letter was read twice
  const m = /^([A-Z1|])([0-9ilOS])([A-Z])([0-9ilO]{1,3})([a-z])?$/.exec(s);
  if (!m) return undefined;
  const dig = (c: string) => c.replace(/[lI]/g, '1').replace(/O/g, '0').replace(/i/g, '1').replace(/S/g, '5');
  const lab = m[1] === '1' || m[1] === '|' || m[1] === 'I' ? 'L' : m[1];
  const out = `${lab}${dig(m[2])}${m[3]}${dig(m[4])}${m[5] ?? ''}`;
  return /^[LAEWS][0-9][A-Z][0-9]{1,2}[a-z]?$/.test(out) ? out : undefined;
}

/** Patterns that name the same kind of number share a priority group (NACA "ARR No." and "Advance Restricted Report"). */
const PATTERN_GROUP = [0, 1, 1, 2, 3, 4];

function findReportNumber(texts: string[]): { printed: string; id: string } | undefined {
  const tally = new Map<string, { printed: string; id: string; n: number; order: number; clean: boolean }>();
  texts.forEach((text, order) => {
    for (const [pIndex, p] of NUMBER_PATTERNS.entries()) {
      const pi = PATTERN_GROUP[pIndex];
      const re = new RegExp(p.re.source, 'g' + (p.re.flags.includes('i') ? 'i' : ''));
      let m: RegExpExecArray | null;
      while ((m = re.exec(text))) {
        const r = p.build(m);
        if (!r) continue;
        const key = `${pi}|${r.id}`;
        const prev = tally.get(key);
        const clean = r.clean ?? !/[ilOS|1]/.test(r.printed.replace(/^.*?(?:No[.,]?|Report)\s*/, '').replace(/[0-9]/g, ''));
        if (prev) prev.n++; else tally.set(key, { ...r, n: 1, order: pi * 1000 + order, clean });
      }
    }
  });
  const ranked = [...tally.values()].sort((a, b) => a.order - b.order || b.n - a.n);
  // Specific patterns win; inside one pattern the most repeated spelling wins (running headers repeat the number).
  if (!ranked.length) return undefined;
  const bestPattern = Math.floor(ranked[0].order / 1000);
  const same = ranked.filter(r => Math.floor(r.order / 1000) === bestPattern).sort((a, b) => b.n - a.n || Number(b.clean) - Number(a.clean) || a.order - b.order);
  return { printed: same[0].printed, id: same[0].id };
}

function findDate(texts: string[]): { printed: string; iso: string } | undefined {
  const re = new RegExp(`\\b(${MONTHS.map(m => m[0].toUpperCase() + m.slice(1)).join('|')}|${MONTHS.map(m => m.toUpperCase()).join('|')})\\.?\\s*(?:(\\d{1,2})\\s*[,-]\\s*(?:\\d{1,2}\\s*[,]?\\s*)?)?(1[89]\\d\\d|20\\d\\d)\\b`);
  for (const t of texts) {
    const m = re.exec(t);
    if (m) {
      const month = MONTHS.indexOf(m[1].toLowerCase()) + 1;
      return { printed: m[0].replace(/\s+/g, ' '), iso: `${m[3]}-${String(month).padStart(2, '0')}` };
    }
  }
  for (const t of texts) {
    const m = /\b(?:©|copyright)?\s*(19[0-9]{2}|20[0-4][0-9])\b/.exec(t);
    if (m) return { printed: m[1], iso: m[1] };
  }
  return undefined;
}

const ABSTRACT_HEAD = /^(?:\d+\.\s*)?(abstract|summary|synopsis)\b[\s:.\-—]*(.*)$/i;
const SECTION_HEAD = /^(?:\d+(?:\.\d+)*\.?\s+)?(?:introduction|nomenclature|symbols?|background|contents|table\s+of\s+contents|list\s+of|key\s*words|keywords|subject\s+terms|17\.|18\.|19\.|20\.|notation|acknowledg|1\.\s*introduction|i\.\s*introduction)\b/i;

function findAbstract(pages: ReportPage[]): string {
  for (const page of pages) {
    const cols = splitColumns(page.words, page.width);
    const regions = cols.length >= 2 ? [...cols.map(c => c.words), page.words] : [page.words];
    for (const words of regions) {
      const lines = groupWordsIntoLines(words);
      for (let i = 0; i < lines.length; i++) {
        const t = lines[i].text.replace(/\s+/g, ' ').trim();
        const m = ABSTRACT_HEAD.exec(t);
        if (!m || t.length > 90 && !m[2]) continue;
        if (/^summary\b/i.test(t) && /summary of/i.test(t) && t.length > 40) continue;
        const parts: string[] = [];
        if (m[2]) parts.push(m[2]);
        let prev = lines[i];
        for (let j = i + 1; j < lines.length; j++) {
          const l = lines[j];
          const lt = l.text.replace(/\s+/g, ' ').trim();
          const gap = l.box.y - (prev.box.y + prev.box.h);
          if (gap > lineHeight(prev) * 2.2 && parts.join(' ').length > 200) break;
          // a first-line indent after a full paragraph starts the next paragraph; the abstract is the first one
          if (l.box.x - prev.box.x > lineHeight(l) * 1.8 && parts.join(' ').split(/\s+/).length >= 25) break;
          if (SECTION_HEAD.test(lt) || /^(?:INTRODUCTION|NOMENCLATURE|KEY WORDS)\b/.test(lt)) break;
          if (/^\s*\d{1,3}\s*$/.test(lt)) { prev = l; continue; }
          if (/^NACA\b.*\bNo\./.test(lt)) { prev = l; continue; }
          parts.push(lt);
          prev = l;
          if (parts.join(' ').length > 3500) break;
        }
        const text = dehyphenate(parts.join(' ')).replace(/\s{2,}/g, ' ').trim();
        if (text.split(/\s+/).length >= 25) return text;
      }
    }
  }
  return '';
}

/**
 * First paragraph of body text after the cover, before any introduction heading. A paragraph ends at a
 * blank-line gap or where the next line starts with a first-line indent. Needs 50+ words, or 25+ when
 * an indent or gap closed it (a short summary paragraph on a scan whose heading was misread).
 */
function inferAbstract(pages: ReportPage[]): string {
  for (const page of pages.slice(0, 2)) {
    const lines = groupWordsIntoLines(page.words);
    const xs = lines.map(l => l.box.x).sort((a, b) => a - b);
    const leftBase = xs.length ? xs[Math.floor(xs.length * 0.15)] : 0;
    let para: Line[] = [];
    const flush = (closed: boolean): string => {
      const text = dehyphenate(para.map(l => l.text.replace(/\s+/g, ' ')).join(' '));
      const letters = text.replace(/[^A-Za-z]/g, '');
      if (closed && letters.replace(/[^A-Z]/g, '').length > letters.length * 0.4) return ''; // title and byline blocks are capitals
      return text.split(/\s+/).length >= (closed ? 25 : 50) ? text : '';
    };
    for (const l of lines) {
      const t = l.text.trim();
      if (SECTION_HEAD.test(t)) { const r = flush(false); if (r) return r; para = []; continue; }
      const prev = para[para.length - 1];
      const gapBreak = prev && l.box.y - (prev.box.y + prev.box.h) > lineHeight(prev) * 1.6;
      const indentBreak = prev && l.box.x - leftBase > lineHeight(l) * 2 && prev.box.x - leftBase <= lineHeight(l) * 2 + 0.01 && para.length >= 2;
      if (gapBreak || indentBreak) { const r = flush(true); if (r) return r; para = []; }
      para.push(l);
    }
    const r = flush(false);
    if (r) return r;
  }
  return '';
}

function dehyphenate(text: string): string {
  return text.replace(/(\w)-\s+([a-z])/g, '$1$2');
}

const LIST_LINE = /^\s*(figure|fig\.|table)\s+([A-Z]?-?\d+[A-Za-z]?(?:\.\d+)?)\s*[.:\-—]?\s*(.*)$/i;

function findLists(pages: ReportPage[]): { figures: ListEntry[]; tables: ListEntry[] } {
  const figures = new Map<string, ListEntry>();
  const tables = new Map<string, ListEntry>();
  const put = (map: Map<string, ListEntry>, e: ListEntry) => {
    const prev = map.get(e.id);
    if (!prev || (e.from === 'list' && prev.from === 'caption')) map.set(e.id, e);
  };
  for (const page of pages) {
    const lines = linesOfPage(page);
    for (let i = 0; i < lines.length; i++) {
      const m = LIST_LINE.exec(lines[i].text.replace(/\s+/g, ' '));
      if (!m) continue;
      const kind = /^t/i.test(m[1]) ? 'table' : 'figure';
      let rest = m[3];
      // wrapped title: take following lines until a leader / page number ends it
      let k = i;
      while (!/(?:\.{3,}|(?:\s\.){3,}|…).*\d+\s*$/.test(rest) && k + 1 < lines.length && k - i < 2 && !LIST_LINE.test(lines[k + 1].text) && rest.length < 160 && lines[k + 1].box.y - (lines[k].box.y + lines[k].box.h) < lineHeight(lines[k]) * 0.9) {
        k++;
        rest += ' ' + lines[k].text.replace(/\s+/g, ' ');
      }
      const lead = /^(.*?)(?:\s*(?:\.\s*){3,}|\s*…+)\s*(\d{1,4}|[ivxl]+)\s*$/.exec(rest);
      const map = kind === 'table' ? tables : figures;
      if (lead) {
        const title = stripLeaders(lead[1]).text.replace(/[.:\s]+$/, '').trim();
        const pageRef = /^\d+$/.test(lead[2]) ? Number(lead[2]) : undefined;
        if (title) put(map, { id: m[2], title, page: pageRef, from: 'list' });
      } else {
        const title = stripLeaders(rest).text.replace(/\s+/g, ' ').trim();
        if (title.length >= 4 && title.length <= 220) put(map, { id: m[2], title, page: page.pageNumber, from: 'caption' });
      }
    }
  }
  const order = (a: ListEntry, b: ListEntry) => a.id.localeCompare(b.id, undefined, { numeric: true });
  return { figures: [...figures.values()].sort(order), tables: [...tables.values()].sort(order) };
}

/** Parses an NTRS-style "Report Documentation Page" (numbered boxes) when one is among the pages. */
function parseDocumentationPage(pages: ReportPage[]): Partial<{ title: string; authors: string[]; reportNumber: string; date: string; abstract: string }> | undefined {
  for (const page of pages) {
    const lines = groupWordsIntoLines(page.words);
    const text = lines.map(l => l.text).join('\n');
    if (!/1\.\s*Report\s+No/i.test(text) || !/Title\s+and\s+Subtitle/i.test(text)) continue;
    const labelOf = (re: RegExp) => lines.find(l => re.test(l.text));
    const out: ReturnType<typeof parseDocumentationPage> = {};
    const left = (l: Line, w: Word) => w.box.x < page.width * 0.5 && l !== undefined;
    const below = (label: Line | undefined, stopRe: RegExp, maxLines = 6) => {
      if (!label) return [] as string[];
      const idx = lines.indexOf(label);
      const res: string[] = [];
      for (let i = idx + 1; i < lines.length && res.length < maxLines; i++) {
        const ws = lines[i].words.filter(w => left(lines[i], w));
        const t = ws.map(w => w.text).join(' ').trim();
        if (stopRe.test(t) || (stopRe.test(lines[i].text) && !t)) break;
        if (t) res.push(t);
      }
      return res;
    };
    const titleLines = below(labelOf(/Title\s+and\s+Subtitle/i), /^\s*(?:7\.|Author|9\.)/i, 4);
    if (titleLines.length) out.title = titleCase(titleLines.join(' ').replace(/\s+/g, ' '));
    const authorLines = below(labelOf(/Author\(?s\)?/i), /Performing|Sponsoring|^\s*\d+\./i, 3);
    if (authorLines.length) out.authors = splitAuthors(authorLines.join(', '));
    const rn = below(labelOf(/1\.\s*Report\s+No/i), /Government|Recipient|^\s*\d+\./i, 2);
    if (rn.length) out.reportNumber = rn[0];
    const absIdx = lines.findIndex(l => /16\.\s*Abstract/i.test(l.text));
    if (absIdx >= 0) {
      const body: string[] = [];
      for (let i = absIdx + 1; i < lines.length; i++) {
        if (/^\s*(17|18|19)\.\s|Key\s+Words|Distribution\s+Statement|Security\s+Classif/i.test(lines[i].text)) break;
        body.push(lines[i].text.replace(/\s+/g, ' '));
      }
      out.abstract = dehyphenate(body.join(' ')).trim();
    }
    return out;
  }
  return undefined;
}

/**
 * Reads the metadata. `pages` should be the first few pages (1-4 is enough
 * for most reports); more pages improve the figure/table lists.
 */
export function extractReportMetadata(pages: ReportPage[]): ReportMetadata {
  const notes: string[] = [];
  const sorted = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  const first = sorted[0];
  if (!first) return { title: '', authors: [], reportNumber: '', reportId: '', date: '', dateText: '', abstract: '', figures: [], tables: [], notes: ['No pages given.'] };
  const texts = sorted.map(p => groupWordsIntoLines(p.words).map(l => l.text).join('\n'));
  // Report numbers in running headers repeat; numbers in body text are references to other reports.
  const headerTexts = sorted.map((p, i) => i === 0 ? texts[i] : groupWordsIntoLines(p.words).filter(l => l.box.y < p.height * 0.12 || l.box.y > p.height * 0.9).map(l => l.text).join('\n'));
  const doc = parseDocumentationPage(sorted);

  const tg = guessTitle(first);
  let title = tg?.title ?? '';
  if (doc?.title && (!title || doc.title.length > title.length * 0.6)) title = doc.title; // the form page is cleaner than a cover scan
  if (!title) notes.push('No title found on the first page.');

  let authors = tg ? guessAuthors(first, tg.endY) : [];
  if (doc?.authors?.length && (authors.length === 0 || /[^A-Za-z .,'’-]/.test(authors.join('')))) authors = doc.authors;
  if (!authors.length && doc?.authors?.length) authors = doc.authors;
  if (!authors.length) notes.push('No author line found.');

  const numTexts = doc?.reportNumber ? [doc.reportNumber, ...headerTexts] : headerTexts;
  const rn = findReportNumber(numTexts);
  const dt = findDate(texts.slice(0, Math.min(texts.length, 2)).concat(texts.slice(2)));
  const abstract = doc?.abstract && doc.abstract.split(/\s+/).length >= 25 ? doc.abstract : findAbstract(sorted);
  let abstractText = abstract;
  if (!abstractText) {
    abstractText = inferAbstract(sorted.slice(1));
    if (abstractText) notes.push('Abstract has no heading; the first long paragraph after the cover was used.');
  }
  if (!abstractText) notes.push('No abstract or summary section found in the pages read.');
  const lists = findLists(sorted);
  if (!rn) notes.push('No report number found.');
  if (!dt) notes.push('No date found.');
  return {
    title,
    authors,
    reportNumber: rn?.printed ?? '',
    reportId: rn?.id ?? '',
    date: dt?.iso ?? '',
    dateText: dt?.printed ?? '',
    abstract: abstractText,
    figures: lists.figures,
    tables: lists.tables,
    notes,
  };
}
