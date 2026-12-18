/**
 * Record parser for list-style blocks: entries separated by full stops (or by
 * the end of a short line), fields by commas. Shipping arrivals and departures,
 * vessels in port, market quotes, notices. The page has no printed columns, so
 * a column finder cannot see them; the structure is in the punctuation and in
 * the types of the fields (a name, a person, a place, a date, an amount).
 *
 * Off by default (`tables --records`): built on one kind of page. The detector
 * is deliberately strict so ordinary prose stays quiet: a block must repeat
 * the same entry pattern (same opener words, similar field counts) and carry
 * typed fields (dates or amounts), and its fields must read as names.
 */
import { unionBox, groupWordsIntoLines, type Box, type Line, type Word } from '../doc/model';
import { makeCell, type Cell } from '../tables/cells';
import type { Table } from '../tables/finder';
import { splitColumns, median } from '../tables/geometry';
import { fieldType, isDateHeading, isDateText, roleWord, STOPWORDS, type FieldType } from './fields';

export interface RecordOptions {
  page: number;
  pageWidth: number;
  pageHeight: number;
  /** Printed column edges [x0, x1] in points; default: found from the word gaps. */
  columns?: Array<[number, number]>;
  /** Fewest entries in a block. Default 5. */
  minEntries?: number;
}

export interface Entry {
  text: string;
  /** Date heading the entry sits under, if any. */
  group?: string;
  lines: Line[];
}

export interface BlockScore {
  entries: number;
  modalFields: number;
  avgFields: number;
  fieldConsistency: number;
  openerShare: number;
  roleShare: number;
  signatureShare: number;
  typedShare: number;
  properShare: number;
  groupDates: number;
  accepted: boolean;
  reason: string;
}

const normToken = (t: string) => t.toLowerCase().replace(/[^a-z]/g, '');
const clean = (s: string) => s.replace(/\s+/g, ' ').trim();

/** An all-capitals line is a section heading ("ARRIVALS."), tolerant of OCR slips in a few letters. */
export function isHeadingLine(text: string): boolean {
  const letters = text.replace(/[^A-Za-z]/g, '');
  if (letters.length < 3 || text.trim().split(/\s+/).length > 6) return false;
  const upper = letters.replace(/[^A-Z]/g, '').length;
  return upper / letters.length >= 0.7;
}

function joinLines(lines: Line[]): string {
  let out = '';
  for (const l of lines) {
    const t = clean(l.text);
    if (!out) out = t;
    else if (/[A-Za-z]-$/.test(out) && /^[a-z]/.test(t)) out = out.slice(0, -1) + t;
    else out += ' ' + t;
  }
  return out;
}

/** First words that start at least a fifth of the lines of a block (and at least four): entry openers such as rig abbreviations. */
function strongLineOpeners(lines: readonly Line[]): Set<string> {
  const counts = new Map<string, number>();
  for (const l of lines) {
    const k = normToken(l.text.trim().split(/\s+/)[0] ?? '');
    if (k.length >= 2 && k.length <= 6 && !STOPWORDS.has(k)) counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return new Set([...counts].filter(([, c]) => c >= 4 && c >= lines.length * 0.2).map(([k]) => k));
}

/** Splits the body lines of one block into entries. */
export function splitEntries(lines: Line[]): Entry[] {
  const body = lines.filter(l => !isDateHeading(l.text));
  if (!body.length) return [];
  const rights = body.map(l => l.box.x + l.box.w).sort((a, b) => a - b);
  const lefts = body.map(l => l.box.x);
  const right = rights[Math.floor(rights.length * 0.85)] ?? rights[rights.length - 1];
  const left = median(lefts);
  const width = Math.max(1, right - left);
  const lineOpeners = strongLineOpeners(body);
  const entries: Entry[] = [];
  let cur: Line[] = [];
  let group: string | undefined;
  let curGroup: string | undefined;
  const flush = () => {
    if (cur.length) entries.push({ text: joinLines(cur), lines: cur, ...(curGroup ? { group: curGroup } : {}) });
    cur = [];
  };
  for (const line of lines) {
    if (isDateHeading(line.text)) { flush(); group = clean(line.text).replace(/[.,;:]+$/, ''); continue; }
    // a line that starts with a word that starts many lines of this block begins a new entry, unless the line before it is plainly unfinished
    if (cur.length && lineOpeners.has(normToken(line.text.trim().split(/\s+/)[0] ?? '')) && !/[-,]$/.test(clean(cur[cur.length - 1].text))) flush();
    if (!cur.length) curGroup = group;
    cur.push(line);
    const t = clean(line.text);
    const closes = /[.;!]$/.test(t) || (!/-$/.test(t) && line.box.x + line.box.w < right - 0.2 * width);
    if (closes) flush();
  }
  flush();
  return entries;
}

/** Abbreviation fragments ("Wash.", "N. Z.", "Md.") belong to the field before them. */
function isTrailingFragment(f: string): boolean {
  const t = f.trim();
  if (!t || t.length > 8 || isDateText(t) || /\d/.test(t)) return false;
  const toks = t.split(/\s+/);
  if (toks.length === 1) return /^[A-Z][a-z]{0,5}\.$/.test(t);
  return toks.length <= 3 && toks.every(x => /^[A-Za-z]{1,2}\.?$/.test(x)) && /\./.test(t);
}

/** A bare initial or short word with no stop ("Am", "W"): a comma the OCR put where a full stop was; belongs to the field after it. */
function isLeadingFragment(f: string): boolean {
  const t = f.trim();
  return (/^[A-Za-z]{1,3}$/.test(t) && !isDateText(t)) || /\s[A-Z]$/.test(t);
}

export function splitFields(text: string): string[] {
  const t = clean(text).replace(/[.;,\s]+$/, '');
  const raw = t.split(',').map(s => s.trim()).filter(Boolean);
  const out: string[] = [];
  let carry = '';
  for (const f of raw) {
    if (out.length && !carry && isTrailingFragment(f)) { out[out.length - 1] += ', ' + f; continue; }
    const joined = carry ? `${carry}. ${f}` : f;
    carry = '';
    if (isLeadingFragment(joined) && raw.indexOf(f) < raw.length - 1) { carry = joined; continue; }
    out.push(joined);
  }
  if (carry) out.push(carry);
  return out;
}

/** Short leading words that recur across entries (rig and flag abbreviations, "WANTED", "FOR SALE"). */
export function openerTokens(entries: readonly Entry[]): Set<string> {
  const counts = new Map<string, number>();
  for (const e of entries) {
    const seen = new Set<string>();
    e.text.split(/\s+/).slice(0, 3).forEach(tok => {
      const k = normToken(tok);
      if (k.length >= 2 && k.length <= 6 && !STOPWORDS.has(k) && !seen.has(k)) { seen.add(k); counts.set(k, (counts.get(k) ?? 0) + 1); }
    });
  }
  const need = Math.max(3, Math.ceil(entries.length * 0.06));
  return new Set([...counts].filter(([, c]) => c >= need).map(([k]) => k));
}

export interface ParsedEntry {
  /** Recurring opener words at the start of the entry ("Am. ship", "Stmr."), commas inside them dropped. */
  kind: string;
  fields: string[];
}

/** Opener words first (a run of recurring short words), then the comma fields of the rest. */
export function parseEntry(text: string, openers: ReadonlySet<string>): ParsedEntry {
  const t = clean(text);
  const toks = t.split(' ');
  let k = 0;
  while (k < toks.length - 1 && k < 3 && openers.has(normToken(toks[k]))) k++;
  const kind = toks.slice(0, k).map(x => x.replace(/,+$/, '')).join(' ');
  return { kind, fields: splitFields(toks.slice(k).join(' ')) };
}

export function scoreBlock(entries: readonly Entry[], minEntries = 5): BlockScore {
  const n = entries.length;
  const blank: BlockScore = { entries: n, modalFields: 0, avgFields: 0, fieldConsistency: 0, openerShare: 0, roleShare: 0, signatureShare: 0, typedShare: 0, properShare: 0, groupDates: 0, accepted: false, reason: '' };
  if (n < minEntries) return { ...blank, reason: 'too few entries' };
  const openers0 = openerTokens(entries);
  const fields = entries.map(e => parseEntry(e.text, openers0).fields);
  const counts = fields.map(f => f.length);
  const tally = new Map<number, number>();
  counts.forEach(c => tally.set(c, (tally.get(c) ?? 0) + 1));
  const [modal, modalN] = [...tally].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0];
  const near = counts.filter(c => Math.abs(c - modal) <= 1).length;
  const avg = counts.reduce((s, c) => s + c, 0) / n;
  const openers = openers0;
  const openerShare = entries.filter(e => {
    const first = normToken(e.text.split(/\s+/)[0] ?? '');
    return openers.has(first);
  }).length / n;
  const roleShare = fields.filter(f => f.slice(1).some(x => roleWord(x))).length / n;
  const inlineDate = fields.filter(f => f.some(x => fieldType(x) === 'date')).length / n;
  const numeric = fields.filter(f => f.some(x => fieldType(x) === 'number')).length / n;
  const groups = new Set(entries.map(e => e.group).filter(Boolean)).size;
  const grouped = entries.filter(e => e.group).length / n;
  const typedShare = Math.max(inlineDate, groups >= 2 ? grouped : 0, numeric);
  const nonDate = fields.flatMap(f => f.filter(x => !['date', 'number'].includes(fieldType(x))));
  const properShare = nonDate.length ? nonDate.filter(x => /^[A-Z0-9$]/.test(x.trim().replace(/^(from|for|to|via|per|at|bound)\.?\s+/i, ''))).length / nonDate.length : 0;
  // the same sequence of field types (name, name, amount ...) in most entries is a repeated entry pattern too (market quotes, price lists)
  const sigs = fields.map(f => f.map(x => { const t = fieldType(x); return t === 'proper' || t === 'text' ? 'w' : t[0]; }).join(''));
  const sigCount = new Map<string, number>();
  sigs.forEach(g => sigCount.set(g, (sigCount.get(g) ?? 0) + 1));
  const signatureShare = Math.max(...sigCount.values()) / n;
  const score: BlockScore = { entries: n, modalFields: modal, avgFields: avg, fieldConsistency: near / n, openerShare, roleShare, signatureShare, typedShare, properShare, groupDates: groups, accepted: false, reason: '' };
  const maxLines = Math.max(...entries.map(e => e.lines.length));
  if (modalN < 2 || modal < 3) score.reason = 'fields: fewer than 3 per entry';
  else if (avg < 2.7) score.reason = 'fields: too few commas';
  else if (score.fieldConsistency < 0.7) score.reason = 'field counts vary';
  else if (maxLines > 6) score.reason = 'entries too long';
  else if (Math.max(openerShare, roleShare, signatureShare >= 0.6 ? 1 : 0) < 0.5) score.reason = 'no repeated entry pattern';
  else if (typedShare < 0.5) score.reason = 'no typed fields (dates or amounts)';
  else if (properShare < 0.5) score.reason = 'fields do not read as names';
  else { score.accepted = true; score.reason = 'ok'; }
  return score;
}

const titleCase = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function modalType(types: FieldType[]): FieldType | undefined {
  const c = new Map<FieldType, number>();
  types.filter(t => t !== 'empty').forEach(t => c.set(t, (c.get(t) ?? 0) + 1));
  const top = [...c].sort((a, b) => b[1] - a[1])[0];
  return top && top[1] >= types.filter(t => t !== 'empty').length * 0.5 ? top[0] : undefined;
}

export interface ParsedBlock {
  header: string[];
  rows: string[][];
}

/** Types the fields of accepted entries and lays them out as rows with a derived header. */
export function parseBlock(entries: readonly Entry[], pageOpeners?: ReadonlySet<string>): ParsedBlock {
  const openers = pageOpeners ?? openerTokens(entries);
  const parsed = entries.map(e => parseEntry(e.text, openers));
  const tally = new Map<number, number>();
  parsed.forEach(p => tally.set(p.fields.length, (tally.get(p.fields.length) ?? 0) + 1));
  const width = Math.min(8, [...tally].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0]);
  const useKind = parsed.filter(p => p.kind).length >= entries.length * 0.5;
  const rows = parsed.map(p => {
    const f = p.fields;
    const fit = f.length > width ? [...f.slice(0, width - 1), f.slice(width - 1).join(', ')] : [...f];
    while (fit.length < width) fit.push('');
    return useKind ? [p.kind, ...fit] : fit;
  });
  const hasGroup = entries.filter(e => e.group).length >= entries.length * 0.5 && new Set(entries.map(e => e.group)).size >= 2;
  const header: string[] = [];
  const nCols = Math.max(...rows.map(r => r.length));
  for (let c = 0; c < nCols; c++) {
    const cells = rows.map(r => r[c] ?? '');
    if (useKind && c === 0) { header.push('Kind'); continue; }
    const roles = cells.map(x => roleWord(x));
    const roleCount = new Map<string, number>();
    roles.forEach(r => r && roleCount.set(r, (roleCount.get(r) ?? 0) + 1));
    const topRole = [...roleCount].sort((a, b) => b[1] - a[1])[0];
    if (topRole && topRole[1] >= cells.filter(Boolean).length * 0.5) {
      header.push(titleCase(topRole[0]));
      rows.forEach(r => { if (roleWord(r[c] ?? '') === topRole[0]) r[c] = r[c].trim().replace(/^[A-Za-z]+\.?\s+/, ''); });
      continue;
    }
    const t = modalType(cells.map(fieldType));
    if (t === 'date') header.push('Date');
    else if (t === 'number') header.push('Number');
    else header.push(c === (useKind ? 1 : 0) ? 'Name' : `Field ${c + 1}`);
  }
  if (hasGroup) {
    header.unshift('Date');
    rows.forEach((r, i) => r.unshift(entries[i].group ?? ''));
  }
  return { header, rows };
}

function runsOf(lines: Line[]): Line[][] {
  const runs: Line[][] = [];
  let cur: Line[] = [];
  const pitch = median(lines.slice(1).map((l, i) => l.box.y - lines[i].box.y).filter(d => d > 0)) || 10;
  let prev: Line | undefined;
  for (const l of lines) {
    const gap = prev ? l.box.y - prev.box.y : 0;
    if (isHeadingLine(l.text) || (prev && gap > pitch * 2.6)) {
      if (cur.length) runs.push(cur);
      cur = [];
      if (isHeadingLine(l.text)) { prev = l; continue; }
    }
    cur.push(l);
    prev = l;
  }
  if (cur.length) runs.push(cur);
  return runs;
}

/** Finds list-style record blocks on one page and returns them as tables (flagged `records`). */
export function findRecordTables(words: readonly Word[], options: RecordOptions): Table[] {
  const usable = words.filter(w => w.text.trim().length > 0 && !/^[|\\_[\]]+$/.test(w.text.trim()));
  if (usable.length < 30) return [];
  const columns: Array<[number, number]> = options.columns?.length
    ? options.columns
    : splitColumns(usable, options.pageWidth).map(c => [c.x0, c.x1] as [number, number]);
  const accepted: Entry[][] = [];
  for (const [x0, x1] of columns.length ? columns : [[0, options.pageWidth] as [number, number]]) {
    const inside = usable.filter(w => { const cx = w.box.x + w.box.w / 2; return cx >= x0 && cx < x1; });
    if (inside.length < 20) continue;
    const lines = groupWordsIntoLines(inside);
    for (const run of runsOf(lines)) {
      const entries = splitEntries(run).filter(e => (e.text.match(/[A-Za-z]/g) ?? []).length >= 3);
      if (scoreBlock(entries, options.minEntries ?? 5).accepted) accepted.push(entries);
    }
  }
  // the same print conventions (rig and flag abbreviations) run through every list on a page: read the openers over all of them
  const pageOpeners = openerTokens(accepted.flat());
  const tables: Table[] = [];
  for (const entries of accepted) {
    const { header, rows } = parseBlock(entries, pageOpeners);
    const cols = header.length;
    const cells: Cell[][] = rows.map(r => Array.from({ length: cols }, (_, c) => makeCell(r[c] ?? '')));
    const box: Box = unionBox(entries.flatMap(e => e.lines.map(l => l.box)));
    const step = box.w / cols;
    tables.push({
      page: options.page,
      pages: [options.page],
      box,
      columnCount: cols,
      headerRows: [header],
      header,
      rows: cells,
      continued: false,
      columnEdges: Array.from({ length: cols }, (_, c) => [box.x + c * step, box.x + (c + 1) * step] as [number, number]),
      numericShare: cells.flat().filter(c => c.kind === 'number').length / Math.max(1, cells.flat().length),
      records: true,
    });
  }
  return tables.sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
}
