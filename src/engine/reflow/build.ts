/**
 * Builds a reflowed document from laid-out pages: drops running heads and page
 * numbers, turns blocks into paragraphs, joins paragraphs across columns and
 * pages, repairs hyphenation, and reads numbered steps and call-outs.
 */
import type { Block, Line } from '../doc/model';
import { decideHyphen, dehyphenateLines } from '../textclean/hyphen';
import { isKnownWord } from '../textclean/lexicon';
import { balanceQuotes, curlyQuotes, normalizeChars, repairOcrLine } from '../textclean/normalize';
import type { CalloutLabel, Element, ReflowDocument, ReflowStats, StepItem } from './model';
import { detectRunningParts, type ReflowPage } from './running';

export type ReflowKind = 'auto' | 'book' | 'newspaper' | 'paper' | 'manual';

export interface ReflowOptions {
  kind?: ReflowKind;
  /** Drop running heads, feet and page numbers (default true). */
  dropRunning?: boolean;
  /** Dictionary-checked OCR repairs (default true when words came from OCR). */
  repairOcr?: boolean;
  /** Straight quotes to curly (default true). */
  curlyQuotes?: boolean;
  /** Read numbered steps (default true for manuals). */
  steps?: boolean;
  /** Keep ads and classifieds in the output as separate elements (default true). */
  keepAds?: boolean;
}

const CALLOUT_RE = /^[\W_]{0,3}(WARNING|CAUTION|NOTE|DANGER|IMPORTANT|NOTICE)S?\b[\s:.—–-]*/;
const TERMINAL = /[.?!…"”’')\]:;]$/;

function lineLeft(l: Line): number { return l.box.x; }
function lineRight(l: Line): number { return l.box.x + l.box.w; }

function median(values: number[]): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Heights of lines: the type size proxy used for indents and gaps. */
function lineHeight(l: Line): number {
  const hs = l.words.map(w => w.box.h).sort((a, b) => a - b);
  return hs.length ? hs[Math.min(hs.length - 1, Math.floor(hs.length * 0.6))] : l.box.h;
}

interface Para {
  lines: Line[];
}

/** Splits the lines of one block into paragraphs (indent, short last line, extra gap, step or call-out markers). */
export function splitParagraphs(lines: Line[], steps: boolean): Para[] {
  if (lines.length === 0) return [];
  const paras: Para[] = [{ lines: [lines[0]] }];
  const lefts = lines.map(lineLeft);
  const rights = lines.map(lineRight);
  const margin = median(lefts.filter((_, i) => lines[i].words.length >= 3).length ? lefts.filter((_, i) => lines[i].words.length >= 3) : lefts);
  const sortedR = [...rights].sort((a, b) => a - b);
  const rightMargin = sortedR[Math.floor(sortedR.length * 0.8)] ?? sortedR[sortedR.length - 1];
  const full = Math.max(1, rightMargin - margin);
  const h = median(lines.map(lineHeight)) || 8;
  const gaps: number[] = [];
  for (let i = 1; i < lines.length; i++) gaps.push(lines[i].box.y - (lines[i - 1].box.y + lines[i - 1].box.h));
  const typicalGap = median(gaps.filter(g => g > -h));
  // a list: several lines open with a bullet mark (one stray mark is not a list)
  const bulletLefts = lines.filter(l => BULLET_LEAD.test(l.text.trim())).map(lineLeft);
  const isList = bulletLefts.length >= 2 && bulletLefts.length >= lines.length * 0.5 && Math.max(...bulletLefts) - Math.min(...bulletLefts) <= h * 0.5;
  for (let i = 1; i < lines.length; i++) {
    const prev = lines[i - 1];
    const cur = lines[i];
    const indent = lineLeft(cur) - margin;
    const prevShort = lineRight(prev) < margin + full * 0.72;
    const prevEnds = TERMINAL.test(prev.text.trim());
    // verse and wrapped lines: an indented line after a line that stops mid-sentence continues it
    const prevSentenceEnd = /[.?!\u2026]["\u201d\u2019')\]]*$/.test(prev.text.trim());
    const gap = cur.box.y - (prev.box.y + prev.box.h);
    let newPara = false;
    if (indent > h * 0.9 && lineLeft(prev) - margin < h * 0.9 && (prevEnds || prevShort || lineRight(prev) < margin + full * 0.95) && (prevSentenceEnd || !prevShort || lineRight(prev) > margin + full * 0.8)) newPara = true;
    else if (prevShort && prevEnds) newPara = true;
    else if (gap > Math.max(typicalGap * 1.8, h * 0.9) && gap > 0) newPara = true;
    else if (steps && startsWithMarker(cur.text)) newPara = true;
    else if (isList && BULLET_LEAD.test(cur.text.trim())) newPara = true;
    else if (CALLOUT_RE.test(cur.text) && cur.text.trim().length > 0 && /^[A-Z\W_]{0,3}(WARNING|CAUTION|NOTE|DANGER|IMPORTANT|NOTICE)\b/.test(cur.text.trim())) newPara = true;
    // a call-out ends when ordinary text resumes on a short previous line
    if (newPara) paras.push({ lines: [cur] }); else paras[paras.length - 1].lines.push(cur);
  }
  return paras;
}

/** A list item opens with a bullet mark: it starts a paragraph of its own. */
const BULLET_LEAD = /^[\u2022\u25aa\u25e6\u2023\u25cf\u25cb\u25a0\u25a1\u2043\u2219]\s*\S/;

function startsWithMarker(text: string): boolean {
  return MARKERS.some(m => m.re.test(text.trim()));
}

interface MarkerDef {
  family: StepItem['family'];
  re: RegExp;
}

const MARKERS: MarkerDef[] = [
  { family: '(num)', re: /^\((\d{1,2})\)\s*(?=\S)/ },
  { family: '(alpha)', re: /^\(([a-z])\)\s*(?=\S)/ },
  { family: 'num.', re: /^(\d{1,3})[.)]\s+(?=[A-Z"“(])/ },
  { family: 'alpha.', re: /^([a-z])[.)]\s+(?=[A-Z"“(])/ },
];

const DIGIT_LOOKALIKE: Record<string, string> = { l: '1', I: '1', '|': '1', '!': '1', O: '0', o: '0', S: '5', B: '8' };

export interface ParsedMarker {
  family: StepItem['family'];
  marker: string;
  value: number;
  rest: string;
}

/** Letters OCR gives for a printed lower-case step letter. */
const LETTER_SLIPS: Record<string, string> = { a: 'o', b: 'h6', c: 'eo\u00a2\u00a9', d: 'a', e: 'co', f: 'tr', g: 'q9', h: 'b', i: 'l1!|j', j: 'i', k: 'h', l: 'I1|!', o: 'ec0', s: '5', t: 'f' };

/** An alphabetic step marker whose letter was misread, accepted only when it is the letter the sequence expects. */
export function parseLetterSlip(text: string, expectedLetters: readonly string[]): ParsedMarker | null {
  const m = /^(.)([.)])\s+(?=[A-Z"\u201c(])/.exec(text.trim());
  if (!m) return null;
  for (const letter of expectedLetters) {
    if ((LETTER_SLIPS[letter] ?? '').includes(m[1])) {
      return { family: 'alpha.', marker: `${letter}.`, value: letter.charCodeAt(0) - 96, rest: text.trim().slice(m[0].length).trim() };
    }
  }
  return null;
}

/** Reads a step marker at the start of a paragraph. `expected` (previous number + 1) lets OCR slips like "l0." read as 10. */
export function parseMarker(text: string, expected?: number): ParsedMarker | null {
  // OCR reads a lower-case c as a cent sign or copyright mark, and o/0 or e/c confusions at the front
  const t = text.trim().replace(/^[\u00a2\u00a9]\s*(?=[.)])/, 'c');
  for (const m of MARKERS) {
    const hit = m.re.exec(t);
    if (!hit) continue;
    const token = hit[1];
    const value = m.family === 'num.' || m.family === '(num)' ? Number(token) : token.charCodeAt(0) - 96;
    if (m.family === 'num.' && value > 199) continue;
    const marker = m.family === '(num)' ? `(${token})` : m.family === '(alpha)' ? `(${token})` : `${token}.`;
    return { family: m.family, marker, value, rest: t.slice(hit[0].length).trim() };
  }
  // OCR slip: "l0.", "1O.", "|2." for a step number
  const slip = /^([0-9lI|!OSB]{1,3})[.)]\s+(?=[A-Z"“(])/.exec(t);
  if (slip && /\d|[lI|!]/.test(slip[1]) && expected !== undefined) {
    const mapped = [...slip[1]].map(c => (/\d/.test(c) ? c : DIGIT_LOOKALIKE[c] ?? '?')).join('');
    if (/^\d+$/.test(mapped) && Number(mapped) === expected) {
      return { family: 'num.', marker: `${mapped}.`, value: Number(mapped), rest: t.slice(slip[0].length).trim() };
    }
  }
  return null;
}

/** OCR sometimes follows a line-end hyphen with a speck read as a mark ("con-~"): the mark is dropped so the hyphen can be repaired. */
export function dropMarkAfterHyphen(text: string): string {
  return text.replace(/([A-Za-zÀ-ɏ][-‐¬])[~^`*_=]{1,2}\s*$/, '$1');
}

function joinLinesText(lines: Line[], stats: { joined: number; kept: number }): string {
  const res = dehyphenateLines(lines.map(l => dropMarkAfterHyphen(l.text)));
  stats.joined += res.joined;
  stats.kept += res.kept;
  return res.lines.map(s => s.trim()).filter(Boolean).join(' ');
}

function endsWithHyphen(text: string): boolean {
  return /[A-Za-zÀ-ɏ][-‐¬]$/.test(text);
}

/**
 * OCR often reads a line-end hyphen as a full stop or comma ("orthog." / "raphy.").
 * True when the last word of `prev` is not a word, but joined with the first word of `next` it is.
 */
export function strayHyphenJoin(prev: string, next: string): { stem: string; word: string } | null {
  const a = /([a-z]{3,})[.,]$/.exec(prev.trimEnd());
  const b = /^([a-z]{2,})/.exec(next.trimStart());
  if (!a || !b) return null;
  if (isKnownWord(a[1]) || !isKnownWord(a[1] + b[1])) return null;
  return { stem: a[1], word: b[1] };
}

/** Joins the text of two paragraphs that were one paragraph broken by a column or page. */
export function mergeParagraphText(a: string, b: string, stats: { joined: number; kept: number }): string {
  const left = dropMarkAfterHyphen(a.trimEnd());
  const right = b.trimStart();
  if (strayHyphenJoin(left, right)) {
    stats.joined++;
    return left.slice(0, left.length - 1) + right;
  }
  if (endsWithHyphen(left)) {
    const m = /([A-Za-zÀ-ɏ]+)[-‐¬]$/.exec(left);
    const nm = /^([A-Za-zÀ-ɏ]+)/.exec(right);
    if (m && nm) {
      const d = decideHyphen(m[1], nm[1]);
      if (d === 'join') { stats.joined++; return left.slice(0, left.length - 1) + right; }
      stats.kept++;
      return left.slice(0, left.length - 1) + '-' + right;
    }
  }
  return `${left} ${right}`;
}

/** Should a paragraph that begins a column or page continue the paragraph before it? */
export function continuesParagraph(prevText: string, nextText: string, nextIndented: boolean): boolean {
  const prev = prevText.trimEnd();
  const next = nextText.trimStart();
  if (!prev || !next) return false;
  if (endsWithHyphen(prev)) return true;
  if (strayHyphenJoin(prev, next)) return true;
  if (/[.?!…]["”’')]*$/.test(prev)) return false;
  if (/[:;]$/.test(prev) && /^[A-Z]/.test(next)) return false;
  if (nextIndented && /^[A-Z]/.test(next)) return false;
  return /^[a-z0-9(,;—]/.test(next) || (!nextIndented && !TERMINAL.test(prev));
}

function cleanText(text: string, opts: Required<Pick<ReflowOptions, 'repairOcr' | 'curlyQuotes'>>): string {
  let t = normalizeChars(text);
  if (opts.repairOcr) t = repairOcrLine(t);
  if (opts.curlyQuotes) t = curlyQuotes(t);
  return tidySpacing(t);
}

/** OCR word boxes leave spaces before punctuation and inside brackets; close them. */
export function tidySpacing(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    // a dash with a space on one side only is a word-box artefact; a spaced dash on both sides is the source's style and stays
    .replace(/(\S)\s+\u2014(?=\S)/g, '$1\u2014')
    .replace(/(\S)\u2014\s+(?=\S)/g, '$1\u2014')
    .replace(/\s+([,.;:!?\u2026)\]\u201d])/g, '$1')
    .replace(/([(\[\u201c])\s+/g, '$1')
    .replace(/\s+(\u2019)(?=\s|$)/g, '$1')
    .trim();
}

/** Heading level by how much bigger than body text the headline is (1 biggest). */
function headingLevel(block: Block, bodyHeight: number, kind: ReflowKind): 1 | 2 | 3 {
  const text = block.lines.map(l => l.text).join(' ');
  if (/^(chapter|book|part)\b/i.test(text.trim())) return 1;
  const hs = block.lines.map(lineHeight);
  const ratio = (median(hs) || bodyHeight) / (bodyHeight || 1);
  if (block.type === 'masthead') return 1;
  if (kind === 'newspaper') return ratio >= 1.45 ? 2 : 3;
  if (ratio >= 2.0) return 1;
  if (ratio >= 1.45) return 2;
  return 3;
}

/** Builds the reflowed document. */
export function buildReflow(pages: ReflowPage[], options: ReflowOptions = {}): ReflowDocument {
  const kind = options.kind ?? 'auto';
  const useSteps = options.steps ?? kind === 'manual';
  const dropRunning = options.dropRunning ?? true;
  const clean = { repairOcr: options.repairOcr ?? true, curlyQuotes: options.curlyQuotes ?? true };
  const keepAds = options.keepAds ?? true;
  const hy = { joined: 0, kept: 0 };

  const running = dropRunning
    ? detectRunningParts(pages, { pageNumberedHeads: kind === 'book' || kind === 'auto' || kind === 'newspaper' })
    : { drop: pages.map(() => new Set<Line>()), clusters: [], pageNumbers: 0 };
  let runningDropped = 0;

  const elements: Element[] = [];
  let joinedAcross = 0;
  // the last paragraph still open for continuation, with whether it ended a column/page
  let open: { index: number; page: number } | undefined;
  let bodyHeightOfPage = 10;

  const pushPara = (text: string, page: number, indented: boolean, blockType: 'body' | 'classified' | 'ad', allowJoin: boolean) => {
    if (!text) return;
    if (open && allowJoin) {
      const prev = elements[open.index];
      if (prev && prev.kind === 'paragraph' && continuesParagraph(prev.text, text, indented)) {
        prev.text = mergeParagraphText(prev.text, text, hy);
        joinedAcross++;
        return;
      }
    }
    elements.push({ kind: 'paragraph', text, page, blockType });
    open = { index: elements.length - 1, page };
  };

  for (let pi = 0; pi < pages.length; pi++) {
    const page = pages[pi];
    const dropSet = running.drop[pi];
    // body size of the page from the body blocks' lines
    const bodyLines = page.blocks.filter(b => b.type === 'body').flatMap(b => b.lines);
    bodyHeightOfPage = median(bodyLines.map(lineHeight)) || bodyHeightOfPage;
    if (pi > 0) elements.push({ kind: 'pageBreak', page: page.pageNumber });
    for (const block of page.blocks) {
      const lines = block.lines.filter(l => !dropSet.has(l));
      runningDropped += block.lines.length - lines.length;
      if (lines.length === 0 && block.type !== 'figure') continue;
      const t = block.type;
      if (t === 'header' || t === 'footer' || t === 'pageNumber') {
        // already removed when it repeats; a lone header is also not prose
        runningDropped += lines.length;
        continue;
      }
      if (t === 'figure') { elements.push({ kind: 'figure', page: page.pageNumber }); open = undefined; continue; }
      if (t === 'masthead' || t === 'headline') {
        const text = cleanText(joinLinesText(lines, hy), clean);
        if (text) elements.push({ kind: 'heading', level: headingLevel({ ...block, lines }, bodyHeightOfPage, kind), text, page: page.pageNumber });
        open = undefined;
        continue;
      }
      if (t === 'caption') { elements.push({ kind: 'caption', text: cleanText(joinLinesText(lines, hy), clean), page: page.pageNumber }); continue; }
      if (t === 'footnote') { elements.push({ kind: 'footnote', text: cleanText(joinLinesText(lines, hy), clean), page: page.pageNumber }); continue; }
      if (t === 'table') { elements.push({ kind: 'table', text: lines.map(l => l.text).join('\n'), page: page.pageNumber }); open = undefined; continue; }
      if (t === 'ad' || t === 'classified') {
        if (keepAds) elements.push({ kind: 'ad', text: cleanText(joinLinesText(lines, hy), clean), page: page.pageNumber });
        continue;
      }
      if (t === 'callout') {
        const text = cleanText(joinLinesText(lines, hy), clean);
        const m = CALLOUT_RE.exec(text) ?? /^[\W_]{0,3}(Note|Caution|Warning|Danger|Important|Notice)\s*[:.\u2014\u2013-]\s*/.exec(text);
        elements.push({ kind: 'callout', label: m ? (m[1].toUpperCase() as CalloutLabel) : null, text: m ? text.slice(m[0].length).trim() : text, page: page.pageNumber });
        open = undefined;
        continue;
      }
      // body text
      const paras = splitParagraphs(lines, useSteps);
      const margin = median(lines.map(lineLeft));
      const h = median(lines.map(lineHeight)) || 8;
      paras.forEach((p, idx) => {
        const text = cleanText(joinLinesText(p.lines, hy), clean);
        if (!text) return;
        const cm = /^[\W_]{0,3}(WARNING|CAUTION|NOTE|DANGER|IMPORTANT|NOTICE)S?\b[\s:.\u2014\u2013-]*/.exec(text) ?? /^[\W_]{0,3}(Note|Caution|Warning)\s*[:.\u2014\u2013-]\s*/.exec(text);
        if (cm) {
          elements.push({ kind: 'callout', label: cm[1].toUpperCase() as CalloutLabel, text: text.slice(cm[0].length).trim(), page: page.pageNumber });
          open = undefined;
          return;
        }
        const indented = lineLeft(p.lines[0]) - margin > h * 0.9;
        // the first paragraph of a block may continue the previous column or page
        pushPara(text, page.pageNumber, indented, 'body', idx === 0);
      });
    }
  }

  const stats: ReflowStats = {
    pages: pages.length,
    runningLinesDropped: runningDropped,
    pageNumbersDropped: running.pageNumbers,
    runningHeads: running.clusters,
    paragraphsJoinedAcrossBreaks: joinedAcross,
    hyphensJoined: hy.joined,
    hyphensKept: hy.kept,
    stepsFound: 0,
    stepSequenceIssues: [],
    callouts: elements.filter(e => e.kind === 'callout').length,
  };

  const finalElements = useSteps ? applySteps(elements, stats) : elements;
  if (!useSteps) stats.callouts = elements.filter(e => e.kind === 'callout').length;
  return { elements: finalElements, stats };
}

/** Turns paragraphs that open with step markers into nested step items, and checks the numbering. */
function applySteps(elements: Element[], stats: ReflowStats): Element[] {
  const out: Element[] = [];
  const stack: StepItem['family'][] = [];
  const lastValue = new Map<string, number>(); // key: depth|family
  const issues: string[] = [];
  let lastNum = 0;
  for (const el of elements) {
    if (el.kind === 'heading') {
      // a numbered paragraph title ("8. MOUNTED ACTION") is a top-level step with a run-in title
      const numbered = /^(\d{1,3})\.\s+\S/.test(el.text) ? parseMarker(el.text, lastNum + 1) : null;
      if (!numbered || numbered.family !== 'num.') { stack.length = 0; lastValue.clear(); lastNum = 0; out.push(el); continue; }
      stack.length = 0;
      stack.push('num.');
      lastValue.clear();
      lastValue.set('0|num.', numbered.value);
      lastNum = numbered.value;
      out.push({ kind: 'step', item: { marker: numbered.marker, family: 'num.', value: numbered.value, text: numbered.rest, depth: 0, page: el.page } });
      continue;
    }
    if (el.kind !== 'paragraph') { out.push(el); continue; }
    let marker = parseMarker(el.text, lastNum + 1);
    if (!marker || marker.family === 'alpha.') {
      // a letter that skips ahead may be a misread of the letter the sequence expects next
      const expected = [...lastValue.entries()].filter(([k, v]) => k.endsWith('|alpha.') && v < 26).map(([, v]) => String.fromCharCode(97 + v));
      const wanted = expected.map(l => l.charCodeAt(0) - 96);
      if (expected.length && !(marker && wanted.includes(marker.value))) marker = parseLetterSlip(el.text, expected) ?? marker;
    }
    if (!marker) { out.push(el); continue; }
    let depth = stack.indexOf(marker.family);
    if (depth >= 0) stack.length = depth + 1; else { stack.push(marker.family); depth = stack.length - 1; }
    const key = `${depth}|${marker.family}`;
    const prev = lastValue.get(key);
    if (marker.family === 'num.' && depth === 0) {
      // a nested list restarts at 1; a top-level one counts on
    }
    if (prev !== undefined && marker.value !== prev + 1 && marker.value !== 1) {
      issues.push(`page ${el.page}: ${marker.marker} follows ${marker.family === 'alpha.' || marker.family === '(alpha)' ? String.fromCharCode(96 + prev) : prev} (expected ${marker.family === 'alpha.' || marker.family === '(alpha)' ? String.fromCharCode(97 + prev) : prev + 1})`);
    }
    lastValue.set(key, marker.value);
    // deeper levels restart when a shallower marker appears
    for (const k of [...lastValue.keys()]) if (Number(k.split('|')[0]) > depth) lastValue.delete(k);
    if (marker.family === 'num.' && depth === 0) lastNum = marker.value;
    out.push({ kind: 'step', item: { marker: marker.marker, family: marker.family, value: marker.value, text: marker.rest, depth, page: el.page } });
  }
  stats.stepsFound = out.filter(e => e.kind === 'step').length;
  stats.stepSequenceIssues = issues;
  return out;
}

export { balanceQuotes };
