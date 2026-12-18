/**
 * Page-level "this is not a form" guard.
 *
 * Research papers, manuals and books carry vector figures (plot frames, grid lines, table rules) that the cell search reads
 * as empty boxes. A page like that is told apart from a form by what the text does, not by what the lines do:
 *  - it is dominated by running prose (many long lines of ordinary words), and
 *  - none of its detected slots has an entry cue: a short printed label right beside or above it (a caption such as "Name",
 *    "Date of birth"), a tick box with its option text, or a leader line / underscore run to write on.
 * A page with real entry areas has captions beside them, so nothing is removed there. Slots whose box lies off the page are
 * always dropped (a ruling at the page edge is not an entry area).
 */
import type { Word } from '../doc/model';
import type { DetectedField } from './detect';

export interface ProseProfile {
  words: number;
  /** Lines of running prose: six or more ordinary words in one run on one baseline. */
  proseLines: number;
  /** Share of the page's words that sit in prose lines (0..1). */
  proseShare: number;
}

const LETTERS = /[A-Za-z]{3,}/;
const LEADER = /^[_.•·…-]{3,}$|_{3,}|\.{4,}/;

/** Groups words into lines (same baseline, split at wide gaps so two columns are two lines). */
export function textLines(words: Word[]): Word[][] {
  const sorted = [...words].sort((a, b) => a.box.y + a.box.h / 2 - (b.box.y + b.box.h / 2) || a.box.x - b.box.x);
  const rows: Word[][] = [];
  for (const w of sorted) {
    const cy = w.box.y + w.box.h / 2;
    const row = rows.find(r => {
      const last = r[r.length - 1];
      return Math.abs(last.box.y + last.box.h / 2 - cy) < Math.max(2, 0.4 * Math.min(last.box.h, w.box.h));
    });
    if (row) row.push(w); else rows.push([w]);
  }
  const lines: Word[][] = [];
  for (const row of rows) {
    row.sort((a, b) => a.box.x - b.box.x);
    let cur: Word[] = [];
    for (const w of row) {
      const prev = cur[cur.length - 1];
      const gap = prev ? w.box.x - (prev.box.x + prev.box.w) : 0;
      if (prev && gap > Math.max(14, 1.6 * w.box.h)) { lines.push(cur); cur = []; }
      cur.push(w);
    }
    if (cur.length) lines.push(cur);
  }
  return lines;
}

export function proseProfile(words: Word[]): ProseProfile {
  const lines = textLines(words);
  let proseLines = 0, proseWords = 0;
  for (const l of lines) {
    if (l.length < 6) continue;
    const ordinary = l.filter(w => LETTERS.test(w.text) && !LEADER.test(w.text)).length;
    if (ordinary >= 0.7 * l.length && !l.some(w => LEADER.test(w.text))) { proseLines++; proseWords += l.length; }
  }
  return { words: words.length, proseLines, proseShare: words.length ? proseWords / words.length : 0 };
}

/**
 * A strong entry cue: the slot is named by a short printed caption made of real words ("Name", "Date of birth",
 * "1 Foreign tax credit"), not by axis ticks, units in brackets, bare numbers or lone letters. Comb boxes only occur in forms.
 */
export function hasStrongCue(f: DetectedField): boolean {
  if (f.kind === 'comb') return true;
  // A numbered line (1a, 2b, 3) with a leader or rule to write on is a worksheet entry, whatever the numbers around it look like.
  if ((f.source === 'blank' || f.source === 'underline') && /^\d{1,2}[a-z]?$/.test(f.label.trim().split(/\s+/)[0] ?? '')) return true;
  const tokens = f.label.split(/\s+/).filter(Boolean);
  // A caption of any length beside a ruled line, leader or comb is an entry cue (long printed sentences before a fill-in line).
  if ((f.source === 'blank' || f.source === 'underline' || f.source === 'tick-rule') && tokens.some(t => LETTERS.test(t))) return true;
  if (!tokens.length || tokens.length > 8) return false;
  return tokens.some(t => /^[A-Za-z][A-Za-z']{3,}[:.]?$/.test(t));
}

/** A slot whose caption is only numbers, signs and short unit marks: the tick labels of a plot or the figures of a data table. */
export function hasNumericLabel(f: DetectedField): boolean {
  const tokens = f.label.split(/\s+/).filter(Boolean);
  return tokens.length > 0 && tokens.every(t => /^[-+\u2212(]?[\d.,]+[)%]?$/.test(t) || /^\(?[A-Za-z\u0370-\u03ff]{1,4}\)?$/.test(t));
}

export interface NotFormOptions {
  /** Prose lines needed for a prose page. Default 14. */
  proseLines?: number;
  /** Share of the page's words in prose lines needed for a prose page. Default 0.4. */
  proseShare?: number;
  /** Most strongly cued slots a prose page may have and still count as not a form. Default 0: one captioned entry area keeps the page. */
  proseMaxCues?: number;
  /** Largest share of captioned slots a "grid" page may have. Default 0.1. */
  gridMaxCueShare?: number;
  /** Smallest share of slots captioned only by numbers or unit marks for a "grid" page. Default 0.6. An empty entry grid (blank captions) is a form. */
  gridNumericShare?: number;
  /** Fewest slots for a "grid of numbers" page (plot frames, data tables). Default 8. */
  gridMinFields?: number;
}

export type NotFormVerdict = 'prose' | 'grid' | null;

/**
 * Why a page is not a form, or null when it may be one.
 *  - 'prose': running prose dominates the page and not one slot carries a caption.
 *  - 'grid': many slots, almost none captioned, and most named only by numbers (tick labels, data cells): plot frames and number tables.
 *    A grid of blank, uncaptioned entry cells is a form, not this.
 * A page with real entry areas has captions beside them, so it is never called not-a-form here.
 */
export function notFormVerdict(words: Word[], fields: DetectedField[], opts: NotFormOptions = {}): NotFormVerdict {
  if (!fields.length) return null;
  const cues = fields.filter(hasStrongCue).length;
  const p = proseProfile(words);
  if (p.proseLines >= (opts.proseLines ?? 14) && p.proseShare >= (opts.proseShare ?? 0.4) && cues <= (opts.proseMaxCues ?? 0)) return 'prose';
  if (fields.length >= (opts.gridMinFields ?? 8) && cues <= fields.length * (opts.gridMaxCueShare ?? 0.1) && fields.filter(hasNumericLabel).length >= fields.length * (opts.gridNumericShare ?? 0.6)) return 'grid';
  return null;
}
