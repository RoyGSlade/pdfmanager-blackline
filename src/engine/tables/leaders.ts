/**
 * Leader rows: "Name ........ 1,419" lines from census tables and similar
 * listings. Each row has a label and one or more numeric values; the number of
 * value columns and the share of values that parse cleanly are reported so a
 * consumer can see column alignment problems.
 */
import { groupWordsIntoLines, type Word } from '../doc/model';
import { makeCell, stripLeaders, type Cell } from './cells';
import { splitColumns, typicalHeight } from './geometry';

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
const NUM_TOKEN = /^[$]?[-+]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$|^[$]?[-+]?\d+(?:\.\d+)?$/;

/** Reads leader rows from pages of words. */
export function parseLeaderRows(pages: Array<{ pageNumber: number; width: number; height: number; words: Word[] }>): LeaderParse {
  const rows: LeaderRow[] = [];
  for (const page of pages) {
    const cols = splitColumns(page.words, page.width, { minGutter: 6, maxColumns: 3 });
    cols.forEach((col, ci) => {
      const h = typicalHeight(col.words);
      // Leader dots often sit a few points lower than the text; keep only alphanumeric words for line building,
      // but remember which lines had dots.
      const dotsY = col.words.filter(w => JUNK.test(w.text) || /^\.+$/.test(w.text)).map(w => w.box.y + w.box.h / 2);
      const textWords = col.words.filter(w => /[A-Za-z0-9]/.test(w.text));
      for (const line of groupWordsIntoLines(textWords)) {
        const words = line.words;
        // split off trailing numeric tokens
        let k = words.length;
        while (k > 0 && isValueWord(words[k - 1])) k--;
        const valueWords = words.slice(k);
        const labelText = stripLeaders(words.slice(0, k).map(w => w.text).join(' ')).text.replace(/[\s.,:;·-]+$/, '').trim();
        if (!labelText || /^\d+$/.test(labelText)) continue;
        const cy = line.box.y + line.box.h / 2;
        const hadLeader = dotsY.some(y => Math.abs(y - cy) < h * 0.9) || /\.{2,}|(?:\s\.){2,}/.test(words.map(w => w.text).join(' '));
        if (!valueWords.length && !hadLeader) continue;
        rows.push({
          page: page.pageNumber,
          column: ci,
          label: labelText,
          values: valueWords.map(w => makeCell(w.text.replace(/[.,;]+$/, ''), true)),
          hadLeader,
          y: Math.round(line.box.y * 10) / 10,
        });
      }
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

function isValueWord(w: Word): boolean {
  const t = w.text.replace(/[.,;]+$/, '');
  return NUM_TOKEN.test(t) || /^[0-9OlIS][0-9OlIS,]{1,}$/.test(t) && /\d/.test(t);
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}
