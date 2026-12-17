/**
 * Form schema: numbered line to label pairs from forms such as the IRS 1040
 * schedules ("1a", "2b", "8z" ... with their text), plus part headings. Reads
 * the words of born-digital form pages (or OCR words); dotted leaders and the
 * right-hand box numbers are removed from labels.
 */
import { groupWordsIntoLines, type Line, type Word } from '../doc/model';
import { median } from '../tables/geometry';

export interface FormPage {
  pageNumber: number;
  width: number;
  height: number;
  words: Word[];
}

export interface FormField {
  /** Line number as printed on the left: "1", "2a", "8z". */
  line: string;
  /** Label text, leaders and box numbers removed. */
  label: string;
  /** Part heading the line sits under, e.g. "Part I". */
  part?: string;
  /** 1-based PDF page. */
  page: number;
  /** Number printed in the right-hand amount box when it differs from the line ("2a" under line 2), else absent. */
  boxRef?: string;
  /** True when the line has an amount/entry box (a right-hand box number was found). */
  hasEntryBox: boolean;
}

export interface FormSchema {
  /** Form name from the first page, e.g. "SCHEDULE 1 (Form 1040)". */
  title: string;
  fields: FormField[];
  parts: Array<{ part: string; title: string; page: number }>;
}

const LEADER = /^[.·•_…]+$/;
const LINE_NO = /^\d{1,2}[a-z]?$/;

interface Row {
  line: Line;
  words: Word[];
}

function isLeaderWord(w: Word): boolean {
  return LEADER.test(w.text);
}

/** Reads one page into numbered fields. */
function readPage(page: FormPage, part: { current?: string }, parts: FormSchema['parts']): FormField[] {
  const lines = groupWordsIntoLines(page.words);
  // Left margin of the numbered lines: the most common left edge of lines starting with a small number.
  const lefts = lines.filter(l => LINE_NO.test(l.words[0]?.text ?? '') && !/^\d{4}$/.test(l.words[0].text)).map(l => l.words[0].box.x);
  if (!lefts.length) return [];
  const margin = median(lefts.filter(x => x < page.width * 0.35)) || Math.min(...lefts);
  const rows: Row[] = lines.map(line => ({ line, words: line.words }));
  const out: FormField[] = [];
  let cur: FormField | undefined;
  let curLabelX = 0;
  let curBottom = 0;
  const h = median(lines.map(l => l.box.h)) || 8;

  const finish = () => {
    if (cur) {
      cur.label = cur.label.replace(/\s{2,}/g, ' ').replace(/[\s.:;,-]+$/, '').trim();
      if (cur.label) out.push(cur);
    }
    cur = undefined;
  };

  for (const { line, words } of rows) {
    const text = words.map(w => w.text).join(' ');
    const partM = /^Part\s+([IVX]+)\b\s*(.*)$/.exec(text);
    if (partM && line.words[0].box.x < margin + 40) {
      finish();
      part.current = `Part ${partM[1]}`;
      parts.push({ part: part.current, title: partM[2].replace(/(?:\s*[.·]\s*)+$/, '').trim(), page: page.pageNumber });
      continue;
    }
    const first = words[0];
    const startsLine = LINE_NO.test(first.text) && first.box.x <= margin + 12 && first.box.x >= margin - 25;
    let consumed = 0;
    let key = '';
    if (startsLine) {
      key = first.text;
      consumed = 1;
      const second = words[1];
      // "2 a Alimony": the sub-letter is its own small word right after the number
      if (second && /^[a-z]$/.test(second.text) && second.box.x - (first.box.x + first.box.w) < 12 && words[2]) {
        key += second.text;
        consumed = 2;
      } else if (/^\d+$/.test(first.text) === false && !/^\d{1,2}[a-z]$/.test(first.text)) {
        // not a line number
        key = '';
      }
      // reject things like a stray year ("2026") or a page number in the footer
      if (key && (line.box.y > page.height * 0.94 || /^(?:19|20)\d\d$/.test(first.text))) key = '';
    }
    if (key) {
      finish();
      // label: every word after the key except leader dots; a right-hand box number ends the line
      let rest = words.slice(consumed).filter(w => !isLeaderWord(w));
      let boxRef: string | undefined;
      const hadLeader = words.slice(consumed).some(isLeaderWord);
      // sign brackets "( )" printed beside the amount box
      while (rest.length && /^[()]$/.test(rest[rest.length - 1].text) && rest[rest.length - 1].box.x > page.width * 0.55) rest = rest.slice(0, -1);
      const last = rest[rest.length - 1];
      if (last && LINE_NO.test(last.text) && last.box.x > page.width * 0.4 && rest.length > 1 && (hadLeader || last.box.x > page.width * 0.55)) {
        boxRef = last.text;
        rest = rest.slice(0, -1);
      }
      const labelWords = rest;
      cur = { line: key, label: labelWords.map(w => w.text).join(' '), part: part.current, page: page.pageNumber, boxRef, hasEntryBox: boxRef !== undefined };
      curLabelX = words[consumed]?.box.x ?? margin + 20;
      curBottom = line.box.y + line.box.h;
      continue;
    }
    // continuation of the current label: starts near the label's left edge, close below
    if (cur) {
      const gap = line.box.y - curBottom;
      const x = first.box.x;
      const textWords = words.filter(w => !isLeaderWord(w));
      const trailingBox = (() => {
        const l = textWords[textWords.length - 1];
        return l && LINE_NO.test(l.text) && l.box.x > page.width * 0.45 && words.some(isLeaderWord) ? l : undefined;
      })();
      const labelPart = textWords.filter(w => w !== trailingBox).filter(w => w.box.x < page.width * 0.78 || !isNumericOnly(w.text));
      if (gap < h * 1.1 && x >= curLabelX - 6 && x <= curLabelX + 60 && !/^Part\s+[IVX]+/.test(text) && labelPart.length) {
        cur.label += ' ' + labelPart.map(w => w.text).join(' ');
        if (trailingBox) { cur.boxRef = trailingBox.text; cur.hasEntryBox = true; }
        curBottom = line.box.y + line.box.h;
        continue;
      }
      if (trailingBox && !cur.boxRef && gap < h * 1.1 && x >= curLabelX - 6) {
        cur.boxRef = trailingBox.text;
        cur.hasEntryBox = true;
        curBottom = line.box.y + line.box.h;
        continue;
      }
      finish();
    }
  }
  finish();
  return out;
}

function isNumericOnly(t: string): boolean {
  return /^[\d.,$()-]+$/.test(t);
}

/** Builds the line to label schema for a form. */
export function buildFormSchema(pages: FormPage[]): FormSchema {
  const sorted = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  const parts: FormSchema['parts'] = [];
  const part: { current?: string } = {};
  const fields: FormField[] = [];
  for (const p of sorted) fields.push(...readPage(p, part, parts));
  return { title: formTitle(sorted[0]), fields, parts };
}

function formTitle(page: FormPage | undefined): string {
  if (!page) return '';
  const lines = groupWordsIntoLines(page.words).slice(0, 8);
  const sched = lines.find(l => /^(?:SCHEDULE|Form)\b/i.test(l.words.map(w => w.text).join(' ')));
  if (!sched) return '';
  const t = sched.words.filter(w => w.box.x < page.width * 0.7).map(w => w.text).join(' ');
  const i = lines.indexOf(sched);
  const next = lines[i + 1] ? lines[i + 1].words.filter(w => w.box.x < page.width * 0.3).map(w => w.text).join(' ') : '';
  return (t + (/^\(Form/i.test(next) ? ' ' + next : '')).replace(/\s+/g, ' ').trim();
}
