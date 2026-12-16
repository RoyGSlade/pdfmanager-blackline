// Finds the printed words around each form box (its label, the caption under
// it, the question beside a tick box, the section heading above it) so the
// mapper can read forms whose boxes are called "Text12". Pure: works on the
// page's text runs from extractTextRuns.
import type { FormFieldInfo } from '../../types';
import type { TextRun } from '../formDoctor/layout';
import { groupLines, phrases } from '../formDoctor/layout';
import { layoutPieces, textLeftOf, textRightOf } from '../formDoctor/formRepair';
import { looksLikeHeading } from './rules';
import type { MapperField, Rect } from './mapper';

type Pieces = ReturnType<typeof layoutPieces>;

interface Line {
  y: number;
  size: number;
  text: string;
  /** Has a fill-in blank or a "[ ]": it is an answer row, not part of a question. */
  answer: boolean;
}

interface PageText {
  pieces: Pieces;
  lines: Line[];
  headings: { y: number; text: string }[];
}

function readPage(runs: TextRun[]): PageText {
  const pieces = layoutPieces({ width: 0, height: 0, text: runs, rules: [] });
  const lines = groupLines(runs).map(line => {
    const text = phrases(line).map(run => run.text).join(' ').replace(/\s+/g, ' ').trim();
    return { y: line[0].y, size: Math.max(...line.map(run => run.size)), text, answer: /_{2,}|\[|\]/.test(text) };
  });
  const headings = lines.filter(line => looksLikeHeading(line.text)).map(line => ({ y: line.y, text: line.text }));
  return { pieces, lines, headings };
}

/**
 * A question often wraps over several lines with the answer boxes on a row of
 * their own: gathers the lines just above the box, up to the previous answer row.
 */
function paragraphAbove(lines: Line[], rect: Rect) {
  const top = rect.y + rect.height;
  const above = lines.filter(line => line.y > rect.y + rect.height * 0.5).sort((a, b) => a.y - b.y);
  const out: string[] = [];
  let last: Line | null = null;
  for (const line of above) {
    const gap = last ? line.y - last.y : line.y - top;
    if (gap > (last ? Math.max(14, line.size * 1.8) : 18)) break;
    if (line.answer) break;
    out.unshift(line.text);
    last = line;
    if (out.length >= 5) break;
  }
  return out.join(' ');
}

function questionFor(text: PageText, rect: Rect) {
  const left = tidy(textLeftOf(text.pieces, rect));
  if (/\?\s*$/.test(left) && left.length > 12) return left;
  return tidy([paragraphAbove(text.lines, rect), left].filter(Boolean).join(' '));
}

/** All the printed words on the nearest line just under a box, within its width. */
function captionBelow(pieces: Pieces, rect: Rect) {
  const under = pieces.filter(item => item.piece.kind === 'text' && item.y < rect.y - 1 && rect.y - item.y < 14 &&
    item.piece.x + item.piece.width > rect.x - 4 && item.piece.x < rect.x + rect.width + 4);
  if (!under.length) return '';
  const top = Math.max(...under.map(item => item.y));
  return under
    .filter(item => Math.abs(item.y - top) < 2.5)
    .sort((a, b) => a.piece.x - b.piece.x)
    .map(item => item.piece.kind === 'text' ? item.piece.text : '')
    .join(' ')
    .trim();
}

/**
 * The printed words left of a box, but not past another box on the same row:
 * in "Position [____] Reason for leaving [____]", "Position" belongs to the
 * first box even when the second box's own words sit on another line.
 */
function labelLeftOf(pieces: Pieces, rect: Rect, others: Rect[]) {
  const middle = rect.y + rect.height / 2;
  const floor = Math.max(-Infinity, ...others
    .filter(other => other !== rect && other.x + other.width <= rect.x + 2 &&
      Math.abs(other.y + other.height / 2 - middle) < Math.max(rect.height, other.height) * 0.6)
    .map(other => other.x + other.width));
  return textLeftOf(Number.isFinite(floor) ? pieces.filter(item => item.piece.x + item.piece.width / 2 >= floor) : pieces, rect);
}

function tidy(text: string) {
  const out = text.replace(/\s+/g, ' ').replace(/^[^\p{L}\p{N}(]+/u, '').replace(/[\s:.,_[(-]+$/u, '').trim();
  return out.length > 400 ? `${out.slice(0, 397)}...` : out;
}

/**
 * Turns the inspector's fields into mapper fields, reading labels from the
 * page text when there is any. `runsByPage` holds only pages that were read;
 * scans without text simply get no labels.
 */
export function describeFields(
  fields: FormFieldInfo[],
  runsByPage: Map<number, TextRun[]>,
  values: Record<string, string | boolean> = {},
): MapperField[] {
  const pages = new Map<number, PageText>();
  const page = (index: number) => {
    if (!pages.has(index)) pages.set(index, readPage(runsByPage.get(index) ?? []));
    return pages.get(index)!;
  };
  // Headings in reading order across pages: the last one above a box is its section.
  const headingFor = (index: number, rect: Rect) => {
    const top = rect.y + rect.height * 0.5;
    const same = page(index).headings.filter(heading => heading.y > top).sort((a, b) => a.y - b.y)[0];
    if (same) return same.text;
    for (let previous = index - 1; previous >= 0; previous -= 1) {
      if (!runsByPage.has(previous)) continue;
      const last = [...page(previous).headings].sort((a, b) => a.y - b.y)[0];
      if (last) return last.text;
    }
    return undefined;
  };

  // Every box's rectangle by page, so a label is never read past a neighbouring box.
  const boxes = new Map<number, Rect[]>();
  for (const field of fields) {
    for (const widget of field.widgets?.length ? field.widgets : field.rect ? [{ pageIndex: field.pageIndex, rect: field.rect }] : []) {
      boxes.set(widget.pageIndex, [...(boxes.get(widget.pageIndex) ?? []), widget.rect]);
    }
  }

  return fields.map(field => {
    const widgets = field.widgets?.length ? field.widgets : field.rect ? [{ pageIndex: field.pageIndex, rect: field.rect }] : [];
    const first = widgets[0];
    const value = field.name in values ? values[field.name] : field.value;
    const out: MapperField = {
      name: field.name,
      type: field.type,
      value,
      options: field.options,
      tooltip: field.tooltip,
      pageIndex: first?.pageIndex ?? field.pageIndex,
      rect: first?.rect ?? field.rect,
      readOnly: field.readOnly,
      maxLength: field.maxLength,
      multiline: field.multiline,
      widgets: widgets.map(widget => ({ ...widget })),
    };
    if (!first || !runsByPage.has(first.pageIndex)) return out;
    const { pieces } = page(first.pageIndex);
    const rect = first.rect;
    const others = boxes.get(first.pageIndex) ?? [];
    if (field.type === 'checkbox') {
      out.label = tidy(textRightOf(pieces, rect) || labelLeftOf(pieces, rect, others));
      out.question = questionFor(page(first.pageIndex), rect);
    } else if (field.type === 'radio') {
      const leftmost = [...widgets].sort((a, b) => a.rect.x - b.rect.x)[0];
      if (runsByPage.has(leftmost.pageIndex)) out.question = questionFor(page(leftmost.pageIndex), leftmost.rect);
      out.widgets = widgets.map(widget => ({
        ...widget,
        label: runsByPage.has(widget.pageIndex) ? tidy(textRightOf(page(widget.pageIndex).pieces, widget.rect)) : undefined,
      }));
    } else {
      out.label = tidy(labelLeftOf(pieces, rect, others));
      out.caption = tidy(captionBelow(pieces, rect));
    }
    for (const key of ['label', 'caption', 'question'] as const) if (!out[key]) delete out[key];
    out.section = headingFor(first.pageIndex, rect);
    return out;
  });
}
