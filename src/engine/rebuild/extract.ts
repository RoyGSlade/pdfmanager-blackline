// Turns what was read from each page (text runs, ruled lines) and the form's
// own fields into source lines: short runs of printed text, each with the
// places to write or tick that belong to it. Pure: no DOM, no PDF parsing.
import type { FormFieldInfo } from '../../types';
import { blankLines } from '../formDoctor/formRepair';
import { groupLines, median, phrases, splitRun, type PageLayout, type Piece, type TextRun } from '../formDoctor/layout';
import { measureText } from '../formDoctor/measure';
import { kindFor, normalizeText, type FieldKind } from './model';

export interface TextItem {
  kind: 'text';
  text: string;
  x: number;
  width: number;
  confidence?: number;
}

export interface SlotItem {
  kind: 'slot';
  x: number;
  width: number;
  /** Bottom of the writing area, PDF points from the page bottom. */
  y: number;
  height: number;
  fieldName?: string;
  fieldKind: FieldKind;
  /** On the text line, on a line of its own below it, or above a caption. */
  place: 'on' | 'below' | 'above';
  from: 'widget' | 'blank' | 'rule';
}

export interface TickItem {
  kind: 'tick';
  x: number;
  width: number;
  fieldName?: string;
  /** Radio buttons: the value this button picks. */
  option?: string;
  group: 'radio' | 'checkbox' | 'printed';
  place: 'on' | 'below' | 'above';
}

export type LineItem = TextItem | SlotItem | TickItem;

export interface SourceLine {
  /** Stable id like "p2-14" (page 2, 14th line) or "p2-14b" (its second cell). */
  id: string;
  page: number;
  /** Index of the printed line on its page, top to bottom. */
  row: number;
  /** Position within the printed line when it splits into cells. */
  col: number;
  cols: number;
  /** Baseline, PDF points from the bottom of the page. */
  y: number;
  x: number;
  right: number;
  size: number;
  /** The printed words, verbatim apart from spacing. */
  text: string;
  items: LineItem[];
  /** Lowest scan-reader confidence of its words (0-100), for scans only. */
  confidence?: number;
  /** A running page header, footer or page number repeated across pages. */
  repeat?: boolean;
}

export interface ExtractResult {
  lines: SourceLine[];
  /** Marks the scan reader was too unsure of to keep (specks, smudges). */
  specks: number;
  /** Lines with words the scan reader was unsure of. */
  uncertain: number;
  /** True when places to write were inferred from blanks and lines (no form fields). */
  inferred: boolean;
}

interface Row {
  y: number;
  size: number;
  items: LineItem[];
  confidence?: number;
}

interface Placeable {
  item: SlotItem | TickItem;
  rect: { x: number; y: number; width: number; height: number };
}

const TICK_TYPES = new Set(['checkbox', 'radio']);

export function extractLines(pages: PageLayout[], fields: FormFieldInfo[] = []): ExtractResult {
  const inferred = !fields.some(field => field.type !== 'button' && (field.widgets?.length || field.rect));
  const lines: SourceLine[] = [];
  let specks = 0;
  pages.forEach((layout, pageIndex) => {
    const result = extractPage(layout, pageIndex, fields, inferred);
    specks += result.specks;
    lines.push(...result.lines);
  });
  markRepeats(lines, pages);
  const uncertain = lines.filter(line => (line.confidence ?? 100) < 60 && line.text).length;
  return { lines, specks, uncertain, inferred };
}

function extractPage(layout: PageLayout, pageIndex: number, fields: FormFieldInfo[], inferred: boolean) {
  const kept = layout.text.filter(run => (run.confidence ?? 100) >= 20 && run.text.trim());
  let specks = layout.text.length - kept.length;
  const repairPieces: { piece: Piece; y: number; size: number }[] = [];
  const typical = median(kept.map(run => run.size)) || 10;
  const rows: Row[] = groupLines(kept).map(group => {
    const runs = phrases(joinBoxHalves(group));
    const y = median(group.map(run => run.y));
    const size = median(group.map(run => run.size)) || 10;
    const items: LineItem[] = [];
    let confidence: number | undefined;
    for (const run of runs) {
      if (run.confidence !== undefined) confidence = Math.min(confidence ?? 100, run.confidence);
      for (const piece of splitRun(run, text => measureText(text, run.size))) {
        repairPieces.push({ piece, y: run.y, size: run.size });
        if (piece.kind === 'text') {
          items.push({ kind: 'text', text: piece.text, x: piece.x, width: piece.width, confidence: run.confidence });
        } else if (piece.kind === 'box') {
          items.push({ kind: 'tick', x: piece.x, width: piece.width, group: 'printed', place: 'on' });
        } else {
          // A printed blank. On a fillable form it only counts where no box covers it.
          const last = items.at(-1);
          if (last?.kind === 'slot' && piece.x - (last.x + last.width) < size * 1.5) {
            // "_______ __": one blank with a gap in it.
            last.width = piece.x + piece.width - last.x;
          } else if (piece.width >= 12) {
            items.push({
              kind: 'slot', x: piece.x, width: piece.width, y: y - 2, height: Math.max(10, size * 1.2),
              fieldKind: 'text', place: 'on', from: 'blank',
            });
          }
        }
      }
    }
    return { y, size, items, confidence };
  }).filter(row => {
    // A tiny mark on its own line ("0", "'") is a speck, not text.
    const speck = row.items.every(item => item.kind === 'text' && item.text.length <= 2) && row.size < typical * 0.6;
    if (speck) specks += row.items.length;
    return !speck;
  });

  // The form's own boxes, or lines that look like places to write.
  const placeables: Placeable[] = [];
  if (inferred) {
    const covered = rows.flatMap(row => row.items.filter(item => item.kind === 'slot')
      .map(item => ({ x: item.x, y: (item as SlotItem).y, width: item.width, height: (item as SlotItem).height })));
    for (const rect of blankLines(layout, repairPieces, covered)) {
      placeables.push({
        rect,
        item: { kind: 'slot', x: rect.x, width: rect.width, y: rect.y, height: rect.height, fieldKind: 'text', place: 'on', from: 'rule' },
      });
    }
  } else {
    for (const field of fields) {
      if (field.type === 'button') continue;
      const widgets = field.widgets?.length ? field.widgets
        : field.rect ? [{ pageIndex: field.pageIndex, rect: field.rect }] : [];
      for (const widget of widgets) {
        if (widget.pageIndex !== pageIndex) continue;
        const rect = widget.rect;
        if (TICK_TYPES.has(field.type)) {
          placeables.push({
            rect,
            item: {
              kind: 'tick', x: rect.x, width: rect.width, fieldName: field.name, place: 'on',
              group: field.type === 'radio' ? 'radio' : 'checkbox',
              option: field.type === 'radio' ? (widget as { option?: string }).option : undefined,
            },
          });
        } else {
          placeables.push({
            rect,
            item: {
              kind: 'slot', x: rect.x, width: rect.width, y: rect.y, height: rect.height, fieldName: field.name,
              fieldKind: kindFor(field.tooltip ?? '', field.name, { multiline: field.multiline, height: rect.height }),
              place: 'on', from: 'widget',
            },
          });
        }
      }
    }
  }

  // On a fillable form, a printed blank under one of its boxes is that box.
  if (!inferred) {
    const widgets = placeables.map(placeable => placeable.rect);
    for (const row of rows) {
      row.items = row.items.filter(item => item.kind !== 'slot' || item.from !== 'blank' || !widgets.some(rect =>
        overlapsX(item, rect, 0.2) && rect.y < item.y + item.height + row.size * 0.5 && rect.y + rect.height > item.y - row.size * 0.5));
    }
  }

  // Boxes that sit on a printed line join it.
  const leftovers: Placeable[] = [];
  for (const placeable of placeables) {
    const row = rowFor(rows, placeable.rect);
    if (!row) {
      leftovers.push(placeable);
      continue;
    }
    const { rect, item } = placeable;
    if (item.kind === 'tick') {
      // The printed box under a tick box, or a letter the scanner saw in it.
      row.items = row.items.filter(other => {
        if (other.kind === 'tick' && other.group === 'printed') return !overlapsX(other, rect, 0.3);
        if (other.kind === 'text' && other.text.length <= 2 && !/\p{L}{2}/u.test(other.text)) {
          const middle = other.x + other.width / 2;
          if (middle > rect.x - 2 && middle < rect.x + rect.width + 2) {
            specks += 1;
            return false;
          }
        }
        return true;
      });
    }
    row.items.push(item);
  }

  // Two or more boxes side by side on a line with no printed text (a grid
  // row, "from ____ to ____" without labels) form a line of their own.
  const lone: Placeable[] = [];
  const byBottom = [...leftovers].sort((a, b) => b.rect.y - a.rect.y || a.rect.x - b.rect.x);
  while (byBottom.length) {
    const first = byBottom.shift()!;
    const group = [first];
    for (let index = 0; index < byBottom.length;) {
      const other = byBottom[index];
      const level = Math.abs(other.rect.y - first.rect.y) <= 3 && Math.abs(other.rect.height - first.rect.height) <= 8;
      const apart = group.every(item => !overlapsX(other.rect, item.rect, 0.1));
      if (level && apart) {
        group.push(other);
        byBottom.splice(index, 1);
      } else index += 1;
    }
    // Boxes standing over captions ("Signature", "Date") belong to them instead.
    const captioned = group.every(({ rect }) => rows.some(row => {
      const gap = rect.y - (row.y + row.size * 0.8);
      return gap >= -row.size * 0.5 && gap <= Math.max(row.size * 1.4, 12) &&
        row.items.some(item => item.kind === 'text' && overlapsX(item, rect, 0.05));
    }));
    if (group.length >= 2 && !captioned) {
      rows.push({ y: first.rect.y + 3, size: typical, items: group.map(item => item.item) });
    } else lone.push(...group);
  }
  rows.sort((a, b) => b.y - a.y);

  // Split each printed line into cells: one label and its answer, or one
  // question and its options.
  const pageLines: SourceLine[] = [];
  rows.forEach((row, rowIndex) => {
    row.items.sort((a, b) => a.x - b.x);
    const cells = splitCells(tidyCell(row.items), row.size).map(tidyCell).filter(cell => {
      // Smudges the page's text layer reads as "::--" or ",,--".
      const junk = cell.every(item => item.kind === 'text' && !/[\p{L}\p{N}]/u.test(item.text));
      if (junk && cell.length) specks += cell.length;
      return cell.length && !junk;
    });
    cells.forEach((items, col) => {
      pageLines.push(makeLine(pageIndex, rowIndex, col, cells.length, row, items));
    });
  });

  // Boxes not on a printed line: a second writing line, a box above its
  // caption ("Signature"), or a box under a question.
  lone.sort((a, b) => b.rect.y + b.rect.height - (a.rect.y + a.rect.height) || a.rect.x - b.rect.x);
  for (const placeable of lone) {
    const target = attachTarget(pageLines, placeable.rect);
    if (target) {
      placeable.item.place = target.place;
      target.line.items.push(placeable.item);
    } else {
      // Nothing printed near enough to hang the box on: it still needs a home.
      const row: Row = { y: placeable.rect.y + 2, size: 10, items: [placeable.item] };
      pageLines.push(makeLine(pageIndex, rows.length + pageLines.length, 0, 1, row, row.items));
    }
  }
  return { lines: pageLines, specks };
}

function makeLine(page: number, row: number, col: number, cols: number, source: Row, items: LineItem[]): SourceLine {
  const onLine = items.filter(item => item.kind === 'text' || item.place === 'on');
  const texts = items.filter((item): item is TextItem => item.kind === 'text');
  const confidences = texts.map(item => item.confidence).filter((value): value is number => value !== undefined);
  return {
    id: `p${page + 1}-${row + 1}${cols > 1 ? String.fromCharCode(97 + Math.min(col, 25)) : ''}`,
    page,
    row,
    col,
    cols,
    y: source.y,
    x: Math.min(...onLine.map(item => item.x)),
    right: Math.max(...onLine.map(item => item.x + item.width)),
    size: source.size,
    text: texts.map(item => item.text).join(' '),
    items,
    confidence: confidences.length ? Math.min(...confidences) : undefined,
  };
}

/**
 * A tick box the text layer split in two, "YES [" and "]" a few points to the
 * right, becomes one run again ("YES [ ]") so the box is found.
 */
function joinBoxHalves(runs: TextRun[]): TextRun[] {
  const out: TextRun[] = [];
  for (const run of runs) {
    const last = out.at(-1);
    const gap = last ? run.x - (last.x + last.width) : Infinity;
    if (last && /[[(]\s*$/.test(last.text) && /^\s*[\])]/.test(run.text) && gap > -2 && gap <= Math.max(last.size, run.size) * 1.6) {
      const confidence = last.confidence === undefined && run.confidence === undefined ? undefined
        : Math.min(last.confidence ?? 100, run.confidence ?? 100);
      out[out.length - 1] = {
        ...last, text: `${last.text.trimEnd()} ${run.text.trimStart()}`, width: run.x + run.width - last.x,
        size: Math.max(last.size, run.size), ...(confidence === undefined ? {} : { confidence }),
      };
    } else {
      out.push(run);
    }
  }
  return out;
}

/** The printed line a box sits on, if any. */
function rowFor(rows: Row[], rect: { y: number; height: number }) {
  let best: Row | undefined;
  let bestMiss = Infinity;
  for (const row of rows) {
    const low = row.y - row.size * 0.25;
    const high = row.y + row.size * 0.8;
    const shared = Math.min(high, rect.y + rect.height) - Math.max(low, rect.y);
    if (shared <= 0 || shared / Math.min(rect.height || 1, high - low) < 0.45) continue;
    // A writing box sits on the baseline; a tall box starts level with its label.
    const miss = (rect.height > row.size * 2.2
      ? Math.abs(rect.y + rect.height - high)
      : Math.abs(rect.y - (row.y - row.size * 0.15))) / row.size;
    if (miss < bestMiss) {
      best = row;
      bestMiss = miss;
    }
  }
  return best;
}

function splitCells(items: LineItem[], size: number): LineItem[][] {
  const cells: LineItem[][] = [];
  let current: LineItem[] = [];
  for (const item of items) {
    const last = current.at(-1);
    if (last) {
      const gap = item.x - (last.x + last.width);
      const hasText = current.some(other => other.kind === 'text');
      const group = current.find((other): other is TickItem => other.kind === 'tick' && other.group === 'radio')?.fieldName;
      let split = false;
      if (last.kind === 'slot' && hasText && item.kind !== 'slot') split = true;
      else if (item.kind === 'text' && last.kind === 'text' && gap > Math.max(size * 2.5, 30)) split = true;
      else if (item.kind === 'text' && last.kind === 'tick' && gap > Math.max(size * 5, 60)) split = true;
      else if (item.kind === 'tick' && item.group === 'radio' && group && item.fieldName !== group) {
        // A second question on the same line: "Married? yes no  Children? yes no".
        const lastTick = current.map(other => other.kind).lastIndexOf('tick');
        const parts = optionAndRest(current.slice(lastTick + 1));
        cells.push([...current.slice(0, lastTick + 1), ...parts.option]);
        current = [...parts.rest, item];
        continue;
      }
      if (split) {
        cells.push(current);
        current = [];
      }
    }
    current.push(item);
  }
  if (current.length) cells.push(current);
  return cells.flatMap(splitTrailingText);
}

/** Splits a text item after its first `count` words, estimating positions. */
function splitWords(item: TextItem, count: number): [TextItem, TextItem] | undefined {
  const words = item.text.split(' ');
  if (words.length <= count) return undefined;
  const head = words.slice(0, count).join(' ');
  const rest = words.slice(count).join(' ');
  const scale = item.width / (measureText(item.text) || 1);
  const restX = item.x + measureText(`${head} `) * scale;
  return [
    { ...item, text: head, width: measureText(head) * scale },
    { ...item, text: rest, x: restX, width: item.x + item.width - restX },
  ];
}

/** Splits what follows a box into the option's first word and everything after it. */
function optionAndRest(after: LineItem[]): { option: LineItem[]; rest: LineItem[] } {
  const first = after[0];
  if (!first || first.kind !== 'text') return { option: [], rest: after };
  const parts = splitWords(first, 1);
  return parts ? { option: [parts[0]], rest: [parts[1], ...after.slice(1)] } : { option: [first], rest: after.slice(1) };
}

/**
 * Words after the last option that are not part of it start a cell of their
 * own: "[ ] Yes [ ] No If yes, when ____" or "[ ] no (A note that runs on...".
 */
function splitTrailingText(cell: LineItem[]): LineItem[][] {
  const lastTick = cell.map(item => item.kind).lastIndexOf('tick');
  if (lastTick < 0) return [cell];
  const after = cell.slice(lastTick + 1);
  if (!after.length || after[0].kind !== 'text') return [cell];
  // Options printed before their boxes ("YES [ ] NO [ ] Please explain."): all that follows is new.
  if (labelsBeforeBoxes(cell)) return [cell.slice(0, lastTick + 1), after];
  const { option, rest } = optionAndRest(after);
  if (!rest.length) return [cell];
  const text = rest.filter((item): item is TextItem => item.kind === 'text').map(item => item.text).join(' ');
  const count = text.split(' ').filter(Boolean).length;
  const leadsToSlot = rest.some(item => item.kind === 'slot');
  const startsNew = /^[([]/.test(text) || (/^[A-Z"\u201C]/.test(text) && count >= 3) || count >= 8;
  if (!leadsToSlot && !startsNew) return [cell];
  return [[...cell.slice(0, lastTick + 1), ...option], rest];
}

/**
 * True when each option is printed before its box ("Yes [ ] No [ ]") rather
 * than after it ("[ ] Yes [ ] No"): the box ends the line, or the words sit
 * clearly closer to the box after them than to the box before them.
 */
export function labelsBeforeBoxes(items: LineItem[]) {
  const onLine = items.filter(item => item.kind === 'text' || item.place === 'on');
  if (onLine.at(-1)?.kind === 'tick' && onLine[0]?.kind === 'text') return true;
  let before = 0;
  let after = 0;
  onLine.forEach((item, index) => {
    const prev = onLine[index - 1];
    const next = onLine[index + 1];
    if (item.kind !== 'tick' || prev?.kind !== 'text' || next?.kind !== 'text') return;
    const gapBefore = item.x - (prev.x + prev.width);
    const gapAfter = next.x - (item.x + item.width);
    if (gapAfter - gapBefore > 1.5) before += 1;
    else if (gapBefore - gapAfter > 1.5) after += 1;
  });
  return before > after;
}

/** Drops bracket marks a scanner reads around tick boxes: "] Yes ." becomes "Yes". */
function tidyCell(cell: LineItem[]): LineItem[] {
  return cell.flatMap((item, index): LineItem[] => {
    if (item.kind !== 'text') return [item];
    const before = cell[index - 1];
    const after = cell[index + 1];
    let text = item.text;
    if (before?.kind === 'tick') {
      text = text.replace(/^[[\](){}|]+\s*/, '');
      // The box's edge read as a letter and glued on: "Ino", "1yes", "Jyes".
      const word = /^[IJl1|!]([\p{L}]+)/u.exec(text);
      const option = before.option?.toLowerCase();
      if (word && (word[1].toLowerCase() === option || /^(yes|no)$/i.test(word[1]))) text = text.slice(1);
    }
    if (after?.kind === 'tick') text = text.replace(/\s*[[\](){}|]+$/, '');
    if (before?.kind === 'tick' || after?.kind === 'tick') text = text.replace(/\s+[^\p{L}\p{N}\s]{1,2}$/u, '');
    text = text.trim();
    if (!text) return [];
    return [text === item.text ? item : { ...item, text }];
  });
}

function overlapsX(item: { x: number; width: number }, rect: { x: number; width: number }, share: number) {
  const shared = Math.min(item.x + item.width, rect.x + rect.width) - Math.max(item.x, rect.x);
  return shared > Math.min(item.width, rect.width) * share;
}

function xOverlap(line: SourceLine, rect: { x: number; width: number }) {
  return Math.min(line.right, rect.x + rect.width) - Math.max(line.x, rect.x);
}

function hasWritingSlot(line: SourceLine) {
  return line.items.some(item => item.kind === 'slot' && item.place !== 'above');
}

/** Where a box that isn't on any printed line belongs. */
function attachTarget(lines: SourceLine[], rect: { x: number; y: number; width: number; height: number }):
  { line: SourceLine; place: 'below' | 'above' } | undefined {
  if (!lines.length) return undefined;
  const top = rect.y + rect.height;
  const byX = (candidates: SourceLine[]) => [...candidates].sort((a, b) => xOverlap(b, rect) - xOverlap(a, rect))[0];
  const rowsAbove = new Map<number, SourceLine[]>();
  const rowsBelow = new Map<number, SourceLine[]>();
  for (const line of lines) {
    const gapAbove = line.y - line.size * 0.3 - top;
    if (gapAbove >= -line.size * 0.6) rowsAbove.set(line.row, [...(rowsAbove.get(line.row) ?? []), line]);
    const gapBelow = rect.y - (line.y + line.size * 0.8);
    if (gapBelow >= -line.size * 0.5) rowsBelow.set(line.row, [...(rowsBelow.get(line.row) ?? []), line]);
  }
  const nearestAbove = [...rowsAbove.values()].sort((a, b) => a[0].y - b[0].y)[0];
  const nearestBelow = [...rowsBelow.values()].sort((a, b) => b[0].y - a[0].y)[0];
  const aboveGap = nearestAbove ? nearestAbove[0].y - nearestAbove[0].size * 0.3 - top : Infinity;
  const belowGap = nearestBelow ? rect.y - (nearestBelow[0].y + nearestBelow[0].size * 0.8) : Infinity;
  // Every line on the page sits level with the box (say, a tall box beside a row of
  // other boxes): there is nothing above or below it to hang it on, so it gets a line of its own.
  if (!nearestAbove && !nearestBelow) return undefined;
  const size = (nearestAbove ?? nearestBelow)![0].size;

  // 1. A second or third writing line right under another one.
  let closest: { line: SourceLine; gap: number } | undefined;
  for (const line of lines) {
    for (const item of line.items) {
      if (item.kind !== 'slot' || item.place === 'above') continue;
      const gap = item.y - top;
      const shared = Math.min(item.x + item.width, rect.x + rect.width) - Math.max(item.x, rect.x);
      if (gap >= -size * 0.5 && gap <= Math.max(size * 2.2, 20) && shared > 0 && (!closest || gap < closest.gap)) {
        closest = { line, gap };
      }
    }
  }
  if (closest) return { line: closest.line, place: 'below' };
  // 2. A box above its caption, like a signature line over "Signature".
  if (nearestBelow && belowGap <= Math.max(size * 1.4, 12)) {
    const captions = nearestBelow.filter(line => line.text && line.text.split(' ').length <= 6 &&
      !line.items.some(item => item.kind !== 'text') && xOverlap(line, rect) > 0);
    if (captions.length) return { line: byX(captions), place: 'above' };
  }
  // 3. A box under its question or label.
  if (nearestAbove && aboveGap <= Math.max(size * 2.8, 26)) return { line: byX(nearestAbove), place: 'below' };
  // 4. Whatever printed line is closest.
  if (aboveGap <= belowGap && nearestAbove) return { line: byX(nearestAbove), place: 'below' };
  if (nearestBelow) return { line: byX(nearestBelow), place: 'above' };
  return nearestAbove && { line: byX(nearestAbove), place: 'below' };
}

/**
 * Running headers, footers and page numbers that repeat on page after page.
 * The first copy stays in the form; later copies and page numbers are left out.
 */
function markRepeats(lines: SourceLine[], pages: PageLayout[]) {
  const edge = (line: SourceLine) => {
    const height = pages[line.page]?.height ?? 792;
    return line.y > height * 0.84 || line.y < height * 0.12;
  };
  const key = (line: SourceLine) => normalizeText(line.text).toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, '');
  const candidates = lines.filter(line => line.text && edge(line) && line.items.every(item => item.kind === 'text'));
  const pagesByKey = new Map<string, Set<number>>();
  for (const line of candidates) {
    const set = pagesByKey.get(key(line)) ?? new Set<number>();
    set.add(line.page);
    pagesByKey.set(key(line), set);
  }
  const needed = pages.length <= 3 ? 2 : 3;
  const kept = new Set<string>();
  // "Page 3" can sit a little lower, under a block of letterhead lines.
  for (const line of lines) {
    const height = pages[line.page]?.height ?? 792;
    if (/^page#(of#)?$/.test(key(line)) && (line.y > height * 0.75 || line.y < height * 0.15) &&
      line.items.every(item => item.kind === 'text')) line.repeat = true;
  }
  for (const line of candidates) {
    const id = key(line);
    if (/^(page)?#(of#)?$/.test(id) || /^-#-$/.test(id)) {
      line.repeat = true;
    } else if ((pagesByKey.get(id)?.size ?? 0) >= needed) {
      if (kept.has(id)) line.repeat = true;
      else kept.add(id);
    }
  }
}
