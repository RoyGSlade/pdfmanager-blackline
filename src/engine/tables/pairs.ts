/**
 * Label -> value lists: contents lists with dotted leaders, typewritten
 * "name  value" blocks, and month-style grids that print the same two-column
 * list in several panels side by side. Each run of such lines becomes a
 * two-column table (panels are stacked in reading order).
 *
 * Unlike the gap-based finder this does not need a clear column gap: the
 * value is whatever number (or "Month day" date) ends a label, and a run is
 * believed when the values line up or when several panels repeat on a line.
 */
import { unionBox, type Box, type Word } from '../doc/model';
import { makeCell, stripLeaders, type Cell } from './cells';
import { typicalHeight } from './geometry';
import { cleanValueWord, groupLines, isValueWord } from './leaders';
import type { Table } from './finder';

const MONTHS = /^(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?$/;
const FOOTNOTE = /^(\d[\d,.]*)[*†‡]+$/;

const CONNECTOR_END = /(?:\b(?:to|of|and|the|for|in|from|by|or|on|at|with|a)|[,-])$/;

interface Panel {
  label: string;
  value?: string;
  x0: number;
  x1: number;
  words: Word[];
}

interface PairLine {
  panels: Panel[];
  box: Box;
  y: number;
}

/** Splits trailing value words off a run of words: one number, a footnoted number, or "Month day". */
function takeValue(words: Word[]): { value?: string; rest: Word[] } {
  const n = words.length;
  if (n >= 2 && MONTHS.test(words[n - 2].text) && /^\d{1,2}[.,]?$/.test(words[n - 1].text) && Number(words[n - 1].text.replace(/\D/g, '')) <= 31) {
    return { value: `${words[n - 2].text.replace(/\.$/, '')} ${words[n - 1].text.replace(/[.,]$/, '')}`, rest: words.slice(0, n - 2) };
  }
  if (n >= 1) {
    const last = words[n - 1];
    const t = last.text.replace(/[.,;]+$/, '');
    if (isValueWord(last) || FOOTNOTE.test(t)) return { value: t, rest: words.slice(0, n - 1) };
  }
  return { rest: words };
}

function cleanLabel(all: Word[]): string {
  // Leader remains read as short low-confidence words at the end of a label.
  let words = all.map(w => (/[_]$/.test(w.text) ? { ...w, text: w.text.replace(/_+$/, '') } : w));
  while (words.length > 1) {
    const w = words[words.length - 1];
    const core = w.text.replace(/[^A-Za-z0-9]/g, '').length;
    if ((w.confidence < 40 && (core <= 4 || (core <= 6 && /[^A-Za-z0-9.,]/.test(w.text)))) || (w.confidence < 60 && core <= 3) || core === 0) words = words.slice(0, -1);
    else break;
  }
  const text = stripLeaders(words.map(w => w.text).join(' ')).text.replace(/[\s.,:;·_-]+$/, '').trim();
  return text
    .replace(/^\(?\d{1,2}[).]\s+(?=[A-Za-z(])/, '')
    .replace(/[’‘]/g, "'")
    .replace(/\}/g, ')').replace(/\{/g, '(') // a brace read for a parenthesis
    .replace(/\)(?=[A-Za-z])/g, ') ');
}

/**
 * Value-only panels glue together: a label-less value followed by another value is the tail of a label
 * ("... to" / "March 28   23"), and a label-less value after a label with no value of its own is that label's value.
 */
function collapsePanels(panels: Panel[]): Panel[] {
  const out: Panel[] = [];
  for (const p of panels) {
    const prev = out[out.length - 1];
    if (prev && !p.label && p.value !== undefined && prev.value === undefined) {
      prev.value = p.value; prev.x1 = p.x1; prev.words = [...prev.words, ...p.words];
    } else if (prev && prev.label && prev.value !== undefined && !p.label && p.value !== undefined && (CONNECTOR_END.test(prev.label) || (MONTHS.test(prev.label.split(' ').pop() ?? '') && /^\d{1,2}$/.test(prev.value)) || /^(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.? \d{1,2}$/.test(prev.value))) {
      // "to April 1   39": the first value is the end of a wrapped label, the second one is the row's value
      out[out.length - 1] = { label: `${prev.label} ${prev.value}`, value: p.value, x0: prev.x0, x1: p.x1, words: [...prev.words, ...p.words] };
    } else if (prev && !prev.label && prev.value !== undefined && p.value !== undefined) {
      out[out.length - 1] = { label: p.label ? `${prev.value} ${p.label}` : prev.value, value: p.value, x0: prev.x0, x1: p.x1, words: [...prev.words, ...p.words] };
    } else out.push({ ...p });
  }
  return out;
}

function toLines(words: Word[]): PairLine[] {
  const h = typicalHeight(words);
  const kept = words
    .filter(w => /[A-Za-z0-9]/.test(w.text) && w.box.h >= h * 0.55)
    .map(cleanValueWord);
  const out: PairLine[] = [];
  for (const line of groupLines(kept, h)) {
    // Panels: runs of words, cut at gaps of four text heights or more.
    const runs: Word[][] = [];
    let cur: Word[] = [];
    for (const w of line.words) {
      const prev = cur[cur.length - 1];
      if (prev && w.box.x - (prev.box.x + prev.box.w) >= h * 4) { runs.push(cur); cur = []; }
      cur.push(w);
    }
    if (cur.length) runs.push(cur);
    const panels: Panel[] = runs.map(r => {
      const { value, rest } = takeValue(r);
      const first = r[0], last = r[r.length - 1];
      return { label: cleanLabel(rest), ...(value !== undefined ? { value } : {}), x0: first.box.x, x1: last.box.x + last.box.w, words: r };
    });
    let kept = collapsePanels(panels);
    // Stamps and margin marks to the right of the values ("LIBRARY", "RECEIVED") are not panels of their own.
    const lastValued = kept.reduce((m, p, i) => (p.value !== undefined ? i : m), -1);
    if (lastValued >= 0 && lastValued < kept.length - 1 && kept.slice(lastValued + 1).every(p => p.value === undefined && p.words.length <= 2)) kept = kept.slice(0, lastValued + 1);
    if (lastValued < 0 && kept.length > 1 && kept[0].words.length > 2) kept = [kept[0], ...kept.slice(1).filter(p => p.words.length > 2)];
    out.push({ panels: kept, box: line.box, y: line.box.y });
  }
  return out;
}

/** Finds label -> value tables on one page. */
export function findPairTables(words: readonly Word[], options: { page: number; pageWidth: number; pageHeight: number }): Table[] {
  const real = words.filter(w => /[A-Za-z0-9]/.test(w.text));
  if (real.length < 12) return [];
  const h = typicalHeight(real);
  const lines = toLines([...words]);
  // Normal line pitch on this page; a bigger step is a blank line, which ends a list.
  const steps = lines.slice(1).map((l, n) => l.y - lines[n].y).filter(d => d > 0 && d < h * 3).sort((a, b) => a - b);
  const pitch = steps.length ? steps[Math.floor(steps.length / 2)] : h * 1.5;
  const maxStep = pitch * 1.6;
  const tables: Table[] = [];
  let i = 0;
  while (i < lines.length) {
    const k = lines[i].panels.length;
    const valued = (l: PairLine) => l.panels.length === k && l.panels.every(p => p.value !== undefined && p.label);
    if (!valued(lines[i])) { i++; continue; }
    // Grow the run: same panel count, regular spacing; label-only lines directly between valued ones are wrapped labels.
    let end = i;
    let j = i + 1;
    while (j < lines.length) {
      const gap = lines[j].box.y - (lines[end].box.y + lines[end].box.h);
      if (lines[j].y - lines[j - 1].y > maxStep) break;
      if (valued(lines[j])) { end = j; j++; continue; }
      // a wrapped label: one panel without a value (or a valued line after one) close below
      if (k === 1) {
        // up to three label-only lines (headings, wrapped label heads) before the next valued line
        let m = j;
        while (m < lines.length && m - j < 3 && lines[m].panels.length === 1 && lines[m].panels[0].value === undefined && lines[m].y - lines[m - 1].y <= maxStep) m++;
        if (m > j && m < lines.length && valued(lines[m]) && lines[m].y - lines[m - 1].y <= maxStep) { end = m; j = m + 1; continue; }
      }
      if (k === 1 && lines[j].panels.length === 1 && lines[j].panels[0].value === undefined && /^[a-z]/.test(lines[j].panels[0].label) && gap <= h * 1.2) { end = j; j++; continue; }
      break;
    }
    const run = lines.slice(i, end + 1);
    const t = buildPairTable(run, k, h, options);
    if (t) { tables.push(t); i = end + 1; } else i++;
  }
  return tables;
}

function buildPairTable(run: PairLine[], k: number, h: number, options: { page: number }): Table | undefined {
  const valuedLines = run.filter(l => l.panels.length === k && l.panels.every(p => p.value !== undefined));
  if (k === 1) {
    if (valuedLines.length < 3) return undefined;
    // Believed when the values line up on the right (leader lists, typed columns).
    // Dates ("October 5") end wherever the sentence ends; the numbers carry the column, so they decide when there are two or more.
    const numberLines = valuedLines.filter(l => !MONTHS.test(l.panels[0].value!.split(' ')[0]));
    const ends = (numberLines.length >= 2 ? numberLines : valuedLines).map(l => l.panels[0].x1);
    const tol = h * 1.5;
    const best = Math.max(...ends.map(e => ends.filter(f => Math.abs(f - e) <= tol).length));
    if (best / ends.length < 0.6) return undefined;
    // and the labels are short list entries, not sentences
    const labelLens = valuedLines.map(l => l.panels[0].label.length);
    if (labelLens.reduce((s, v) => s + v, 0) / labelLens.length > 60) return undefined;
  } else {
    if (k > 4 || valuedLines.length < 2) return undefined;
    // each panel's labels start at the same x on every line
    for (let c = 0; c < k; c++) {
      const xs = valuedLines.map(l => l.panels[c].x0);
      if (Math.max(...xs) - Math.min(...xs) > h * 2) return undefined;
    }
  }
  // Rows: label-only lines are folded into labels (wrapped) by the run builder; rebuild per line here.
  const rows: Array<{ label: string; value: string }> = [];
  const panels: Array<Array<{ label: string; value: string }>> = Array.from({ length: k }, () => []);
  let pending = '';
  for (const l of run) {
    if (l.panels.length === k && l.panels.every(p => p.value !== undefined)) {
      l.panels.forEach((p, c) => {
        const joins = c === 0 && pending !== '' && (/^[a-z]/.test(p.label) || CONNECTOR_END.test(pending));
        const label = joins ? `${pending} ${p.label}` : p.label;
        panels[c].push({ label, value: p.value! });
      });
      pending = '';
    } else if (k === 1 && l.panels.length === 1) {
      // Label tail ("kernels") joins the previous row; a label head ("... to") waits for its value line.
      const text = l.panels[0].label;
      const prev = panels[0][panels[0].length - 1];
      if (/^[a-z]/.test(text) && prev && !pending) prev.label = `${prev.label} ${text}`;
      else pending = text;
    }
  }
  panels.forEach(p => rows.push(...p));
  if (rows.length < 3 && !(k > 1 && rows.length >= 4)) return undefined;
  const cells: Cell[][] = rows.map(r => [makeCell(r.label), makeCell(r.value, true)]);
  const box = unionBox(run.map(l => l.box));
  const numeric = cells.filter(r => r[1].kind !== 'text').length / cells.length;
  return {
    page: options.page,
    pages: [options.page],
    box,
    columnCount: 2,
    headerRows: [],
    header: ['', ''],
    rows: cells,
    continued: false,
    columnEdges: [[box.x, box.x + box.w * 0.7], [box.x + box.w * 0.7, box.x + box.w]],
    numericShare: Math.round(numeric * 1000) / 1000,
  };
}


