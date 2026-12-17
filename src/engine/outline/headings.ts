/**
 * Heading and chapter detection. A heuristic over text lines (size, weight,
 * capitals, numbering, centring, white space around the line). It sits behind
 * the HeadingSource interface so layout blocks from WP2 can replace it:
 * `blocksHeadingSource` already reads 'headline' blocks when a page has them.
 */
import { capsRatio, buildLines, letters, median, type StructLine } from './lines';
import { detectFurniture, isRoman } from './furniture';
import type { HeadingCandidate, HeadingSource, StructurePage } from './types';

const KEYWORD_NUMBERED = /^(chapter|part|book|section|article|lesson|appendix|volume|title|canto|act|scene|plate|table of)\b\.?\s*([ivxlcdm]+\b|\d+\b|[a-z]\b|[a-z]-\d+\b)?/i;
const KEYWORD_STRUCT = /^(preface|prefatory note|foreword|introduction|contents|table of contents|index|bibliography|glossary|abstract|summary|references|conclusions?|acknowledg(?:e)?ments?|appendix|appendices|epilogue|prologue|errata|dedication|list of (?:figures|tables|illustrations)|notes|nomenclature|symbols|introductory|general (?:principles|provisions|information)|definitions)\b/i;
const ROMAN_HEAD = /^([IVXLC]{1,7})\s*[.)\]]\s*\S/;
const NUM_HEAD = /^(?:(\d{1,3}(?:\.\d{1,3}){1,3})\.?|(\d{1,3})[.)])\s+\p{Lu}/u;
const ALPHA_HEAD = /^([A-Z])[.)]\s+\p{Lu}/u;

export interface HeadingOptions {
  /** Lowest score to accept. Default 3. */
  threshold?: number;
}

interface Scored { line: StructLine; page: number; score: number; signals: string[]; hint: number | undefined; rel: number }

const SMALL = new Set(['of', 'and', 'the', 'in', 'on', 'to', 'for', 'a', 'an', 'or', 'at', 'by', 'with', 'from', 'as', 'its', 'is']);
/** Most significant words start with a capital: "Computer Hardware", "Fluid Flow and Heat". */
export function isTitleCase(text: string): boolean {
  const ws = text.split(/\s+/).filter(w => /\p{L}/u.test(w) && !SMALL.has(w.toLowerCase()));
  if (!ws.length) return false;
  const caps = ws.filter(w => /^[^\p{L}]*\p{Lu}/u.test(w)).length;
  return caps / ws.length >= 0.8 && /^[^\p{L}]*\p{Lu}/u.test(text);
}

function textOf(l: StructLine) { return l.text.replace(/\s+/g, ' ').trim(); }

function levelHint(text: string, partsPresent: boolean): number | undefined {
  const m = KEYWORD_NUMBERED.exec(text);
  if (m) {
    const kw = m[1].toLowerCase();
    if (kw === 'part' || kw === 'book' || kw === 'volume') return 1;
    if (kw === 'chapter') return partsPresent ? 2 : 1;
    if (kw === 'appendix') return 1;
    if (kw === 'section' || kw === 'article' || kw === 'lesson') return partsPresent ? 3 : 2;
    return 1;
  }
  if (KEYWORD_STRUCT.test(text)) return 1;
  const n = NUM_HEAD.exec(text);
  if (n) return Math.min(3, (n[1] ?? n[2]).split('.').length);
  if (ROMAN_HEAD.test(text)) return 1;
  if (ALPHA_HEAD.test(text)) return 2;
  return undefined;
}

/** The built-in heuristic. */
export function heuristicHeadingSource(options: HeadingOptions = {}): HeadingSource {
  const threshold = options.threshold ?? 3;
  return {
    name: 'heuristic',
    detect(pages) {
      const pageLines = pages.map(p => buildLines(p));
      const furniture = detectFurniture(pages, pageLines);
      // A scanned book with a few born-digital pages: those are the scanner's own cover or notice pages, not book content.
      const scanShare = pages.filter(p => p.kind !== 'digital').length / Math.max(1, pages.length);
      const ignoreDigital = pages.length >= 6 && scanShare >= 0.6;
      const tocPages = findTocPages(pages, pageLines, furniture.skip);
      // Body size per page (median height of lines with 5+ words) and for the document.
      const bodyPer = pageLines.map((ls, i) => median(ls.filter(l => l.words.length >= 5 && !furniture.skip[i].has(l)).map(l => l.height)));
      const docBody = median(bodyPer.filter(b => b > 0));
      const scored: Scored[] = [];
      pages.forEach((page, pi) => {
        if (ignoreDigital && page.kind === 'digital') return;
        // Garbage pages (rotated plates, photographs): OCR finds a few noisy words, no real text.
        if (page.kind === 'scan' && ((page.ocrMeanConfidence ?? 100) < 60 || page.words.length < 12)) return;
        const ls = pageLines[pi].filter(l => !furniture.skip[pi].has(l) && !(tocPages.has(pi) && !/^(table of )?contents\b/i.test(l.text.trim())));
        if (!ls.length) return;
        const body = bodyPer[pi] > 0 ? (page.kind === 'digital' ? docBody || bodyPer[pi] : bodyPer[pi]) : docBody || median(ls.map(l => l.height));
        const lefts = ls.filter(l => l.words.length >= 5).map(l => l.box.x);
        const rights = ls.filter(l => l.words.length >= 5).map(l => l.box.x + l.box.w);
        const blockL = lefts.length ? median(lefts) : page.width * 0.12;
        const blockR = rights.length ? median(rights) : page.width * 0.88;
        const blockW = Math.max(1, blockR - blockL);
        ls.forEach((line, i) => {
          const text = textOf(line);
          const lt = letters(text);
          const wordsN = line.words.length;
          if (lt.length < 3 || wordsN > 16) return;
          const signals: string[] = [];
          let score = 0;
          const caps = capsRatio(text);
          const rel = body > 0 ? line.height / body : 1;
          const digits = (text.match(/\d/g) ?? []).length;
          const odd = (text.match(/[^\p{L}\p{N}\s.,;:'"()&\-–—]/gu) ?? []).length;
          if (odd / text.length > 0.2 || digits / text.length > 0.45) return;
          if (line.confidence < 60 && page.kind === 'scan') return;
          const kw = KEYWORD_NUMBERED.exec(text);
          const structKw = KEYWORD_STRUCT.test(text) && wordsN <= 6;
          const hint = levelHint(text, false);
          if (kw && kw[2] && wordsN <= 10) { score += 3; signals.push('keyword+number'); }
          else if (structKw) { score += 2; signals.push('structural-word'); }
          else if ((ROMAN_HEAD.test(text) || NUM_HEAD.test(text) || ALPHA_HEAD.test(text)) && wordsN <= 12) {
            if (ROMAN_HEAD.test(text) && !isRoman(text.split(/[.)\]\s]/)[0].toLowerCase())) { /* not a real numeral */ }
            else { score += 1.5; signals.push('numbered'); }
          }
          const commas = (text.match(/,/g) ?? []).length;
          if (caps >= 0.85 && wordsN <= 10 && (lt.length >= 5 || wordsN > 1 || kw || structKw)) { score += 1.5; signals.push('caps'); }
          if (rel >= 1.35) { score += 2; signals.push('larger'); }
          else if (rel >= 1.15) { score += 1; signals.push('slightly-larger'); }
          if (line.bold >= 0.7 && (body === 0 || rel >= 0.95)) { score += 1; signals.push('bold'); }
          // White space around the line, in line heights.
          const prev = ls.slice(0, i).reverse().find(o => o.box.y + o.box.h <= line.box.y + line.box.h * 0.5 && Math.abs(o.row - line.row) > 0);
          const next = ls.slice(i + 1).find(o => o.box.y >= line.box.y + line.box.h * 0.5 && o.row !== line.row);
          const gapAbove = prev ? (line.box.y - (prev.box.y + prev.box.h)) / Math.max(1, line.height) : 3;
          const gapBelow = next ? (next.box.y - (line.box.y + line.box.h)) / Math.max(1, line.height) : 3;
          if (gapAbove >= 1.0) { score += 1; signals.push('space-above'); }
          if (gapBelow >= 0.8 && gapAbove >= 1.0) { score += 0.5; signals.push('space-below'); }
          const cx = line.box.x + line.box.w / 2;
          if (Math.abs(cx - (blockL + blockW / 2)) < blockW * 0.06 && line.box.w < blockW * 0.8) { score += 0.5; signals.push('centred'); }
          if (wordsN <= 6 && isTitleCase(text) && !/[.,;:!?]$/.test(text) && !/[:\d]/.test(text) && gapAbove >= 1.0 && gapBelow >= 0.35 && next && next.words.length >= 4 && next.box.x <= blockL + blockW * 0.12) { score += 2; signals.push('title-case-isolated'); }
          // Penalties.
          if (commas >= 2 && caps < 0.8) { score -= 2; signals.push('commas'); }
          if (/[,;]$/.test(text) && caps < 0.8) { score -= 2; signals.push('ends-comma'); }
          if (/^\p{Ll}/u.test(text) && !hint) { score -= 1.5; signals.push('lowercase-start'); }
          if (wordsN > 12) { score -= 1.5; signals.push('long'); }
          if (/[.]$/.test(text) && wordsN > 8 && caps < 0.8) { score -= 2; signals.push('sentence'); }
          if (line.confidence < 70 && page.kind === 'scan') { score -= 1; signals.push('low-confidence'); }
          // A heading with no keyword and no numbering must also be read cleanly.
          const plain = !signals.includes('keyword+number') && !signals.includes('numbered') && !signals.includes('structural-word');
          if (plain && page.kind === 'scan' && line.confidence < 78) return;
          if (score >= threshold + (plain ? 0.5 : 0)) scored.push({ line, page: pi, score, signals, hint, rel });
        });
      });
      return finish(pages, scored, pageLines, furniture.skip);
    },
  };
}

/** Pages that are a table of contents: a CONTENTS line near the top, then rows that end in page numbers. */
export function findTocPages(pages: readonly StructurePage[], pageLines: StructLine[][], skip: Set<StructLine>[]): Set<number> {
  const out = new Set<number>();
  pages.forEach((page, pi) => {
    if (out.has(pi)) return;
    const ls = pageLines[pi].filter(l => !skip[pi].has(l));
    const top = ls.slice(0, 5).some(l => /^(table of )?contents\.?$/i.test(l.text.trim().replace(/[^\p{L} ]/gu, '')) );
    if (!top) return;
    out.add(pi);
    for (let k = pi + 1; k < Math.min(pages.length, pi + 4); k++) {
      const rows = pageLines[k].filter(l => !skip[k].has(l));
      const numbered = rows.filter(l => /(\d{1,3}|[ivxl]{1,5})\W*$/i.test(l.text.trim()) && /[._]{2,}|\s\d{1,3}$/.test(l.text)).length;
      if (rows.length && numbered / rows.length >= 0.4) out.add(k); else break;
    }
  });
  return out;
}

/** Joins stacked heading lines, assigns levels, cleans text. */
function finish(pages: readonly StructurePage[], scored: Scored[], pageLines: StructLine[][], skip: Set<StructLine>[]): HeadingCandidate[] {
  // Merge consecutive scored lines on the same page into one heading ("CHAPTER II" + "THE SETTLEMENT").
  const groups: Scored[][] = [];
  for (const s of scored) {
    const g = groups[groups.length - 1];
    const last = g?.[g.length - 1];
    if (last && last.page === s.page && s.line.box.y - (last.line.box.y + last.line.box.h) < last.line.height * 1.3 && s.line.box.y >= last.line.box.y
      && Math.abs(s.line.height - last.line.height) < last.line.height * 0.35 && g.length < 4) g.push(s);
    else groups.push([s]);
  }
  // A lone "CHAPTER IV" (keyword and number only) takes the unscored line(s) right under it as its title.
  for (const g of groups) {
    const first = g[0];
    const only = /^(chapter|part|book|section|article|lesson|appendix)\s+([ivxlcdm]+|\d+|[a-z])\W*$/i.test(textOf(first.line));
    if (only && g.length === 1) {
      const ls = pageLines[first.page].filter(l => !skip[first.page].has(l));
      const idx = ls.indexOf(first.line);
      const next = ls[idx + 1];
      if (next && next.row !== first.line.row && next.box.y - (first.line.box.y + first.line.box.h) < first.line.height * 2.6 && next.words.length <= 10 && letters(next.text).length >= 3 && !/[a-z]{3,}[.,]\s+\p{Ll}/u.test(next.text)) {
        g.push({ line: next, page: first.page, score: 0, signals: ['title-under-keyword'], hint: undefined, rel: 1 });
        for (let i = groups.length - 1; i >= 0; i--) if (groups[i] !== g && groups[i].length === 1 && groups[i][0].line === next) groups.splice(i, 1);
      }
    }
  }
  // A page with five or more candidates is a table, a target card or a list, not a run of headings: keep only the numbered/keyword ones.
  const perPage = new Map<number, number>();
  for (const g of groups) perPage.set(g[0].page, (perPage.get(g[0].page) ?? 0) + 1);
  for (let i = groups.length - 1; i >= 0; i--) {
    const g = groups[i];
    if ((perPage.get(g[0].page) ?? 0) >= 5 && !g.some(s => s.signals.includes('keyword+number') || s.signals.includes('numbered') || s.signals.includes('structural-word'))) groups.splice(i, 1);
  }
  const raw = groups.map(g => {
    const text = clean(g.map(s => textOf(s.line)).join(' '));
    const box = {
      x: Math.min(...g.map(s => s.line.box.x)), y: Math.min(...g.map(s => s.line.box.y)),
      w: Math.max(...g.map(s => s.line.box.x + s.line.box.w)) - Math.min(...g.map(s => s.line.box.x)),
      h: Math.max(...g.map(s => s.line.box.y + s.line.box.h)) - Math.min(...g.map(s => s.line.box.y)),
    };
    const first = g[0];
    return { text, box, page: first.page, score: Math.max(...g.map(s => s.score)), hint: first.hint, rel: first.rel, signals: [...new Set(g.flatMap(s => s.signals))] };
  }).filter(h => letters(h.text).length >= 3);
  const parts = raw.some(h => /^(part|book|volume)\b/i.test(h.text));
  const hinted = raw.some(h => (parts ? levelHint(h.text, true) : h.hint) === 1);
  // Style classes among headings with no level hint: bigger and capitalised ranks higher.
  const styleKey = (h: (typeof raw)[number]) => (h.rel >= 1.35 ? 2 : h.rel >= 1.15 ? 1 : 0) * 10 + (h.signals.includes('caps') ? 4 : 0) + (h.signals.includes('bold') ? 2 : 0);
  const classes = [...new Set(raw.filter(h => (parts ? levelHint(h.text, true) : h.hint) === undefined).map(styleKey))].sort((a, b) => b - a);
  const out: HeadingCandidate[] = raw.map(h => {
    let level = parts ? levelHint(h.text, true) : h.hint;
    if (level === undefined) level = Math.min(3, classes.indexOf(styleKey(h)) + (hinted ? 2 : 1));
    return {
      page: pages[h.page].pageNumber, text: h.text, level, box: h.box,
      confidence: Math.min(1, Math.round((h.score / 7) * 100) / 100), signals: h.signals,
    };
  });
  return out;
}

/** Tidies a heading: single spaces, no trailing leader dots, no trailing page number. */
export function clean(text: string): string {
  return text
    .replace(/[_·•]{2,}/g, ' ')
    .replace(/\.{2,}.*$/, '')
    .replace(/\s+/g, ' ')
    .replace(/\s+\d{1,4}$/, m => (/^\s+\d{1,4}$/.test(m) && /\p{L}/u.test(text) && text.length > 12 ? '' : m))
    .replace(/^[\s|\\/'"‘’“”`~*•\-—–_]+/, '')
    .replace(/[\s|\\/_]+$/, '')
    .trim();
}

/** Headings from WP2 layout blocks of type 'headline' (used when a page has blocks). */
export function blocksHeadingSource(fallback: HeadingSource = heuristicHeadingSource()): HeadingSource {
  return {
    name: 'blocks+heuristic',
    detect(pages) {
      if (!pages.some(p => p.blocks.some(b => b.type === 'headline'))) return fallback.detect(pages);
      const out: HeadingCandidate[] = [];
      for (const p of pages) {
        for (const b of p.blocks) {
          if (b.type !== 'headline') continue;
          const text = clean(b.lines.map(l => l.text).join(' '));
          if (letters(text).length < 3) continue;
          out.push({ page: p.pageNumber, text, level: levelHint(text, false) ?? 1, box: b.box, confidence: 0.8, signals: ['layout-block'] });
        }
      }
      return out;
    },
  };
}

export function detectHeadings(pages: readonly StructurePage[], source: HeadingSource = blocksHeadingSource()): HeadingCandidate[] {
  return source.detect(pages).sort((a, b) => a.page - b.page || a.box.y - b.box.y);
}
