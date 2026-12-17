/**
 * Document-kind detection from page structure only (no file names, no metadata).
 *
 * The layout code knows four kinds: 'newspaper' (gutter cuts, column grid, display ads), 'book' (wide gaps in a
 * single column are paragraph starts, footnote rules at the page foot), 'manual' (the reflow turns numbered
 * paragraphs into steps) and 'paper' (none of the book or newspaper tweaks: it is the neutral setting).
 * Slides, forms and index or catalogue pages have no kind of their own in the engine, because none of the kind
 * switches would do anything different for them than 'paper' does; they are reported through `label` and
 * mapped to 'paper', the one setting that does not assume running prose in one column.
 */
import type { Box, Block, Word } from '../doc/model';

export type DetectedKind = 'newspaper' | 'book' | 'manual' | 'paper';
export type DetectedLabel = DetectedKind | 'slides' | 'index' | 'form';

export interface KindGuess {
  kind: DetectedKind;
  /** What the pages look like; differs from `kind` when the engine has no kind of its own for it (slides, index, form). */
  label: DetectedLabel;
  /** 0 to 1: how far the winning evidence is above its threshold. */
  confidence: number;
  /** One plain sentence the app can show. */
  reason: string;
  /** The measured numbers behind the guess (for tuning and the app's details view). */
  features?: Record<string, number>;
}

/** The part of a laid-out page the detector reads (a LaidOutPage satisfies it). */
export interface KindPage {
  analysis: { width: number; height: number; words: readonly Pick<Word, 'text' | 'box'>[] };
  layout: { blocks: readonly Pick<Block, 'type' | 'box' | 'lines'>[] };
  evidence?: { rules?: readonly unknown[]; frames?: readonly unknown[] };
}

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const median = (xs: number[]) => { if (!xs.length) return 0; const s = [...xs].sort((a, b) => a - b); return s[s.length >> 1]; };
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const wordCount = (t: string) => (t.trim() ? t.trim().split(/\s+/).length : 0);

interface PageStats {
  width: number;
  height: number;
  words: number;
  lines: { text: string; box: Box }[];
  tall: number;
  sideBySide: boolean;
}

function pageStats(p: KindPage): PageStats {
  const { width, height } = p.analysis;
  const lines = p.layout.blocks.flatMap(b => b.lines.map(l => ({ text: l.text, box: l.box })));
  const bodies = p.layout.blocks.filter(b => b.type === 'body');
  const tall = bodies.filter(b => b.lines.length >= 12 && b.box.w < width * 0.3).length;
  // two text columns: two body blocks of some length, each under 60% of the width, beside each other
  const cols = bodies.filter(b => b.lines.length >= 6 && b.box.w < width * 0.6);
  let sideBySide = false;
  for (let i = 0; i < cols.length && !sideBySide; i++) for (let j = i + 1; j < cols.length; j++) {
    const a = cols[i].box; const b = cols[j].box;
    const overlapY = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    const gapX = Math.max(a.x, b.x) - Math.min(a.x + a.w, b.x + b.w);
    if (overlapY > 0.4 * Math.min(a.h, b.h) && gapX > -2 && Math.abs(a.x - b.x) > width * 0.25) { sideBySide = true; break; }
  }
  return { width, height, words: p.analysis.words.length, lines, tall, sideBySide };
}

const STEP = /^(\d{1,2}\.|[a-z]\.|\(\d{1,2}\)|\([a-z]\))\s+[A-Z]/;
const CAPTION = /^(fig(ure)?\.?|table|plate)\s*[0-9IVX]+[.:\s]/i;
const PAPER_HEAD = /^(abstract|summary|references|bibliography|nomenclature|keywords?|acknowledg(e)?ments?|conclusions?)\b/i;
const NUMBERED_HEAD = /^\d{1,2}(\.\d{1,2})*\.?\s+[A-Z][A-Za-z,\- ]{2,50}$/;
const ALERT = /^(warning|caution|danger|note)\b[:.!\s]/i;
const PARTS = /\b(part\s*(no|number|#)|qty|quantity|item\s*no|stock\s*no|fig\.?\s*no)\b/i;
const FORM_MARK = /(_{3,}|\.\s?\.\s?\.\s?\.|[☐□■▢]|\[\s?\]|\bcheck (the )?box\b|\b(enter|see) (the )?(amount|instructions)\b|^\d{1,2}[a-z]?\s+\S.*\s\d{1,2}[a-z]?$)/i;
const IMPERATIVE = /^(remove|install|insert|attach|connect|disconnect|tighten|loosen|turn|press|push|pull|open|close|check|inspect|clean|apply|replace|adjust|set|start|stop|place|position|fill|drain|lubricate|secure|release|lift|lower|measure|mark|cut|drill)\b/i;

export function detectKind(pages: readonly KindPage[]): KindGuess {
  const f: Record<string, number> = {};
  const g = run(pages, f);
  return { ...g, features: f };
}

function run(pages: readonly KindPage[], f: Record<string, number>): KindGuess {
  if (pages.length === 0) return { kind: 'book', label: 'book', confidence: 0, reason: 'No pages to look at.' };
  const stats = pages.map(pageStats);
  const widths = stats.map(s => s.width).sort((a, b) => a - b);
  const medianWidth = widths[widths.length >> 1];
  const cols = stats.map(s => s.tall).sort((a, b) => a - b)[stats.length >> 1];
  if (medianWidth >= 800 && cols >= 3) return { kind: 'newspaper', label: 'newspaper', confidence: clamp01(0.6 + 0.1 * (cols - 3)), reason: 'A very large page set in narrow columns.' };

  // pages that carry text; covers and blanks say nothing about the kind
  const textStats = stats.filter(s => s.words >= 40);
  const use = textStats.length ? textStats : stats;
  const all = use.flatMap(s => s.lines);
  const n = all.length;
  const wpl = all.map(l => wordCount(l.text));
  const frac = (f: (t: string, i: number) => boolean) => (n ? all.filter((l, i) => f(l.text.trim(), i)).length / n : 0);
  const shortFrac = n ? wpl.filter(w => w <= 4).length / n : 0;
  const proseFrac = n ? wpl.filter(w => w >= 8).length / n : 0;
  const wordsPerPage = median(use.map(s => s.words));
  const perPage = (count: number) => count / use.length;
  Object.assign(f, { n, shortFrac, proseFrac, wordsPerPage });

  // slides: landscape, large type, few words, short lines
  const landscape = use.filter(s => s.width > s.height * 1.2).length / use.length;
  if (n >= 4 && landscape >= 0.6 && wordsPerPage < 220 && wpl.length && median(wpl) <= 8) {
    const bigType = median(use.map(s => median(s.lines.map(l => l.box.h)) / s.height));
    if (bigType >= 0.028) return { kind: 'paper', label: 'slides', confidence: clamp01(0.5 + (bigType - 0.028) * 20), reason: 'Landscape pages with large type and only a few short lines each, like slides.' };
  }

  // index and catalogue: dense, short entries, page-number runs at the line end, alphabetical order
  const numEnd = frac(t => /(\d+[,.–-]?\s*){2,}$/.test(t) || /[,.\s]\d{1,4}$/.test(t));
  const initials = all.map(l => l.text.trim()[0]).filter(ch => ch && /[A-Za-z]/.test(ch)).map(ch => ch.toUpperCase());
  let ordered = 0;
  for (let i = 1; i < initials.length; i++) if (initials[i] >= initials[i - 1]) ordered++;
  const alpha = initials.length >= 30 ? ordered / (initials.length - 1) : 0;
  Object.assign(f, { numEnd, alpha });
  const indexScore = (shortFrac >= 0.5 ? 1 : 0) + (proseFrac < 0.2 ? 1 : 0) + (numEnd >= 0.15 ? 1 : 0) + (alpha >= 0.85 ? 1 : 0);
  if (n >= 30 && wordsPerPage >= 120 && indexScore >= 3 && (alpha >= 0.65 || (numEnd >= 0.2 && shortFrac >= 0.6 && proseFrac < 0.15 && formScore < 3))) {
    return { kind: 'paper', label: 'index', confidence: clamp01(0.3 + 0.15 * indexScore), reason: 'Dense short entries ending in page numbers, in alphabetical order.' };
  }

  // forms: label-and-field pages, little running prose, dotted leaders, underscores, boxes, ruled cells
  const formMarks = frac(t => FORM_MARK.test(t));
  const evRules = mean(pages.filter((_, i) => stats[i].words >= 40).map(p => p.evidence?.rules?.length ?? 0));
  const evFrames = mean(pages.filter((_, i) => stats[i].words >= 40).map(p => p.evidence?.frames?.length ?? 0));
  Object.assign(f, { formMarks, evRules, evFrames });
  const formScore = (formMarks >= 0.04 ? 1 : 0) + (evRules >= 25 || evFrames >= 8 ? 1 : 0) + (shortFrac >= 0.35 ? 1 : 0) + (wordsPerPage >= 500 ? 1 : 0);
  Object.assign(f, { formScore });
  if (n >= 20 && formScore >= 3 && formMarks >= 0.02) {
    return { kind: 'paper', label: 'form', confidence: clamp01(0.4 + 0.15 * formScore), reason: 'Many short labelled lines with fill-in marks, leaders or ruled boxes, and little running text.' };
  }

  if (cols >= 4 && formMarks < 0.04) return { kind: 'newspaper', label: 'newspaper', confidence: clamp01(0.5 + 0.1 * (cols - 4)), reason: 'Four or more narrow text columns on a page.' };

  // papers: figure and table captions, abstract or reference headings, numbered section heads, two columns
  const paperHeads = all.filter(l => PAPER_HEAD.test(l.text.trim()) && wordCount(l.text) <= 4).length;
  const sectionHeads = all.filter(l => NUMBERED_HEAD.test(l.text.trim()) && wordCount(l.text) <= 7).length;
  const twoColPages = use.filter(s => s.sideBySide).length / use.length;
  const captionCount = all.filter(l => CAPTION.test(l.text.trim())).length;
  const paperScore = (twoColPages >= 0.5 ? 2 : 0) + (captionCount >= 1 ? 1 : 0) + (paperHeads >= 1 ? 1 : 0) + (sectionHeads >= 1 ? 1 : 0);

  Object.assign(f, { captionCount, paperHeads, sectionHeads, twoColPages });
  // manuals: numbered steps, imperative headings, warning blocks, parts tables
  const stepLines = all.filter(l => STEP.test(l.text.trim()) && wordCount(l.text) >= 5).length;
  const markerFrac = n ? all.filter(l => STEP.test(l.text.trim())).length / n : 0;
  const alerts = all.filter(l => ALERT.test(l.text.trim())).length;
  const imperatives = all.filter(l => IMPERATIVE.test(l.text.trim()) && wordCount(l.text) <= 14).length;
  const parts = all.filter(l => PARTS.test(l.text)).length;
  const manualScore = (markerFrac >= 0.04 && n > 20 ? 2 : 0) + (alerts >= 2 ? 1 : 0) + (imperatives / Math.max(1, n) >= 0.08 ? 1 : 0) + (parts >= 2 ? 1 : 0) + (stepLines >= 3 ? 1 : 0);

  Object.assign(f, { markerFrac, stepLines, alerts, imperatives, parts, manualScore, paperScore });
  if (captionCount >= 1 && (paperHeads >= 1 || sectionHeads >= 1 || twoColPages >= 0.5)) {
    return { kind: 'paper', label: 'paper', confidence: clamp01(0.3 + 0.15 * paperScore), reason: twoColPages >= 0.5 ? 'Two text columns with figure or table captions and section headings.' : 'Abstract, section headings and figure or table captions.' };
  }
  if (manualScore >= 2) {
    return { kind: 'manual', label: 'manual', confidence: clamp01(0.3 + 0.15 * manualScore), reason: 'Numbered steps with imperative lines, warning blocks or a parts list.' };
  }

  // existing fall-backs
  if (n > 20 && markerFrac >= 0.04) return { kind: 'manual', label: 'manual', confidence: 0.35, reason: 'Many numbered or lettered paragraphs.' };
  const twoCol = pages.filter((_, i) => stats[i].tall >= 2 && stats[i].width > stats[i].height * 0.9).length;
  if (twoCol >= pages.length * 0.5 && medianWidth > 500) return { kind: 'paper', label: 'paper', confidence: 0.35, reason: 'Two text columns on a wide page.' };
  const bookConf = clamp01(0.4 + proseFrac * 0.5);
  return { kind: 'book', label: 'book', confidence: bookConf, reason: proseFrac >= 0.5 ? 'Running prose in one column.' : 'Nothing points to another kind, so it is read as a book.' };
}
