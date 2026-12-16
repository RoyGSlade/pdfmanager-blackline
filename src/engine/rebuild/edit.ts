// Pure edits on a rebuilt form for the editor. Every function returns a new
// form and keeps each block's source line ids, so coverage stays honest.
import { classifyLine } from './classify';
import { containsLine } from './coverage';
import type { SourceLine } from './extract';
import {
  blockFieldNames, blockSlots, blockTexts, newId, type Block, type BlockType, type ChoiceBlock, type KvRow, type RebuiltForm, type Section,
} from './model';

export interface BlockPosition {
  section: number;
  index: number;
}

export function findBlock(form: RebuiltForm, id: string): BlockPosition | undefined {
  for (const [section, item] of form.sections.entries()) {
    const index = item.blocks.findIndex(block => block.id === id);
    if (index >= 0) return { section, index };
  }
  return undefined;
}

function withSections(form: RebuiltForm, sections: Section[]): RebuiltForm {
  return { ...form, sections: sections.filter((section, index) => section.blocks.length || section.heading || index === 0) };
}

function replaceAt(form: RebuiltForm, at: BlockPosition, blocks: Block[]): RebuiltForm {
  const sections = form.sections.map((section, index) => (index === at.section
    ? { ...section, blocks: [...section.blocks.slice(0, at.index), ...blocks, ...section.blocks.slice(at.index + 1)] }
    : section));
  return withSections(form, sections);
}

export function updateBlock(form: RebuiltForm, id: string, next: Block): RebuiltForm {
  const at = findBlock(form, id);
  return at ? replaceAt(form, at, [next]) : form;
}

export function deleteBlock(form: RebuiltForm, id: string): RebuiltForm {
  const at = findBlock(form, id);
  return at ? replaceAt(form, at, []) : form;
}

/** Moves a block up or down one place, crossing into the next section at an edge. */
export function moveBlock(form: RebuiltForm, id: string, delta: -1 | 1): RebuiltForm {
  const at = findBlock(form, id);
  if (!at) return form;
  const sections = form.sections.map(section => ({ ...section, blocks: [...section.blocks] }));
  const own = sections[at.section].blocks;
  const [block] = own.splice(at.index, 1);
  const target = at.index + delta;
  if (target < 0) {
    if (at.section === 0) return form;
    sections[at.section - 1].blocks.push(block);
  } else if (target > own.length) {
    if (at.section === sections.length - 1) return form;
    sections[at.section + 1].blocks.unshift(block);
  } else {
    own.splice(target, 0, block);
  }
  return withSections(form, sections);
}

function rowsOf(block: Block): KvRow[] {
  switch (block.type) {
    case 'field':
      return [{ label: block.label, fieldName: block.fieldName, kind: block.kind }];
    case 'kvTable':
      return block.rows;
    case 'choice':
      return [...(block.question ? [{ label: block.question, kind: 'text' as const }] : []), ...(block.details ?? [])];
    case 'signature':
      return [{ label: block.label, fieldName: block.fieldName, kind: 'text' }, { label: block.dateLabel, fieldName: block.dateFieldName, kind: 'date' }];
    case 'table':
      return block.rows.flatMap(row => row.map((cell, index) => (cell.text !== undefined
        ? { label: cell.text, kind: 'text' as const }
        // A tick box can't become a writing line: its box is left out (coverage lists it).
        : { label: block.headers[index] ?? '', fieldName: cell.tick ? undefined : cell.fieldName, kind: cell.kind ?? 'text' })));
    default:
      return blockTexts(block).filter(Boolean).map(label => ({ label, kind: 'text' as const }));
  }
}

/** Converts a block to another type, keeping its words and as many fields as the new type holds. */
export function convertBlock(block: Block, type: BlockType): Block {
  if (block.type === type) return block;
  const base = { id: block.id, sourceIds: block.sourceIds };
  const texts = blockTexts(block).filter(text => text.trim());
  const slots = blockSlots(block).filter(slot => slot.kind !== 'checkbox' && slot.kind !== 'radio');
  const joined = texts.join(' ');
  switch (type) {
    case 'heading':
      return { ...base, type, text: joined, level: 2 };
    case 'paragraph':
      return { ...base, type, text: joined };
    case 'field':
      return { ...base, type, label: joined, fieldName: slots[0]?.fieldName, kind: (slots[0]?.kind as KvRow['kind']) ?? 'text' };
    case 'kvTable': {
      const rows = rowsOf(block);
      return { ...base, type, columns: 1, rows: rows.length ? rows : [{ label: joined, kind: 'text' }] };
    }
    case 'choice': {
      if (block.type === 'kvTable' || block.type === 'field') {
        const rows = rowsOf(block);
        return { ...base, type, question: '', multiple: true, options: rows.map(row => ({ label: row.label })) };
      }
      const yesNo = /^(.*\S)\s+(yes)\s*[/,]?\s*(no)\.?$/i.exec(joined);
      if (yesNo) {
        return { ...base, type, question: yesNo[1], multiple: false, options: [{ label: yesNo[2], value: yesNo[2] }, { label: yesNo[3], value: yesNo[3] }] };
      }
      return { ...base, type, question: texts[0] ?? '', multiple: false, options: texts.slice(1).map(label => ({ label, value: label })) };
    }
    case 'signature':
      return {
        ...base, type, label: texts[0] ?? '', dateLabel: texts.slice(1).join(' '),
        fieldName: slots[0]?.fieldName, dateFieldName: slots[1]?.fieldName,
      };
    case 'table': {
      if (block.type === 'kvTable' || block.type === 'field') {
        const rows = rowsOf(block);
        return { ...base, type, headers: rows.map(row => row.label), rows: [rows.map(row => ({ fieldName: row.fieldName, kind: row.kind }))] };
      }
      return { ...base, type, headers: texts, rows: [texts.map(() => ({ kind: 'text' as const }))] };
    }
  }
}

function combine(first: Block, second: Block): Block {
  const sourceIds = [...first.sourceIds, ...second.sourceIds];
  const other = convertBlock(second, first.type);
  switch (first.type) {
    case 'heading':
    case 'paragraph':
      return { ...first, text: [first.text, (other as typeof first).text].filter(Boolean).join(' '), sourceIds };
    case 'field':
    case 'kvTable':
      return { type: 'kvTable', id: first.id, columns: first.type === 'kvTable' ? first.columns : 1, rows: [...rowsOf(first), ...rowsOf(second)], sourceIds };
    case 'choice': {
      if (second.type === 'field' || second.type === 'kvTable') {
        return { ...first, details: [...(first.details ?? []), ...rowsOf(second)], sourceIds };
      }
      const next = other as ChoiceBlock;
      return {
        ...first,
        question: first.question || next.question,
        options: [...first.options, ...next.options],
        details: [...(first.details ?? []), ...(next.details ?? [])],
        ...(first.question && next.question ? { question: `${first.question} ${next.question}` } : {}),
        sourceIds,
      };
    }
    case 'signature': {
      const next = other as typeof first;
      return {
        ...first,
        dateLabel: first.dateLabel || next.label,
        dateFieldName: first.dateFieldName ?? next.fieldName,
        sourceIds,
      };
    }
    case 'table': {
      const next = other as typeof first;
      return { ...first, rows: [...first.rows, ...(next.headers.some(Boolean) ? [next.headers.map(text => ({ text }))] : []), ...next.rows], sourceIds };
    }
  }
}

/**
 * True when the two blocks can become one without losing a word or a place to
 * write or tick (a field table can't hold a question's options, for example).
 */
export function canMerge(first: Block, second: Block) {
  const merged = combine(first, second);
  const names = new Set(blockFieldNames(merged));
  if (![...blockFieldNames(first), ...blockFieldNames(second)].every(name => names.has(name))) return false;
  if (places(merged) < places(first) + places(second)) return false;
  const text = blockTexts(merged).join(' ');
  return [...blockTexts(first), ...blockTexts(second)].every(part => containsLine(text, part));
}

/** Places to write or tick a block draws (a signature's date line counts once it has a box). */
function places(block: Block) {
  if (block.type === 'choice') return block.options.length + (block.details?.length ?? 0);
  if (block.type === 'signature') return 1 + (block.dateFieldName ? 1 : 0);
  return blockSlots(block).length;
}

/** Merges a block with the one after it in its section, when nothing would be lost. */
export function mergeWithNext(form: RebuiltForm, id: string): RebuiltForm {
  const at = findBlock(form, id);
  if (!at) return form;
  const blocks = form.sections[at.section].blocks;
  const next = blocks[at.index + 1];
  if (!next || !canMerge(blocks[at.index], next)) return form;
  const merged = combine(blocks[at.index], next);
  const sections = form.sections.map((section, index) => (index === at.section
    ? { ...section, blocks: [...blocks.slice(0, at.index), merged, ...blocks.slice(at.index + 2)] }
    : section));
  return withSections(form, sections);
}

/** True when splitting would give more than one block. */
export function canSplit(block: Block) {
  return block.sourceIds.length > 1;
}

/** Breaks a block back into one block per original line, read afresh. */
export function splitBlock(form: RebuiltForm, id: string, lines: SourceLine[]): RebuiltForm {
  const at = findBlock(form, id);
  if (!at) return form;
  const block = form.sections[at.section].blocks[at.index];
  if (!canSplit(block)) return form;
  const byId = new Map(lines.map(line => [line.id, line]));
  const parts = block.sourceIds.flatMap(sourceId => {
    const line = byId.get(sourceId);
    return line ? classifyLine(line, lines).map(part => ({ ...part, id: newId('b') })) : [];
  });
  return parts.length ? replaceAt(form, at, parts) : form;
}

/** Starts a new section at this block; it and the blocks after it move there. */
export function startSectionAt(form: RebuiltForm, id: string): RebuiltForm {
  const at = findBlock(form, id);
  if (!at || at.index === 0) return form;
  const section = form.sections[at.section];
  const head: Section = { ...section, blocks: section.blocks.slice(0, at.index) };
  const tail: Section = { id: newId('s'), blocks: section.blocks.slice(at.index) };
  const sections = [...form.sections.slice(0, at.section), head, tail, ...form.sections.slice(at.section + 1)];
  return withSections(form, sections);
}

/** Folds a section into the one before it. */
export function mergeSectionWithPrevious(form: RebuiltForm, sectionId: string): RebuiltForm {
  const index = form.sections.findIndex(section => section.id === sectionId);
  if (index <= 0) return form;
  const previous = form.sections[index - 1];
  const current = form.sections[index];
  const sections = [...form.sections];
  sections.splice(index - 1, 2, { ...previous, blocks: [...previous.blocks, ...current.blocks] });
  return withSections(form, sections);
}

export function renameSection(form: RebuiltForm, sectionId: string, heading: string): RebuiltForm {
  return {
    ...form,
    sections: form.sections.map(section => (section.id === sectionId ? { ...section, heading: heading || undefined } : section)),
  };
}

/** Joins this field and the fields right after it into one two-column table. */
export function toTwoColumnTable(form: RebuiltForm, id: string): RebuiltForm {
  const at = findBlock(form, id);
  if (!at) return form;
  const blocks = form.sections[at.section].blocks;
  let end = at.index;
  while (end < blocks.length && (blocks[end].type === 'field' || blocks[end].type === 'kvTable')) end += 1;
  const run = blocks.slice(at.index, end);
  if (!run.length) return form;
  const table: Block = {
    type: 'kvTable', id: run[0].id, columns: 2,
    rows: run.flatMap(rowsOf), sourceIds: run.flatMap(block => block.sourceIds),
  };
  const sections = form.sections.map((section, index) => (index === at.section
    ? { ...section, blocks: [...blocks.slice(0, at.index), table, ...blocks.slice(end)] }
    : section));
  return withSections(form, sections);
}

/** Puts original lines that no block holds back into the form, near their neighbours. */
export function restoreLines(form: RebuiltForm, missing: SourceLine[], lines: SourceLine[]): RebuiltForm {
  let next = form;
  const order = new Map(lines.map((line, index) => [line.id, index]));
  for (const line of missing) {
    const position = order.get(line.id) ?? 0;
    // The block holding the closest earlier line.
    let anchor: BlockPosition | undefined;
    let best = -1;
    next.sections.forEach((section, sectionIndex) => section.blocks.forEach((block, index) => {
      for (const sourceId of block.sourceIds) {
        const at = order.get(sourceId);
        if (at !== undefined && at < position && at > best) {
          best = at;
          anchor = { section: sectionIndex, index };
        }
      }
    }));
    const parts = classifyLine(line, lines).map(part => ({ ...part, id: newId('b') }));
    const sections = next.sections.map(section => ({ ...section, blocks: [...section.blocks] }));
    if (anchor) sections[anchor.section].blocks.splice(anchor.index + 1, 0, ...parts);
    else if (sections.length) sections[0].blocks.unshift(...parts);
    else sections.push({ id: newId('s'), blocks: parts });
    next = withSections(next, sections);
  }
  return next;
}

/** Adds a new empty block of a type after the given one (or at the end). */
export function insertBlockAfter(form: RebuiltForm, id: string | null, block: Block): RebuiltForm {
  const at = id ? findBlock(form, id) : undefined;
  const sections = form.sections.map(section => ({ ...section, blocks: [...section.blocks] }));
  if (at) sections[at.section].blocks.splice(at.index + 1, 0, block);
  else if (sections.length) sections[sections.length - 1].blocks.push(block);
  else sections.push({ id: newId('s'), blocks: [block] });
  return withSections(form, sections);
}
