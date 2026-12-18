/**
 * Heading and chapter detection. A heuristic over text lines (size, weight,
 * capitals, numbering, centring, white space around the line). It sits behind
 * the HeadingSource interface so layout blocks from WP2 can replace it:
 * `blocksHeadingSource` already reads 'headline' blocks when a page has them.
 */
import { capsRatio, buildLines, findGutter, letters, median, normKey, type StructLine } from './lines';
import { unionBox } from '../doc/model';
import { detectFurniture, isRoman } from './furniture';
import { isKnownWord } from '../textclean/lexicon';
import { isBoilerplate } from './boilerplate';
import { bodyReason } from './body';
import type { HeadingCandidate, HeadingSource, StructurePage } from './types';

const KEYWORD_NUMBERED = /^(chapter|part|book|section|article|lesson|appendix|volume|title|canto|act|scene|plate|table of)\b\.?\s*([ivxlcdm]+\b|\d+\b|[a-z]\b|[a-z]-\d+\b)?/i;
const KEYWORD_STRUCT = /^(preface|prefatory note|foreword|introduction|contents|table of contents|index|bibliography|glossary|abstract|summary|references|conclusions?|acknowledg(?:e)?ments?|appendix|appendices|epilogue|prologue|errata|dedication|list of (?:figures|tables|illustrations)|notes|nomenclature|symbols|introductory|general (?:principles|provisions|information)|definitions)\b/i;
const ROMAN_HEAD = /^([IVXLC]{1,7})\s*[.)\]]\s*(?!\p{Lu}\.\s)\S/u;
const NUM_HEAD = /^(?:(\d{1,3}(?:\.\d{1,3}){1,3})\.?|(\d{1,3})[.)])\s+\p{Lu}/u;
const ALPHA_HEAD = /^([A-Z])[.)]\s+(?!\p{Lu}\.)\p{Lu}/u;

/** A numbered side heading run into its paragraph: "5. The operations section.—This branch of ..." (manuals, regulations). */
const RUN_IN = /^(\d{1,3})\.\s+(\p{Lu}[\p{L}'’ ,\-]{2,58}?)\.\s?[—–]\s?\p{L}/u;

/** The words of a run-in heading and its text, when the line opens with one. */
export function runInHeading(line: StructLine): { words: StructLine['words']; text: string } | undefined {
  const m = RUN_IN.exec(line.text.replace(/\s+/g, ' ').trim());
  if (!m || m[2].split(/\s+/).length > 8) return undefined;
  const title = m[2].trim();
  const upTo = m[0].length - 1; // the dash ends the heading, the first letter after it is the body
  let pos = 0;
  const words: StructLine['words'] = [];
  for (const w of line.words) {
    if (pos >= upTo - 1) break;
    words.push(w);
    pos += w.text.length + 1;
  }
  if (!words.length) return undefined;
  return { words, text: `${m[1]}. ${title}.` };
}

export interface HeadingOptions {
  /** Lowest score to accept. Default 3. */
  threshold?: number;
  /**
   * Cover-title stacking across junk lines (a title set over several lines with specks between them). Off by default: on 19 held-out
   * files it fired 4 times and was wrong 4 times. When on, junk is skipped only on sparse cover pages and only capital or title-case
   * lines that do not end in a hyphen or start in lower case are stacked.
   */
  stackAcrossJunk?: boolean;
  /**
   * Repeated-display reconciliation (a badly read display line takes the text of a well-read twin). Off by default: wrong on 1 of 3 held-out
   * events. When on, only display-size lines whose own text holds no dictionary word are changed.
   */
  reconcileRepeated?: boolean;
  /**
   * Body-versus-heading decision from structure (row sharing, paragraph continuation, full-width lines, contents lists, running-head
   * echoes; see body.ts). Default: off (the engine never reads the environment; the command line passes the switch).
   */
  bodyModel?: boolean;
  /** Ablation: body-model rules to turn off by name (see body.ts). Passed by the command line from its environment; the app passes nothing. */
  bodySkip?: readonly string[];
  /** Print every body-model veto with its reason to the console. */
  bodyDebug?: boolean;
}


/** Lines that are never headings: imprints, publisher and printer lines, library and scanner notices, archive stamps. */
/** A caption lead-in: a short line that stops on a dash and has no sentence in it ("Posture of rest\u2014" over an italic caption text). */
const CAPTION_LEAD_IN = /^[^.]{3,50}[\u2013\u2014]\s*$/;

interface Scored { line: StructLine; page: number; score: number; signals: string[]; hint: number | undefined; rel: number; body?: string }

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


/** Weak, short words at the ends of a scanned line are ornament and edge noise ("Cl LIST OF GRADUATES. OY,"): drop them. */
export function trimNoise(line: StructLine): StructLine {
  const ws = [...line.words];
  const weak = (w: StructLine['words'][number]) => w.confidence < 65 && (w.text.length <= 3 || !/^\p{L}{3,}[.,;:]?$/u.test(w.text));
  let changed = false;
  while (ws.length > 1 && weak(ws[ws.length - 1])) { ws.pop(); changed = true; }
  while (ws.length > 1 && weak(ws[0])) { ws.shift(); changed = true; }
  if (!changed) return line;
  return {
    ...line, words: ws, text: ws.map(w => w.text).join(' '), box: unionBox(ws.map(w => w.box)),
    ...(line.bold === 0 && line.italic === 0 ? { size: median(ws.map(w => w.box.h)), height: Math.max(...ws.map(w => w.box.h)) } : {}),
    confidence: ws.reduce((a, w) => a + w.confidence, 0) / ws.length,
  };
}

/** Lines that stack into one heading (a title over several lines, a heading that wraps). Same column, tight, alike. */
export function stackHeadingLines(ls: StructLine[], colOf: (l: StructLine) => number, blockW: (c: number) => number, sparse: boolean, across = false): StructLine[] {
  // Specks and ornament read as junk ("Fue", "oR") sit between the real lines of a stacked title; they neither join nor break it.
  const junk = (l: StructLine) => across && sparse && l.confidence < 60 && l.words.length <= 3;
  const noise = ls.filter(junk);
  ls = ls.filter(l => !junk(l));
  const order = [...ls].sort((a, b) => colOf(a) - colOf(b) || a.box.y - b.box.y || a.box.x - b.box.x);
  const out: StructLine[] = [];
  let group: StructLine[] = [];
  const smallOnly = (l: StructLine) => l.words.length <= 2 && l.words.every(w => SMALL.has(w.text.toLowerCase().replace(/[^\p{L}]/gu, '')));
  const flush = () => {
    // A "By" or "and" line closing the stack belongs to what follows (the byline), not to the title.
    const tail: StructLine[] = [];
    while (group.length > 1 && smallOnly(group[group.length - 1])) tail.unshift(group.pop()!);
    if (group.length > 1) {
      const ws = group.flatMap(l => l.words);
      out.push({
        ...group[0], words: ws, text: group.map(l => l.text).join(' '), box: unionBox(group.map(l => l.box)),
        height: median(group.map(l => l.height)), size: median(group.map(l => l.size)), confidence: group.reduce((a, l) => a + l.confidence, 0) / group.length,
        bold: group.reduce((a, l) => a + l.bold, 0) / group.length, italic: 0,
      });
    } else if (group.length === 1) out.push(group[0]);
    out.push(...tail);
    group = [];
  };
  const centre = (l: StructLine) => l.box.x + l.box.w / 2;
  const sentence = (l: StructLine) => /[.!?]$/.test(l.text.trim()) && l.words.length > 6;
  for (const l of order) {
    const a = group[group.length - 1];
    if (a) {
      const c = colOf(l);
      const gap = l.box.y - (a.box.y + a.box.h);
      const sameH = Math.abs(l.height - a.height) <= Math.max(a.height, l.height) * 0.35 || Math.abs(l.size - a.size) <= Math.max(a.size, l.size) * 0.25;
      const short = a.words.length <= 9 && l.words.length <= 9 && group.length < 4;
      const capsBoth = capsRatio(a.text) >= 0.85 && capsRatio(l.text) >= 0.85;
      // across junk only capital or title-case lines stack, never a hyphen-ended or lower-case fragment
      const lineOk = (x: StructLine) => !/-$/.test(x.text.trim()) && !/^\p{Ll}/u.test(x.text.trim()) && (capsRatio(x.text) >= 0.85 || isTitleCase(x.text));
      const gate = !across || (lineOk(a) && lineOk(l));
      const wrap = /-$/.test(a.text.trim()) && l.words.length <= 3 && /^\p{Ll}/u.test(l.text.trim());
      const centred = Math.abs(centre(l) - centre(a)) < blockW(c) * 0.06 && (isTitleCase(a.text) || smallOnly(a)) && (isTitleCase(l.text) || smallOnly(l)) && !sentence(a) && !sentence(l);
      if (colOf(a) === c && a.row !== l.row && gap < Math.max(a.height, l.height) * 1.0 && gap > -a.height * 0.5 && sameH && short && gate && (capsBoth || wrap || centred)) { group.push(l); continue; }
      // A cover or title page: few lines, centred capitals set well apart still read as one title.
      const spread = sparse && capsBoth && short && a.confidence >= 70 && l.confidence >= 70 && gap < Math.max(a.height, l.height) * 6 && Math.abs(centre(l) - centre(a)) < blockW(c) * 0.12;
      if (colOf(a) === c && a.row !== l.row && spread && gate) { group.push(l); continue; }
    }
    flush();
    group = [l];
  }
  flush();
  out.push(...noise);
  return out.sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
}

/**
 * Lowest letter similarity (1 - edit distance / longer length) at which a badly read display line may take the text of a well-read
 * one. 0.7 means at most 30 % of the letters differ. Chosen from the one case this was built on (an ornate letter read as three,
 * similarity 0.70) and kept as high as that case allows; to be checked on held-out books before it is lowered.
 */
export const REPEATED_DISPLAY_MIN_SIMILARITY = 0.7;

function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

/** A digit or roman-numeral token: part of a numbered series ("CHAPTER VII"), never to be "corrected" toward a neighbour. */
function hasNumeral(text: string): boolean {
  return text.split(/\s+/).some(t => { const w = t.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''); return /\d/.test(w) || (w.length > 0 && isRoman(w.toLowerCase()) && /^[IVXLCDM]+$/.test(w)); });
}

/**
 * A heading set in the same display type on several pages is one text. When OCR read one copy badly (ornate letters) and another
 * copy well, the badly read line takes the well-read text. Needs a close match in letters, the same size and capitals. Never
 * applied when either text holds a digit or a roman numeral: "CHAPTER VII" and "CHAPTER VIII" are different headings.
 * Applied after furniture detection (identical lines on several pages would otherwise be treated as a running head).
 */
export function reconcileRepeatedDisplay(pages: readonly StructurePage[], pageLines: StructLine[][]): Map<StructLine, StructLine> {
  const swaps = new Map<StructLine, StructLine>();
  type Ref = { line: StructLine; key: string };
  const refs: Ref[] = [];
  const bodyOf = pageLines.map(ls => median(ls.filter(l => l.words.length >= 5).map(l => l.size)));
  const isDisplay = (l: StructLine, i: number) => bodyOf[i] > 0 && l.size >= bodyOf[i] * 1.3;
  const hasDictionaryWord = (text: string) => text.split(/\s+/).some(t => { const w = t.replace(/[^\p{L}]/gu, ''); return w.length >= 3 && isKnownWord(w); });
  pages.forEach((p, i) => {
    if (p.kind !== 'scan') return;
    for (const raw of pageLines[i]) {
      const l = trimNoise(raw);
      if (l.confidence >= 88 && l.words.length <= 6 && capsRatio(l.text) >= 0.85 && letters(l.text).length >= 6 && !hasNumeral(l.text) && isDisplay(l, i)) refs.push({ line: l, key: normKey(l.text) });
    }
  });
  if (!refs.length) return swaps;
  pageLines.forEach((ls, i) => { if (pages[i].kind === 'scan') for (const raw of ls) {
    const l = trimNoise(raw);
    if (l.confidence >= 70 || l.words.length > 6 || capsRatio(l.text) < 0.85 || letters(l.text).length < 6 || hasNumeral(l.text) || !isDisplay(l, i) || hasDictionaryWord(l.text)) continue;
    const key = normKey(l.text);
    let best: Ref | undefined;
    let bestSim = 0;
    for (const r of refs) {
      if (r.key === key || Math.abs(r.line.size - l.size) > Math.max(r.line.size, l.size) * 0.5) continue;
      const sim = 1 - editDistance(r.key, key) / Math.max(r.key.length, key.length);
      if (sim > bestSim) { bestSim = sim; best = r; }
    }
    if (!best || bestSim < REPEATED_DISPLAY_MIN_SIMILARITY) continue;
    swaps.set(raw, { ...l, words: best.line.words, text: best.line.text, confidence: Math.min(best.line.confidence, 85) });
  } });
  return swaps;
}

/** A scan page that OCR could not read (rotated plate, photograph): little confident text. A noisy cover with a clear title is not garbage. */
export function isGarbagePage(page: StructurePage): boolean {
  const sure = page.words.filter(w => w.confidence >= 85 && /\p{L}{2,}/u.test(w.text)).length;
  if (sure >= 6) return false;
  return (page.ocrMeanConfidence ?? 100) < 60 || page.words.length < 12;
}

/** The built-in heuristic. */
export function heuristicHeadingSource(options: HeadingOptions = {}): HeadingSource {
  const threshold = options.threshold ?? 3;
  return {
    name: 'heuristic',
    detect(pages) {
      const pageLines = pages.map(p => buildLines(p));
      const swaps = options.reconcileRepeated === true ? reconcileRepeatedDisplay(pages, pageLines) : new Map<StructLine, StructLine>();
      const furniture = detectFurniture(pages, pageLines);
      // A scanned book with a few born-digital pages: those are the scanner's own cover or notice pages, not book content.
      const scanShare = pages.filter(p => p.kind !== 'digital').length / Math.max(1, pages.length);
      const ignoreDigital = pages.length >= 6 && scanShare >= 0.6;
      const tocPages = findTocPages(pages, pageLines, furniture.skip);
      // Body size per page (median height of lines with 5+ words) and for the document.
      const bodyPer = pageLines.map((ls, i) => median(ls.filter(l => l.words.length >= 5 && !furniture.skip[i].has(l)).map(l => l.size)));
      const docBody = median(bodyPer.filter(b => b > 0));
      const scored: Scored[] = [];
      const rejected: number[] = [];
      pages.forEach((page, pi) => {
        if (ignoreDigital && page.kind === 'digital') return;
        // Garbage pages (rotated plates, photographs): OCR finds a few noisy words, no real text.
        if (page.kind === 'scan' && isGarbagePage(page)) return;
        const kept = pageLines[pi].filter(l => !furniture.skip[pi].has(l) && !(tocPages.has(pi) && !/^(table of )?contents\b/i.test(l.text.trim())));
        const trimmed = page.kind === 'scan' ? kept.map(l => trimNoise(swaps.get(l) ?? l)) : kept;
        if (!trimmed.length) return;
        // Two text columns (or a two-page spread): neighbours, margins and centring are measured inside the line's own column.
        const gx = findGutter(trimmed, page);
        const colOf = (l: StructLine): number => (gx === undefined ? 0 : l.box.x < gx - 4 && l.box.x + l.box.w > gx + 4 ? 0 : l.box.x + l.box.w / 2 < gx ? 1 : 2);
        const body = bodyPer[pi] > 0 ? (page.kind === 'digital' ? docBody || bodyPer[pi] : bodyPer[pi]) : docBody || median(trimmed.map(l => l.size));
        const extents = new Map<number, { l: number; w: number }>();
        for (const c of [0, 1, 2]) {
          const long = trimmed.filter(l => l.words.length >= 5 && (c === 0 || colOf(l) === c));
          const lefts = long.map(l => l.box.x), rights = long.map(l => l.box.x + l.box.w);
          const l0 = lefts.length >= 3 ? median(lefts) : median(trimmed.filter(l => l.words.length >= 5).map(l => l.box.x)) || page.width * 0.12;
          const r0 = rights.length >= 3 ? median(rights) : median(trimmed.filter(l => l.words.length >= 5).map(l => l.box.x + l.box.w)) || page.width * 0.88;
          extents.set(c, { l: l0, w: Math.max(1, r0 - l0) });
        }
        const pitches = new Map<number, number>();
        for (const c of [0, 1, 2]) {
          const col = trimmed.filter(l => colOf(l) === c && l.words.length >= 4).sort((a, b) => a.box.y - b.box.y);
          const d: number[] = [];
          for (let k = 1; k < col.length; k++) { const dy = col[k].box.y - col[k - 1].box.y; if (dy > 0 && dy < Math.max(col[k].height, col[k - 1].height) * 2.2) d.push(dy); }
          pitches.set(c, d.length >= 5 ? median(d) : 0);
        }
        const pitchOf = (c: number) => pitches.get(c) ?? 0;
        const sparse = trimmed.filter(l => l.confidence >= 70).length <= 12;
        const contentsRows = new Set<number>(pageLines[pi].filter(o => /^\W*\d{1,3}\W*$/.test(o.text) && pageLines[pi].some(t => t !== o && t.row === o.row && t.box.x < o.box.x && t.words.length >= 2)).map(o => o.row));
        if (contentsRows.size < 3) contentsRows.clear();
        const ls = stackHeadingLines(trimmed, colOf, c => extents.get(c)!.w, sparse, options.stackAcrossJunk === true);
        if (!ls.length) return;
        const stacked = new Set(ls.filter(l => l.words.length > 0 && trimmed.every(t => t !== l)));
        ls.forEach((line, i) => {
          const runIn = runInHeading(line);
          if (runIn && (page.kind === 'digital' || line.confidence >= 75)) {
            const hd = runIn;
            const lineHead: StructLine = { ...line, words: hd.words, text: hd.text, box: unionBox(hd.words.map(w => w.box)) };
            scored.push({ line: lineHead, page: pi, score: 4, signals: ['numbered', 'run-in'], hint: 2, rel: 1 });
            return;
          }
          const col = colOf(line);
          const { l: blockL, w: blockW } = extents.get(col)!;
          const sameCol = (o: StructLine) => col === 0 || colOf(o) === 0 || colOf(o) === col;
          const text = textOf(line);
          const lt = letters(text);
          const wordsN = line.words.length;
          const isStack = stacked.has(line);
          if (lt.length < 3 || wordsN > 16) return;
          const signals: string[] = [];
          let score = 0;
          const caps = capsRatio(text);
          const rel = body > 0 ? line.size / body : 1;
          const digits = (text.match(/\d/g) ?? []).length;
          const odd = (text.match(/[^\p{L}\p{N}\s.,;:'"()&\-–—]/gu) ?? []).length;
          if (odd / text.length > 0.2 || digits / text.length > 0.45) return;
          if (line.confidence < 60 && page.kind === 'scan') return;
          const kw = KEYWORD_NUMBERED.exec(text);
          const numbered0 = !!kw?.[2] || ROMAN_HEAD.test(text) || NUM_HEAD.test(text) || ALPHA_HEAD.test(text) || KEYWORD_STRUCT.test(text);
          // not headings: imprints and notices, captions, contents entries, one- and two-letter fragments, running heads with their page number
          if (isBoilerplate(text) || CAPTION_LEAD_IN.test(text)) { rejected.push(pi); return; }
          if (!numbered0 && wordsN <= 2 && line.words.every(w => letters(w.text).length <= 3)) return;
          // a number on the same row: beside a line at the top edge it is a running head with its page number; on a page where several rows end in a
          // number (a contents page) it is a contents entry
          const numberBeside = pageLines[pi].some(o => o !== line && o.row === line.row && /^\W*\d{1,3}\W*$/.test(o.text));
          if (numberBeside && (line.box.y + line.box.h / 2 < page.height * 0.12 || contentsRows.has(line.row))) return;
          const structKw = KEYWORD_STRUCT.test(text) && wordsN <= 6;
          const useBody = options.bodyModel === true;
          const hint = levelHint(text, false);
          if (kw && kw[2] && wordsN <= 10) { score += 3; signals.push('keyword+number'); }
          else if (structKw) { score += 2; signals.push('structural-word'); }
          else if ((ROMAN_HEAD.test(text) || NUM_HEAD.test(text) || ALPHA_HEAD.test(text)) && wordsN <= 12) {
            if (ROMAN_HEAD.test(text) && !isRoman(text.split(/[.)\]\s]/)[0].toLowerCase())) { /* not a real numeral */ }
            else { score += 1.5; signals.push('numbered'); }
          }
          const commas = (text.match(/,/g) ?? []).length;
          if (caps >= 0.85 && wordsN <= (isStack ? 14 : 10) && (lt.length >= 5 || wordsN > 1 || kw || structKw)) { score += 1.5; signals.push('caps'); }
          if (isStack && caps >= 0.85) { score += 1; signals.push('stacked-caps'); }
          if (rel >= 1.35) { score += 2; signals.push('larger'); }
          else if (rel >= 1.15) { score += 1; signals.push('slightly-larger'); }
          if (line.bold >= 0.7 && (body === 0 || rel >= 0.95)) { score += 1; signals.push('bold'); }
          // White space around the line, in line heights.
          const prev = ls.filter(o => sameCol(o) && o !== line && o.box.y + o.box.h <= line.box.y + line.box.h * 0.5 && o.row !== line.row).sort((a, b) => b.box.y - a.box.y)[0];
          const next = ls.filter(o => sameCol(o) && o !== line && o.box.y >= line.box.y + line.box.h * 0.5 && o.row !== line.row).sort((a, b) => a.box.y - b.box.y)[0];
          let gapAbove = prev ? (line.box.y - (prev.box.y + prev.box.h)) / Math.max(1, line.height) : 3;
          let gapBelow = next ? (next.box.y - (line.box.y + line.box.h)) / Math.max(1, line.height) : 3;
          // Small type with tight leading: a gap that is much wider than the column's own line pitch counts as white space.
          const pitch = pitchOf(col);
          if (pitch > 0) {
            if (prev && line.box.y - prev.box.y >= pitch * 1.5) gapAbove = Math.max(gapAbove, 1.0);
            if (next && next.box.y - line.box.y >= pitch * 1.45) gapBelow = Math.max(gapBelow, 0.8);
          }
          if (gapAbove >= 1.0) { score += 1; signals.push('space-above'); }
          if (gapBelow >= 0.8 && gapAbove >= 1.0) { score += 0.5; signals.push('space-below'); }
          // A short centred capital line alone on its row between left-aligned paragraph lines, though the paragraph above ends just before it (small type, tight leading).
          if (useBody && caps >= 0.85 && wordsN >= 2 && wordsN <= 8 && line.confidence >= 85 && line.box.w < blockW * 0.55 && !isStack && gapAbove < 1.0
            && Math.abs(line.box.x + line.box.w / 2 - (blockL + blockW / 2)) < blockW * 0.06 && ls.every(o => o === line || o.row !== line.row)
            && prev && prev.box.w < blockW * 0.8 && next && ls.filter(o => o.row === next.row).reduce((a, o) => a + o.words.length, 0) >= 4 && gapBelow >= 0.5) { score += 1.5; signals.push('centred-caps-alone'); }
          const cx = line.box.x + line.box.w / 2;
          if (Math.abs(cx - (blockL + blockW / 2)) < blockW * 0.06 && line.box.w < blockW * 0.8) { score += 0.5; signals.push('centred'); }
          if (wordsN <= (isStack ? 10 : 7) && isTitleCase(text) && !/[.,;:!?]$/.test(text) && !/[:\d]/.test(text) && gapAbove >= 1.0 && gapBelow >= 0.35 && next && next.words.length >= 4 && next.box.x <= blockL + blockW * 0.12) { score += 2; signals.push('title-case-isolated'); }
          // Penalties.
          if (rel < 0.85 && body > 0 && caps < 0.85) { score -= 1.5; signals.push('smaller'); }
          if (prev && /^by\b/i.test(textOf(prev)) && prev.words.length <= 3) { score -= 3; signals.push('byline'); }
          if (commas >= 2 && caps < 0.8) { score -= 2; signals.push('commas'); }
          if (/[,;]$/.test(text) && caps < 0.8) { score -= 2; signals.push('ends-comma'); }
          if (/^\p{Ll}/u.test(text) && !hint) { score -= 1.5; signals.push('lowercase-start'); }
          if (wordsN > 12) { score -= 1.5; signals.push('long'); }
          if (/[.]$/.test(text) && wordsN > 8 && caps < 0.8) { score -= 2; signals.push('sentence'); }
          if (line.confidence < 70 && page.kind === 'scan') { score -= 1; signals.push('low-confidence'); }
          // A heading with no keyword and no numbering must also be read cleanly.
          const plain = !signals.includes('keyword+number') && !signals.includes('numbered') && !signals.includes('structural-word');
          if (plain && page.kind === 'scan' && line.confidence < 78) return;
          if (useBody && score >= threshold + (plain ? 0.5 : 0)) {
            const reason = bodyReason(line, { ls, anchored: !plain, col, sameCol, blockW, gapAbove, gapBelow, prev, next, all: trimmed, stacked: isStack, signals }, options.bodySkip);
            if (reason) { if (options.bodyDebug) console.error(`body-veto p${page.pageNumber} ${reason} | ${text}`); scored.push({ line, page: pi, score, signals, hint, rel, body: reason }); return; }
          }
          if (score >= threshold + (plain ? 0.5 : 0)) scored.push({ line, page: pi, score, signals, hint, rel });
        });
      });
      return finish(pages, scored, pageLines, furniture.skip, rejected);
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
function finish(pages: readonly StructurePage[], scored: Scored[], pageLines: StructLine[][], skip: Set<StructLine>[], rejected: readonly number[] = []): HeadingCandidate[] {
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
  // A heading whose line above is a centred display line ending in a comma continues it ("United States Department of Agriculture," over
  // "BUREAU OF ENTOMOLOGY."): the comma says the sentence is not finished, the shared axis and tight spacing say it is one block.
  for (const g of groups) {
    const first = g[0];
    const ls = pageLines[first.page].filter(l => !skip[first.page].has(l));
    const prev = ls[ls.indexOf(first.line) - 1];
    if (!prev || prev.row === first.line.row || scored.some(s => s.line === prev)) continue;
    const pageW = pages[first.page].width;
    const centred = Math.abs((prev.box.x + prev.box.w / 2) - (first.line.box.x + first.line.box.w / 2)) < pageW * 0.05;
    const tight = first.line.box.y - (prev.box.y + prev.box.h) < Math.max(prev.height, first.line.height) * 1.2;
    if (centred && tight && /,$/.test(prev.text.trim()) && prev.confidence >= 85 && prev.words.length >= 2 && prev.words.length <= 8 && prev.size >= first.line.size * 1.2 && first.line.box.y > prev.box.y) {
      g.unshift({ line: prev, page: first.page, score: 0, signals: ['continues-above'], hint: undefined, rel: first.rel });
    }
  }
  // A page with five or more candidates is a table, a target card or a list, not a run of headings: keep only the numbered/keyword ones.
  const perPage = new Map<number, number>();
  for (const g of groups) perPage.set(g[0].page, (perPage.get(g[0].page) ?? 0) + 1);
  // Imprint and notice lines the filters threw out were still candidates: a page full of them is a title page or a target card.
  for (const pg of rejected) perPage.set(pg, (perPage.get(pg) ?? 0) + 1);
  for (let i = groups.length - 1; i >= 0; i--) {
    const g = groups[i];
    if ((perPage.get(g[0].page) ?? 0) >= 5 && !g.some(s => s.signals.includes('keyword+number') || s.signals.includes('numbered') || s.signals.includes('structural-word'))) groups.splice(i, 1);
  }
  // Lines the body model rejected counted for the five-per-page rule above; now they go.
  for (let i = groups.length - 1; i >= 0; i--) {
    groups[i] = groups[i].filter(s => !s.body);
    if (!groups[i].length) groups.splice(i, 1);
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
  // A word like "Introduction" is a hint, not proof: in a book of ordinary sub-headings it is one of them. It only counts as a
  // level-1 hint when it is not in the style most headings share.
  const SOFT = /^(introduction|introductory|summary|conclusions?|notes|definitions|general\b|nomenclature|symbols|abstract|references)\b/i;
  const numbered = (h: (typeof raw)[number]) => h.signals.includes('keyword+number') || h.signals.includes('numbered');
  const unhinted = (h: (typeof raw)[number]) => (parts ? levelHint(h.text, true) : h.hint) === undefined;
  const isSoft = (h: (typeof raw)[number]) => !numbered(h) && SOFT.test(h.text);
  const plainCount = raw.filter(h => unhinted(h) || isSoft(h)).length;
  const useStyle = (h: (typeof raw)[number]) => unhinted(h) || (isSoft(h) && plainCount >= 3);
  const hinted = raw.some(h => !useStyle(h) && (parts ? levelHint(h.text, true) : h.hint) === 1);
  // Size classes: sizes within about 20% of each other are one class (OCR heights jitter), bigger classes rank higher.
  const rels = raw.filter(useStyle).map(h => h.rel).sort((a, b) => b - a);
  const centres: number[] = [];
  for (const r of rels) if (!centres.length || r < centres[centres.length - 1] / 1.2) centres.push(r);
  const sizeRank = (rel: number) => { const i = centres.findIndex(c => rel >= c / 1.2); return i < 0 ? centres.length : i; };
  const styleKey = (h: (typeof raw)[number]) => sizeRank(h.rel) * 2 + (h.signals.includes('caps') ? 0 : 1);
  const classes = [...new Set(raw.filter(useStyle).map(styleKey))].sort((a, b) => a - b);
  const out: HeadingCandidate[] = raw.map(h => {
    let level = useStyle(h) ? undefined : parts ? levelHint(h.text, true) : h.hint;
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
    .replace(/(\p{L})- (\p{Ll})/gu, '$1$2')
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
