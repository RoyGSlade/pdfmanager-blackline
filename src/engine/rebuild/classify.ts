// Deterministic, offline structure finding: turns source lines into headings,
// paragraphs, fields, field tables, choices, signatures and tables. Pure.
import { labelsBeforeBoxes, type LineItem, type SlotItem, type SourceLine, type TickItem } from './extract';
import {
  kindFor, normalizeText, type Block, type ChoiceBlock, type ChoiceOption, type KvRow,
  type RebuiltForm, type Section, type TableCell,
} from './model';

export interface ClassifyOptions {
  /** Used when the page has no heading to take a title from. */
  fallbackTitle?: string;
}

type Proto =
  | { kind: 'text'; line: SourceLine }
  | { kind: 'field'; line: SourceLine; label: string; slots: SlotItem[] }
  | { kind: 'choice'; line: SourceLine; question: string; options: ChoiceOption[]; multiple: boolean; fieldName?: string; details: KvRow[] }
  | { kind: 'signature'; line: SourceLine; label: string; slot?: SlotItem };

interface Context {
  body: number;
  bounds: Map<number, { left: number; right: number }>;
  /** Where each printed line starts, by "page:row". */
  rowStarts: Map<string, number>;
  nextId: () => string;
}

const SIGNATURE = /\bsignature\b|\bsigned\b|\bsign here\b/i;
const DATE_LABEL = /^date\b|\bdate:?$/i;
const FOLLOW_UP = /^(if\b|when\b|where\b|why\b|explain\b|please (explain|list|specify|describe|give)\b|specify\b|describe\b|list\b)/i;
const YES_NO = /^(yes|no|y|n|si)$/i;

export function classify(lines: SourceLine[], options: ClassifyOptions = {}): RebuiltForm {
  let count = 0;
  const context: Context = {
    body: bodySize(lines),
    bounds: pageBounds(lines),
    rowStarts: rowStarts(lines),
    nextId: () => `b${(count += 1)}`,
  };
  const protos = absorbCaptions(lines.filter(line => !line.repeat).map(protoFor));
  const blocks = buildBlocks(protos, context);
  // One title: large type further down becomes a section heading.
  for (const block of blocks) if (block.type === 'heading' && block.level === 1) block.level = 2;
  return { title: pickTitle(blocks, options.fallbackTitle), sections: toSections(blocks) };
}

/** Classifies one line on its own, as the editor's "Split" does. */
export function classifyLine(line: SourceLine, lines: SourceLine[] = [line]): Block[] {
  let count = 0;
  const context: Context = {
    body: bodySize(lines),
    bounds: pageBounds(lines),
    rowStarts: rowStarts(lines),
    nextId: () => `${line.id}-${(count += 1)}-${Date.now().toString(36)}`,
  };
  return buildBlocks([protoFor(line)], context);
}

function bodySize(lines: SourceLine[]) {
  const sizes = lines.filter(line => line.text.length > 25).map(line => line.size);
  const pool = sizes.length ? sizes : lines.map(line => line.size);
  const sorted = [...pool].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] || 10;
}

function pageBounds(lines: SourceLine[]) {
  const bounds = new Map<number, { left: number; right: number }>();
  for (const line of lines) {
    const current = bounds.get(line.page);
    bounds.set(line.page, current
      ? { left: Math.min(current.left, line.x), right: Math.max(current.right, line.right) }
      : { left: line.x, right: line.right });
  }
  return bounds;
}

function rowStarts(lines: SourceLine[]) {
  const starts = new Map<string, number>();
  for (const line of lines) {
    const key = `${line.page}:${line.row}`;
    starts.set(key, Math.min(starts.get(key) ?? Infinity, line.x));
  }
  return starts;
}

const textOf = (items: LineItem[]) => items.filter(item => item.kind === 'text').map(item => (item as { text: string }).text).join(' ');
const words = (text: string) => text.split(/\s+/).filter(Boolean);

function orderedItems(line: SourceLine) {
  const rank = { above: 0, on: 1, below: 2 } as const;
  return line.items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const placeA = a.item.kind === 'text' ? 'on' : a.item.place;
      const placeB = b.item.kind === 'text' ? 'on' : b.item.place;
      return rank[placeA] - rank[placeB] || (placeA === 'on' ? a.item.x - b.item.x : a.index - b.index);
    })
    .map(entry => entry.item);
}

function protoFor(line: SourceLine): Proto {
  const items = orderedItems(line);
  const ticks = items.filter((item): item is TickItem => item.kind === 'tick');
  const slots = items.filter((item): item is SlotItem => item.kind === 'slot');
  const label = line.text;

  if (ticks.length) return choiceProto(line, items);

  // "____ Yes ____ No": short blanks used as tick marks.
  if (slots.length >= 2 && slots.every(slot => slot.from !== 'widget' && slot.width < 40)) {
    const converted = items.map(item => (item.kind === 'slot'
      ? { kind: 'tick', x: item.x, width: item.width, group: 'printed', place: item.place } as TickItem
      : item));
    const answers = converted.filter(item => item.kind === 'text').map(item => (item as { text: string }).text);
    if (answers.some(answer => YES_NO.test(answer))) return choiceProto(line, converted);
  }

  if (SIGNATURE.test(label) && words(label).length <= 10 && slots.length <= 1) {
    return { kind: 'signature', line, label, slot: slots[0] };
  }
  if (slots.length) return { kind: 'field', line, label, slots };

  // "Are you over 18? Yes No" printed with no boxes at all.
  const printed = /^(.*\S)\s*[:-]?\s+(yes)\s*[/,]?\s*(no)\.?$/i.exec(label);
  if (printed && words(printed[1]).length >= 2) {
    return {
      kind: 'choice', line, question: printed[1], multiple: false, details: [],
      options: [{ label: printed[2], value: printed[2] }, { label: printed[3], value: printed[3] }],
    };
  }
  return { kind: 'text', line };
}

function choiceProto(line: SourceLine, items: LineItem[]): Proto {
  // "Yes [ ] No [ ]": each option is printed before its box.
  const labelFirst = labelsBeforeBoxes(items);
  const question: string[] = [];
  const options: { tick: TickItem; parts: string[] }[] = [];
  const details: KvRow[] = [];
  let pending: string[] = [];
  for (const item of items) {
    if (item.kind === 'tick') {
      const parts: string[] = [];
      if (labelFirst && pending.length) {
        if (options.length) {
          // Every word since the last box goes with this one, even a word whose own box
          // is missing ("Days [ ] Nights Weekends [ ]"), so no printed word is lost.
          parts.push(...pending);
        } else {
          let label = pending.pop()!;
          const head = splitLabel(label, item.option);
          if (head) {
            pending.push(head[0]);
            label = head[1];
          }
          question.push(...pending);
          parts.push(label);
        }
        pending = [];
      }
      options.push({ tick: item, parts });
    } else if (item.kind === 'text') {
      if (labelFirst) pending.push(item.text);
      else (options.length ? options.at(-1)!.parts : question).push(item.text);
    } else {
      details.push({ label: '', fieldName: item.fieldName, kind: item.fieldKind });
    }
  }
  if (labelFirst && pending.length) {
    if (options.length) options.at(-1)!.parts.push(...pending);
    else question.push(...pending);
  }
  const radio = options.find(option => option.tick.group === 'radio')?.tick.fieldName;
  const built: ChoiceOption[] = options.map(({ tick, parts }) => {
    const label = parts.join(' ') || tick.option || '';
    if (tick.group === 'radio') return { label, value: tick.option ?? label };
    if (tick.group === 'checkbox') return { label, fieldName: tick.fieldName };
    return { label, value: label };
  });
  const yesNo = built.length === 2 && built.every(option => YES_NO.test(option.label));
  const multiple = radio ? false : !yesNo;
  return { kind: 'choice', line, question: question.join(' '), options: built, multiple, fieldName: radio, details };
}

/** "How did you hear about us? Friend" -> question and first option. */
function splitLabel(text: string, option?: string): [string, string] | undefined {
  if (option && text.length > option.length && text.toLowerCase().endsWith(option.toLowerCase())) {
    const head = text.slice(0, text.length - option.length).trim();
    if (head) return [head, text.slice(text.length - option.length)];
  }
  const mark = Math.max(text.lastIndexOf('?'), text.lastIndexOf(':'));
  if (mark > 0 && mark < text.length - 1) return [text.slice(0, mark + 1).trim(), text.slice(mark + 1).trim()];
  return undefined;
}

function sameRow(a: SourceLine, b: SourceLine) {
  return a.page === b.page && a.row === b.row;
}

/** Baseline distance from `upper` down to `lower`, or Infinity across pages. */
function drop(upper: SourceLine, lower: SourceLine) {
  return upper.page === lower.page ? upper.y - lower.y : Infinity;
}

function isAllCaps(text: string) {
  const letters: string[] = text.match(/\p{L}/gu) ?? [];
  if (letters.length < 4) return false;
  return letters.filter(letter => letter === letter.toUpperCase() && letter !== letter.toLowerCase()).length / letters.length >= 0.85;
}

function headingLevel(line: SourceLine, context: Context): 0 | 1 | 2 | 3 {
  const text = line.text;
  if (!text || words(text).length > 10 || text.length > 72 || /[,;]$/.test(text)) return 0;
  if ((text.match(/\p{L}/gu)?.length ?? 0) < 3) return 0;
  const larger = line.size >= context.body * 1.15;
  if (!larger && !isAllCaps(text)) return 0;
  if (line.size >= context.body * 1.3) return 1;
  return larger || words(text).length >= 1 ? 2 : 3;
}

function endsSentence(text: string) {
  return /[.!?:;]["')\]]?$/.test(text.trim());
}

function joinLines(texts: string[]) {
  return texts.reduce((joined, text) => {
    if (!joined) return text;
    if (/\p{L}-$/u.test(joined) && /^\p{Ll}/u.test(text)) return joined + text;
    return `${joined} ${text}`;
  }, '');
}

const LIST_MARK = /^(\(?\d{1,2}[.)]|\(?[a-z][.)]|[\u2022\u25AA\u25E6\u25CF*-])\s/u;

function continuesParagraph(group: SourceLine[], next: SourceLine, context: Context) {
  const prev = group.at(-1)!;
  if (prev.page !== next.page || next.cols > 1 || LIST_MARK.test(next.text)) return false;
  if (Math.abs(next.size - prev.size) > prev.size * 0.2) return false;
  const leading = prev.y - next.y;
  if (leading <= 0 || leading > Math.max(prev.size, next.size) * 1.75) return false;
  const bounds = context.bounds.get(prev.page) ?? { left: 0, right: 612 };
  const width = Math.max(1, bounds.right - bounds.left);
  if (prev.cols > 1) {
    // The end of a printed line after a question: "[ ] no (A note that runs on"
    // runs on to the next line where that printed line started.
    const start = context.rowStarts.get(`${prev.page}:${prev.row}`) ?? bounds.left;
    return prev.col === prev.cols - 1 && group.length === 1 && !endsSentence(prev.text) &&
      prev.right >= bounds.right - width * 0.12 && (next.x <= bounds.left + 15 || Math.abs(next.x - start) <= 15);
  }
  const tolerance = Math.max(6, prev.size * 0.8);
  // "3. A numbered rule ..." wraps to a line indented past its number.
  const hanging = group.length === 1 && LIST_MARK.test(prev.text) && next.x - prev.x > 0 && next.x - prev.x <= 40;
  const aligned = Math.abs(next.x - group[0].x) <= tolerance || hanging ||
    (group.length === 1 && prev.x - next.x > 0 && prev.x - next.x <= 40) ||
    (group.length > 1 && Math.abs(next.x - group[1].x) <= tolerance);
  if (!aligned) return false;
  // A wrapped line runs most of the way across; short lines are separate labels.
  return prev.right - prev.x >= width * 0.6 && !/:$/.test(prev.text);
}

function isDateLike(proto: Proto | undefined): proto is Proto & { kind: 'field' | 'text' } {
  if (!proto || (proto.kind !== 'field' && proto.kind !== 'text')) return false;
  const text = proto.line.text;
  return DATE_LABEL.test(text) && words(text).length <= 4;
}

function fieldRows(proto: Proto & { kind: 'field' }): KvRow[] {
  return proto.slots.map((slot, index) => {
    const guess = index === 0 ? kindFor(proto.label, slot.fieldName ?? '') : 'text';
    return {
      label: index === 0 ? proto.label : '',
      fieldName: slot.fieldName,
      kind: slot.fieldKind !== 'text' ? slot.fieldKind : guess,
    };
  });
}

function buildBlocks(protos: Proto[], context: Context): Block[] {
  const blocks: Block[] = [];
  let pendingDate: (Proto & { kind: 'field' | 'text' }) | undefined;
  // Lines a block further up already took.
  const consumed = new Set<Proto>();
  let i = 0;
  while (i < protos.length) {
    const proto = protos[i];
    if (consumed.has(proto)) {
      i += 1;
      continue;
    }

    const table = detectTable(protos, i, context);
    if (table) {
      blocks.push(table.block);
      i = table.next;
      continue;
    }

    if (proto.kind === 'text') {
      const following = protos[i + 1];
      const runsOn = following?.kind === 'text' && !endsSentence(proto.line.text) &&
        continuesParagraph([proto.line], following.line, context);
      const level = runsOn ? 0 : headingLevel(proto.line, context);
      if (level) {
        blocks.push({ type: 'heading', id: context.nextId(), text: proto.line.text, level: level as 1 | 2 | 3, sourceIds: [proto.line.id] });
        i += 1;
        continue;
      }
      const group = [proto.line];
      let j = i + 1;
      while (j < protos.length && protos[j].kind === 'text' &&
        (!headingLevel(protos[j].line, context) || !endsSentence(group.at(-1)!.text)) &&
        continuesParagraph(group, protos[j].line, context)) {
        group.push(protos[j].line);
        j += 1;
      }
      // A short lead-in right above a question or a blank is its label.
      const next = protos[j];
      const lead = joinLines(group.map(line => line.text));
      if (next && (next.kind === 'choice' || next.kind === 'field') && !leadIds(next).length &&
        drop(group.at(-1)!, next.line) <= next.line.size * 2.6) {
        const own = next.kind === 'choice' ? next.question : next.label;
        const asks = next.kind === 'choice' && !own && /[?:]$/.test(lead) && group.length <= 8;
        // A label printed over two lines: "List any other names you" / "have used: ____".
        const runsInto = !endsSentence(lead) && Math.abs(next.line.x - group[0].x) <= 12 &&
          (/^\p{Ll}/u.test(own) || words(lead).length <= 3);
        if (asks || (group.length <= 3 && (!own || runsInto))) {
          if (next.kind === 'choice') next.question = joinLines([lead, own].filter(Boolean));
          else next.label = joinLines([lead, own].filter(Boolean));
          setLead(next, group.map(line => line.id));
          i = j;
          continue;
        }
      }
      // "Reason for" printed over "leaving ____" further along the next line.
      if (group.length === 1 && words(lead).length <= 4 && !endsSentence(lead)) {
        const below = protos.slice(j, j + 8).find(other => other.kind === 'field' && !leadIds(other).length &&
          drop(proto.line, other.line) > 0 && drop(proto.line, other.line) <= proto.line.size * 1.6 &&
          Math.abs(other.line.x - proto.line.x) <= 15) as (Proto & { kind: 'field' }) | undefined;
        if (below) {
          below.label = joinLines([lead, below.label].filter(Boolean));
          setLead(below, [proto.line.id]);
          i = j;
          continue;
        }
      }
      blocks.push({ type: 'paragraph', id: context.nextId(), text: lead, sourceIds: group.map(line => line.id) });
      i = j;
      continue;
    }

    if (proto.kind === 'choice') {
      const block: ChoiceBlock = {
        type: 'choice', id: context.nextId(), question: proto.question, options: [...proto.options],
        multiple: proto.multiple, fieldName: proto.fieldName, details: [...proto.details],
        sourceIds: [...leadIds(proto), proto.line.id],
      };
      let last = proto.line;
      let j = i + 1;
      for (; j < protos.length; j += 1) {
        const next = protos[j];
        if (next.kind === 'choice') {
          const sameGroup = !!block.fieldName && next.fieldName === block.fieldName;
          const moreOptions = !next.question && !next.fieldName === !block.fieldName && next.multiple === block.multiple &&
            drop(last, next.line) <= next.line.size * 3;
          if (!sameGroup && !moreOptions) break;
          if (next.question) block.question = joinLines([block.question, next.question]);
          block.options.push(...next.options);
          block.details!.push(...next.details);
        } else if (next.kind === 'field' && (sameRow(next.line, proto.line) || sameRow(next.line, last) ||
          (FOLLOW_UP.test(next.label) && drop(last, next.line) <= next.line.size * 2.6) ||
          (sameRow(next.line, protos[j - 1].line) && block.details!.length && protos[j - 1].kind === 'field'))) {
          block.details!.push(...fieldRows(next));
        } else break;
        block.sourceIds.push(...leadIds(next), next.line.id, ...captionIds(next));
        last = next.line;
      }
      if (!block.details!.length) delete block.details;
      blocks.push(block);
      i = j;
      continue;
    }

    if (proto.kind === 'signature') {
      const sourceIds = [...leadIds(proto), proto.line.id];
      let dateLabel = '';
      let dateFieldName: string | undefined;
      const extra: KvRow[] = [];
      const takeDate = (partner: Proto & { kind: 'field' | 'text' }) => {
        if (partner.kind === 'field') {
          dateLabel = partner.label;
          dateFieldName = partner.slots[0]?.fieldName;
          extra.push(...fieldRows(partner).slice(1));
        } else {
          dateLabel = partner.line.text;
        }
        sourceIds.push(...leadIds(partner), partner.line.id, ...captionIds(partner));
      };
      const before = protos[i - 1];
      const after = protos[i + 1];
      let next = i + 1;
      // "Signature   Title   Date" captions under one ruled line: the date further along the row.
      const along = protos.slice(i + 2, i + 4).find((other, offset) => isDateLike(other) && sameRow(other.line, proto.line) &&
        protos.slice(i + 1, i + 2 + offset).every(between => between.kind === 'text' && sameRow(between.line, proto.line)));
      if (before && pendingDate === before) {
        takeDate(pendingDate);
        pendingDate = undefined;
      } else if (isDateLike(after) && (sameRow(after.line, proto.line) || drop(proto.line, after.line) <= proto.line.size * 3)) {
        takeDate(after);
        next = i + 2;
      } else if (along && !proto.slot) {
        takeDate(along as Proto & { kind: 'field' | 'text' });
        consumed.add(along);
      }
      blocks.push({
        type: 'signature', id: context.nextId(), label: proto.label, dateLabel,
        fieldName: proto.slot?.fieldName, dateFieldName, sourceIds,
      });
      // Writing lines under the date caption (rare) stay as fields of their own.
      for (const row of extra) blocks.push({ type: 'field', id: context.nextId(), label: '', fieldName: row.fieldName, kind: row.kind, sourceIds: [] });
      i = next;
      continue;
    }

    // Fields: one, or a run of them as a field table.
    if (isDateLike(proto) && protos[i + 1]?.kind === 'signature' && sameRow(protos[i + 1].line, proto.line)) {
      // "Date ____ Signature ____": the signature takes its date.
      pendingDate = proto;
      i += 1;
      continue;
    }
    const run: (Proto & { kind: 'field' })[] = [proto];
    let j = i + 1;
    while (j < protos.length && protos[j].kind === 'field') {
      const next = protos[j] as Proto & { kind: 'field' };
      const prev = run.at(-1)!;
      if (!sameRow(prev.line, next.line) && drop(prev.line, next.line) > Math.max(prev.line.size, next.line.size) * 2.8) break;
      if (isDateLike(next) && protos[j + 1]?.kind === 'signature' && sameRow(protos[j + 1].line, next.line)) break;
      if (detectTable(protos, j, context)) break;
      run.push(next);
      j += 1;
    }
    const rows = run.flatMap(fieldRows);
    const sourceIds = run.flatMap(item => [...leadIds(item), item.line.id, ...captionIds(item)]);
    if (rows.length === 1) {
      blocks.push({ type: 'field', id: context.nextId(), label: rows[0].label, fieldName: rows[0].fieldName, kind: rows[0].kind, sourceIds });
    } else {
      // Two columns when most labels share their printed line with another.
      const paired = run.filter((item, index) => (index > 0 && sameRow(item.line, run[index - 1].line)) ||
        (index + 1 < run.length && sameRow(item.line, run[index + 1].line))).length;
      blocks.push({ type: 'kvTable', id: context.nextId(), columns: paired * 2 >= run.length ? 2 : 1, rows, sourceIds });
    }
    i = j;
  }
  return blocks;
}

function leadIds(proto: Proto) {
  return (proto as { leadIds?: string[] }).leadIds ?? [];
}

function setLead(proto: Proto, ids: string[]) {
  (proto as { leadIds?: string[] }).leadIds = ids;
}

function captionIds(proto: Proto) {
  return (proto as { captionIds?: string[] }).captionIds ?? [];
}

/**
 * Small captions printed under a blank, like "(Last) (First) (Middle)", become
 * part of that field's label.
 */
function absorbCaptions(protos: Proto[]): Proto[] {
  const absorbed = new Set<Proto>();
  protos.forEach((proto, index) => {
    if (proto.kind !== 'field') return;
    const slot = proto.slots.find(item => item.place === 'on');
    if (!slot) return;
    const captions: Proto[] = [];
    for (const other of protos.slice(index + 1, index + 8)) {
      if (other.line.page !== proto.line.page) break;
      const gap = drop(proto.line, other.line);
      if (gap <= 0) continue;
      if (gap > proto.line.size * 1.8) break;
      const fits = other.kind === 'text' && words(other.line.text).length <= 3 &&
        other.line.x >= slot.x - 5 && other.line.right <= slot.x + slot.width + 10;
      if (!fits) {
        if (captions.length || other.line.x < slot.x + slot.width) break;
        continue;
      }
      captions.push(other);
    }
    if (!captions.length) return;
    proto.label = joinLines([proto.label, ...captions.map(item => item.line.text)]);
    (proto as { captionIds?: string[] }).captionIds = captions.map(item => item.line.id);
    captions.forEach(item => absorbed.add(item));
  });
  return protos.filter(proto => !absorbed.has(proto));
}

/**
 * Rows of items lined up under a row of short column headings: places to
 * write, boxes to tick, and printed text. Words printed left of the first
 * heading ("1. Punctuality") make a first column of row names.
 */
function detectTable(protos: Proto[], start: number, context: Context): { block: Block; next: number } | undefined {
  const rowAt = (index: number) => {
    const first = protos[index];
    if (!first) return undefined;
    let end = index;
    while (end + 1 < protos.length && sameRow(protos[end + 1].line, first.line)) end += 1;
    return { start: index, end, protos: protos.slice(index, end + 1) };
  };
  const header = rowAt(start);
  if (!header || header.protos[0] !== protos[start]) return undefined;
  if (start > 0 && sameRow(protos[start - 1].line, protos[start].line)) return undefined;
  const headerItems = header.protos.flatMap(proto => proto.line.items);
  const isHeader = header.protos.every(proto => proto.kind === 'text') &&
    headerItems.length >= 2 && headerItems.every(item => item.kind === 'text' && words(item.text).length <= 6);
  if (!isHeader) return undefined;
  const columns = headerItems.map(item => ({ x: item.x, right: item.x + item.width, center: item.x + item.width / 2, text: (item as { text: string }).text }));

  const bodyRows: { protos: Proto[]; name: string; cells: TableCell[] }[] = [];
  let previous = header.protos[0].line;
  let index = header.end + 1;
  while (index < protos.length) {
    const row = rowAt(index)!;
    const line = row.protos[0].line;
    if (drop(previous, line) > Math.max(line.size, previous.size) * 3.2) break;
    // A row of radio buttons is a question of its own; a signature never sits in a table.
    if (row.protos.some(proto => proto.kind === 'signature' || (proto.kind === 'choice' && proto.fieldName))) break;
    const all = row.protos.flatMap(proto => proto.line.items);
    const items = all.filter(item => item.kind === 'text' || item.place === 'on');
    if (items.length < 2 || items.length !== all.length) break;
    const named = items.filter(item => item.kind === 'text' && item.x + item.width <= columns[0].x - 6);
    const cells: (TableCell | undefined)[] = columns.map(() => undefined);
    let fits = true;
    for (const item of items) {
      if (named.includes(item)) continue;
      const center = item.x + item.width / 2;
      const column = columns
        .map((col, position) => ({ position, distance: center < col.x ? col.x - center : center > col.right ? center - col.right : 0 }))
        .sort((a, b) => a.distance - b.distance)[0];
      if (column.distance > 60 || cells[column.position]) {
        fits = false;
        break;
      }
      cells[column.position] = item.kind === 'text' ? { text: item.text }
        : item.kind === 'slot' ? { fieldName: item.fieldName, kind: item.fieldKind } : { fieldName: item.fieldName, tick: true };
    }
    const answers = items.filter(item => item.kind !== 'text').length;
    if (!fits || answers === 0) break;
    bodyRows.push({
      protos: row.protos,
      name: named.map(item => (item as { text: string }).text).join(' '),
      cells: cells.map(cell => cell ?? { text: '' }),
    });
    previous = line;
    index = row.end + 1;
  }
  if (!bodyRows.length) return undefined;
  const withNames = bodyRows.some(row => row.name);
  return {
    block: {
      type: 'table',
      id: context.nextId(),
      headers: [...(withNames ? [''] : []), ...columns.map(column => column.text)],
      rows: bodyRows.map(row => [...(withNames ? [{ text: row.name }] : []), ...row.cells]),
      sourceIds: [...header.protos, ...bodyRows.flatMap(row => row.protos)].map(proto => proto.line.id),
    },
    next: index,
  };
}

/** The title is the heading the form opens with (two lines when it has two). */
function pickTitle(blocks: Block[], fallback = '') {
  const lead: string[] = [];
  for (const block of blocks.slice(0, 2)) {
    if (block.type !== 'heading') break;
    block.level = 1;
    lead.push(normalizeText(block.text));
  }
  if (lead.length) return lead.join(' \u00B7 ');
  const first = blocks.slice(0, 12).find(block => block.type === 'heading');
  if (first && first.type === 'heading') return normalizeText(first.text);
  return fallback || 'Form';
}

/** Each heading starts a section; a heading right after another joins it. */
function toSections(blocks: Block[]): Section[] {
  const sections: Section[] = [];
  let current: Section | undefined;
  blocks.forEach((block, index) => {
    const startsSection = block.type === 'heading' && block.level <= 2 && blocks[index - 1]?.type !== 'heading';
    if (!current || startsSection) {
      current = { id: `s${sections.length + 1}`, blocks: [] };
      sections.push(current);
    }
    current.blocks.push(block);
  });
  return sections;
}

