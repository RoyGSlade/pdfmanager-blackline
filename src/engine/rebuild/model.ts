// The rebuilt form: a clean, linear description of a legacy form that can be
// rendered as HTML or as a fillable PDF. Every block remembers which source
// lines it came from, so nothing printed on the original can go missing
// without the coverage check noticing.

export type FieldKind = 'text' | 'multiline' | 'date' | 'phone' | 'email';

export const FIELD_KINDS: FieldKind[] = ['text', 'multiline', 'date', 'phone', 'email'];

interface BlockBase {
  id: string;
  /** Ids of the source lines (see extract.ts) this block was built from. */
  sourceIds: string[];
}

export interface HeadingBlock extends BlockBase {
  type: 'heading';
  text: string;
  level: 1 | 2 | 3;
}

/** Verbatim text: instructions, disclosures, legal language. */
export interface ParagraphBlock extends BlockBase {
  type: 'paragraph';
  text: string;
}

/** One label and one place to write. An empty label continues the field above. */
export interface FieldBlock extends BlockBase {
  type: 'field';
  label: string;
  fieldName?: string;
  kind: FieldKind;
}

export interface KvRow {
  /** Empty for a second or third writing line that belongs to the row above. */
  label: string;
  fieldName?: string;
  kind: FieldKind;
}

/** Label / answer pairs, one or two pairs side by side. */
export interface KvTableBlock extends BlockBase {
  type: 'kvTable';
  columns: 1 | 2;
  rows: KvRow[];
}

export interface ChoiceOption {
  label: string;
  /** Multiple choice: the check box behind this option. */
  fieldName?: string;
  /** Single choice: the value the radio group stores for this option. */
  value?: string;
}

export interface ChoiceBlock extends BlockBase {
  type: 'choice';
  question: string;
  options: ChoiceOption[];
  /** True: tick any (check boxes). False: pick one (radio buttons). */
  multiple: boolean;
  /** Single choice: the radio group. */
  fieldName?: string;
  /** Write-in lines that belong to the question, like "If yes, when?". */
  details?: KvRow[];
}

export interface SignatureBlock extends BlockBase {
  type: 'signature';
  label: string;
  /** The printed date caption, or '' when the original has none. */
  dateLabel: string;
  fieldName?: string;
  dateFieldName?: string;
}

/**
 * A table cell holds printed text, or a place to write (then text is unset),
 * or a box to tick (tick is true).
 */
export interface TableCell {
  text?: string;
  fieldName?: string;
  kind?: FieldKind;
  tick?: boolean;
}

export interface TableBlock extends BlockBase {
  type: 'table';
  headers: string[];
  rows: TableCell[][];
}

export type Block =
  | HeadingBlock
  | ParagraphBlock
  | FieldBlock
  | KvTableBlock
  | ChoiceBlock
  | SignatureBlock
  | TableBlock;

export type BlockType = Block['type'];

export const BLOCK_TYPES: BlockType[] = ['heading', 'paragraph', 'field', 'kvTable', 'choice', 'signature', 'table'];

export const BLOCK_TYPE_LABELS: Record<BlockType, string> = {
  heading: 'Heading',
  paragraph: 'Text',
  field: 'Field',
  kvTable: 'Field table',
  choice: 'Choice',
  signature: 'Signature',
  table: 'Table',
};

export interface Section {
  id: string;
  /** A name the user gave the section. Headings from the page are blocks. */
  heading?: string;
  blocks: Block[];
}

export interface RebuiltForm {
  title: string;
  sections: Section[];
}

export type FormValues = Record<string, string | boolean>;

/** Every piece of printed text in a block, in reading order. */
export function blockTexts(block: Block): string[] {
  switch (block.type) {
    case 'heading':
    case 'paragraph':
      return [block.text];
    case 'field':
      return [block.label];
    case 'kvTable':
      return block.rows.map(row => row.label);
    case 'choice':
      return [block.question, ...block.options.map(option => option.label), ...(block.details ?? []).map(row => row.label)];
    case 'signature':
      return [block.label, block.dateLabel];
    case 'table':
      return [...block.headers, ...block.rows.flatMap(row => row.map(cell => cell.text ?? ''))];
  }
}

/** The places to write or tick in a block, one per field a PDF would get. */
export interface SlotRef {
  kind: FieldKind | 'checkbox' | 'radio';
  fieldName?: string;
  label: string;
}

export function blockSlots(block: Block): SlotRef[] {
  switch (block.type) {
    case 'heading':
    case 'paragraph':
      return [];
    case 'field':
      return [{ kind: block.kind, fieldName: block.fieldName, label: block.label }];
    case 'kvTable':
      return block.rows.map(row => ({ kind: row.kind, fieldName: row.fieldName, label: row.label }));
    case 'choice': {
      const details = (block.details ?? []).map(row => ({ kind: row.kind, fieldName: row.fieldName, label: row.label }));
      if (!block.options.length) return details;
      if (block.multiple) {
        return [...block.options.map(option => ({ kind: 'checkbox' as const, fieldName: option.fieldName, label: option.label })), ...details];
      }
      return [{ kind: 'radio', fieldName: block.fieldName, label: block.question }, ...details];
    }
    case 'signature':
      return [
        { kind: 'text', fieldName: block.fieldName, label: block.label },
        { kind: 'date', fieldName: block.dateFieldName, label: block.dateLabel || 'Date' },
      ];
    case 'table':
      return block.rows.flatMap(row => row.flatMap((cell, index): SlotRef[] => (cell.text === undefined
        ? [{ kind: cell.tick ? 'checkbox' : cell.kind ?? 'text', fieldName: cell.fieldName, label: block.headers[index] ?? '' }]
        : [])));
  }
}

export function countSlots(form: RebuiltForm) {
  return allBlocks(form).reduce((sum, block) => sum + blockSlots(block).length, 0);
}

/** The original form field names a block uses. */
export function blockFieldNames(block: Block): string[] {
  const names = blockSlots(block).map(slot => slot.fieldName);
  if (block.type === 'choice' && !block.multiple) {
    for (const option of block.options) names.push(option.fieldName);
  }
  return names.filter((name): name is string => !!name);
}

export function allBlocks(form: RebuiltForm): Block[] {
  return form.sections.flatMap(section => section.blocks);
}

/** Folds the differences that don't change meaning: spacing, curly quotes, dash styles. */
export function normalizeText(text: string) {
  return text
    .normalize('NFKC')
    .replace(/[‘’‚‛′`´]/g, '\'')
    .replace(/[“”„‟″]/g, '"')
    .replace(/[‐-―−]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

let counter = 0;

/** A fresh id for a block or section made in the editor. */
export function newId(prefix: 'b' | 's') {
  counter += 1;
  return `${prefix}${Date.now().toString(36)}${counter.toString(36)}`;
}

/** Guesses what kind of answer a label asks for. */
export function kindFor(label: string, fieldName = '', options: { multiline?: boolean; height?: number } = {}): FieldKind {
  const text = `${label} ${fieldName}`.toLowerCase();
  if (options.multiline || (options.height ?? 0) > 26) return 'multiline';
  if (/e-?mail/.test(text)) return 'email';
  if (/\b(phone|telephone|tel|fax|cell|mobile)\b/.test(text)) return 'phone';
  if (/\b(date|dob|birth ?day|date of birth)\b/.test(text)) return 'date';
  return 'text';
}
