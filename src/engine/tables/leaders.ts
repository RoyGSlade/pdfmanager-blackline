/**
 * Leader rows: "Name ........ 1,419" lines from census tables and similar
 * listings. Each row has a label and one or more numeric values; the number of
 * value columns and the share of values that parse cleanly are reported so a
 * consumer can see column alignment problems.
 */
import { unionBox, type Box, type Word } from '../doc/model';
import { makeCell, stripLeaders, type Cell } from './cells';
import { splitColumns, typicalHeight, type Column } from './geometry';

export interface LeaderRow {
  page: number;
  /** 0-based text column on the page (listings are often two or three columns). */
  column: number;
  /** Text before the leader. */
  label: string;
  /** Values after the leader, left to right. */
  values: Cell[];
  /** Whether a dotted leader was seen on the line. */
  hadLeader: boolean;
  /** Line top in points, for ordering and checks. */
  y: number;
}

export interface LeaderParse {
  rows: LeaderRow[];
  stats: {
    rows: number;
    /** Rows with at least one value. */
    withValues: number;
    /** Most common number of values per row. */
    modalValueCount: number;
    /** Share of rows whose value count equals the modal count. */
    alignedShare: number;
    /** Share of value cells that parse as numbers (integer or decimal). */
    numericShare: number;
  };
}

const JUNK = /^[.\-_·•'`‘’“”"=,:;~*^|{}\\/!?]+$/;
/** A ditto mark as OCR reads it: quote-like glyphs, sometimes with a stray 6 or o, or a small + or * when the mark is blotted. */
const DITTO = /^[“”‘’"'¢«+*]{1,2}[6o]?$/;
const DITTO_WITH_DIGIT = /^[“”‘’"'¢«]{1,2}[6o]$/;
const NUM_TOKEN = /^[$]?[-+]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$|^[$]?[-+]?\d+(?:\.\d+)?$/;

/** Reads leader rows from pages of words. */
export function parseLeaderRows(pages: Array<{ pageNumber: number; width: number; height: number; words: Word[] }>): LeaderParse {
  const rows: LeaderRow[] = [];
  for (const page of pages) {
    const cols = mergeNumberColumns(splitColumns(page.words, page.width, { minGutter: 6, maxColumns: 3 }));
    cols.forEach((col, ci) => {
      const h = typicalHeight(col.words);
      // Leader dots often sit a few points lower than the text; keep only alphanumeric words for line building,
      // but remember which lines had dots.
      const dotsY = col.words.filter(w => JUNK.test(w.text) || /^\.+$/.test(w.text)).map(w => w.box.y + w.box.h / 2);
      // Leader dots read as tiny low-confidence "words" (eee, caen); real text is about the typical height.
      const textWords = col.words
        .filter(w => /[A-Za-z0-9]/.test(w.text) && w.box.h >= h * 0.55 && !DITTO_WITH_DIGIT.test(w.text))
        .map(cleanValueWord);
      // Ditto marks sit small and apart from the label; attach them to the nearest label line below or level with them.
      const dittos = col.words.filter(w => DITTO.test(w.text));
      const cand: Array<LeaderRow & { x: number; bottom: number; tail?: boolean }> = [];
      for (const line of groupLines(textWords, h)) {
        const words = line.words;
        // split off trailing numeric tokens
        let k = words.length;
        while (k > 0 && isValueWord(words[k - 1])) k--;
        const valueWords = words.slice(k);
        const rawLabel = stripLeaders(words.slice(0, k).map(w => w.text).join(' ')).text;
        let labelText = rawLabel.replace(/[\s.,:;·-]+$/, '').trim();
        // a single closing full stop after a bracket ("(ft.)" read as "(ft.") or one comma after a word is part of the label, not leader residue
        const closed = rawLabel.trimEnd();
        if ((/\)\.$/.test(closed) || /[A-Za-z],$/.test(closed)) && !/[.,]\s*[.,]$/.test(closed)) labelText = closed;
        labelText = labelText.replace(/[’‘]/g, "'").replace(/^[“”‘’'"¢«]+\s*(?=[A-Za-z])/, '" ');
        if (!labelText || /^\d+$/.test(labelText)) continue;
        const cy = line.box.y + line.box.h / 2;
        const hadLeader = dotsY.some(y => Math.abs(y - cy) < h * 0.9) || /\.{2,}|(?:\s\.){2,}/.test(words.map(w => w.text).join(' '));
        const hasValue = valueWords.length > 0;
        const tail = !hasValue && !hadLeader && /^[a-z]/.test(labelText);
        if (!hasValue && !hadLeader && !tail) continue;
        const first = words[0];
        const lastLabel = words[k - 1] ?? first;
        const firstValue = valueWords[0];
        // Ditto marks level with the line: those before the label repeat the words above it, those after it
        // (before the figures) stand for more repeated words ("Narrow " "").
        const lineDittos = dittos
          .filter(d => Math.abs(d.box.y + d.box.h / 2 - cy) < h * 1.1)
          .sort((a, b) => a.box.x - b.box.x);
        const lead = lineDittos.filter(d => d.box.x + d.box.w < first.box.x + 1 && first.box.x - d.box.x < h * 7);
        const trail = lineDittos.filter(d => d.box.x > lastLabel.box.x + lastLabel.box.w && (!firstValue || d.box.x + d.box.w <= firstValue.box.x) && d.box.x - (lastLabel.box.x + lastLabel.box.w) < h * 8);
        const leadMarks = labelText.startsWith('"') ? 0 : lead.length;
        if (leadMarks) labelText = `${Array.from({ length: Math.min(3, leadMarks) }, () => '"').join(' ')} ${labelText}`;
        if (trail.length) labelText = `${labelText} ${Array.from({ length: Math.min(3, trail.length) }, () => '"').join(' ')}`;
        cand.push({
          page: page.pageNumber,
          column: ci,
          label: labelText,
          values: joinDollarCents(valueWords.map(w => makeCell(w.text.replace(/[.,;]+$/, ''), true))),
          hadLeader,
          y: Math.round(line.box.y * 10) / 10,
          x: first.box.x,
          bottom: line.box.y + line.box.h,
          ...(tail ? { tail: true } : {}),
        });
      }
      // Wrapped labels: a line without values just under a valued line and indented from it is the tail of that label;
      // a lowercase, indented valued line under a line without values is the tail of that one.
      const merged: typeof cand = [];
      for (const r of cand) {
        const prev = merged[merged.length - 1];
        const near = prev !== undefined && r.y - prev.bottom < h * 1.2;
        if (prev && near && !r.values.length && prev.values.length && r.x > prev.x + h * 2 && /^[a-z]/.test(r.label)) {
          prev.label = `${prev.label} ${r.label}`;
          prev.bottom = r.bottom;
        } else if (prev && near && r.values.length && !prev.values.length && /^[a-z]/.test(r.label) && r.x >= prev.x) {
          prev.label = `${prev.label} ${r.label}`;
          prev.values = r.values;
          prev.hadLeader = prev.hadLeader || r.hadLeader;
          prev.bottom = r.bottom;
        } else merged.push(r);
      }
      // a lowercase line kept only as a possible label tail is dropped when nothing took it
      for (const { x: _x, bottom: _b, tail, ...row } of merged) if (!tail) rows.push(row);
    });
  }
  const withValues = rows.filter(r => r.values.length > 0);
  const counts = new Map<number, number>();
  for (const r of withValues) counts.set(r.values.length, (counts.get(r.values.length) ?? 0) + 1);
  const modal = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? 0;
  const cells = withValues.flatMap(r => r.values);
  return {
    rows,
    stats: {
      rows: rows.length,
      withValues: withValues.length,
      modalValueCount: modal,
      alignedShare: withValues.length ? round(withValues.filter(r => r.values.length === modal).length / withValues.length) : 0,
      numericShare: cells.length ? round(cells.filter(c => c.kind === 'number').length / cells.length) : 0,
    },
  };
}

/** "$28" + "20" (dollars and superscript cents) read as two values is one amount. */
function joinDollarCents(cells: Cell[]): Cell[] {
  const out: Cell[] = [];
  for (const c of cells) {
    const prev = out[out.length - 1];
    if (prev && /^\$\d{1,3}$/.test(prev.text) && /^\d{2}$/.test(c.text)) out[out.length - 1] = makeCell(`${prev.text} ${c.text}`, true);
    else out.push(c);
  }
  return out;
}

/** Strips OCR junk glued to the front of a number ("«178,271"). */
export function cleanValueWord(w: Word): Word {
  const m = /^[^\w$]+(\$?\d[\d,.]*)$/.exec(w.text);
  return m ? { ...w, text: m[1] } : w;
}

/** Lines by vertical centre, tolerant of the offsets leader junk puts into OCR boxes. */
export function groupLines(words: Word[], h: number): Array<{ words: Word[]; box: Box }> {
  const sorted = [...words].sort((a, b) => a.box.y + a.box.h / 2 - (b.box.y + b.box.h / 2) || a.box.x - b.box.x);
  const groups: Array<{ cy: number; words: Word[] }> = [];
  for (const w of sorted) {
    const cy = w.box.y + w.box.h / 2;
    const g = groups.length ? groups[groups.length - 1] : undefined;
    if (g && Math.abs(g.cy - cy) <= h * 0.75) {
      g.words.push(w);
      g.cy = g.words.reduce((s, x) => s + x.box.y + x.box.h / 2, 0) / g.words.length;
    } else groups.push({ cy, words: [w] });
  }
  return groups.map(g => {
    const ws = g.words.sort((a, b) => a.box.x - b.box.x);
    return { words: ws, box: unionBox(ws.map(w => w.box)) };
  });
}

/** A text column that holds mostly numbers is the value side of the column before it (the gap is the leader), not a column of its own. */
export function mergeNumberColumns(cols: Column[]): Column[] {
  const out: Column[] = [];
  for (const c of cols) {
    const real = c.words.filter(w => /[A-Za-z0-9]/.test(w.text));
    const numeric = real.filter(w => /\d/.test(w.text) && !/[A-Za-z]{2,}/.test(w.text)).length;
    const prev = out[out.length - 1];
    if (prev && real.length && numeric / real.length >= 0.6) {
      prev.words = [...prev.words, ...c.words];
      prev.x1 = c.x1;
    } else out.push({ ...c, words: [...c.words] });
  }
  return out;
}

export function isValueWord(w: Word): boolean {
  const t = w.text.replace(/[.,;]+$/, '');
  return NUM_TOKEN.test(t) || /^[0-9OlIS][0-9OlIS,]{1,}$/.test(t) && /\d/.test(t);
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}
