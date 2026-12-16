// Renders a rebuilt form as a clean, fillable, letter-size PDF with pdf-lib:
// a small flow layout that never splits a block or a table row across pages
// (unless the block is taller than a page) and repeats table headers.
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFForm, type PDFPage, type PDFRadioGroup } from 'pdf-lib';
import { labelToName } from '../formDoctor/layout';
import type { Block, ChoiceBlock, FormValues, KvRow, RebuiltForm, SignatureBlock, TableBlock } from './model';

export interface PdfOptions {
  mode?: 'blank' | 'filled';
  values?: FormValues;
}

export interface PdfResult {
  bytes: Uint8Array;
  pageCount: number;
  fieldCount: number;
  /** Characters the standard PDF fonts can't print, swapped for the closest plain ones. */
  replaced: number;
  replacements: { from: string; to: string }[];
}

const PAGE_WIDTH = 612;
const PAGE_HEIGHT = 792;
const MARGIN = 43.2; // 0.6 in, as in the HTML.
const WIDTH = PAGE_WIDTH - MARGIN * 2;
const TOP = PAGE_HEIGHT - MARGIN;
const BOTTOM = MARGIN;
const INK = rgb(0.07, 0.07, 0.08);
const MUTED = rgb(0.27, 0.27, 0.3);
const RULE = rgb(0.13, 0.13, 0.15);
const FAINT = rgb(0.77, 0.78, 0.8);
const SHADE = rgb(0.945, 0.953, 0.961);
const BODY = 10;
const LEADING = 13.5;
const LABEL = 8;
const LABEL_LEADING = 10;
const SLOT = 18;
const MULTI_SLOT = 52;

/** Closest characters the standard fonts (WinAnsi) can print. */
const FALLBACKS: Record<string, string> = {
  '☐': '[ ]', '☑': '[x]', '☒': '[x]', '✓': 'x', '✔': 'x', '✗': 'x', '✘': 'x',
  '□': '[ ]', '■': '[x]', '○': 'o', '●': '*', '◦': 'o', '▪': '*',
  '→': '->', '←': '<-', '⇒': '=>', '↔': '<->', '≤': '<=', '≥': '>=', '≠': '!=',
  '−': '-', '‐': '-', '‑': '-', '‒': '-', '―': '-', '′': '\'', '″': '"',
  '‛': '\'', '‟': '"', '⁃': '-', '∙': '*', '≈': '~', '­': '-',
  ' ': ' ', ' ': ' ', ' ': ' ', ' ': ' ', ' ': ' ', ' ': ' ', ' ': ' ', '\t': ' ',
  '​': '', '‌': '', '‍': '', '﻿': '',
};

class Encoder {
  replaced = 0;
  private cache = new Map<string, string>();
  private seen = new Map<string, string>();

  constructor(private font: PDFFont) {}

  /** Text the font can encode; every swapped character is counted, none dropped silently. */
  safe(text: string, keepNewlines = false): string {
    let out = '';
    for (const char of text.normalize('NFC')) {
      if (keepNewlines && char === '\n') {
        out += char;
        continue;
      }
      if (char === '\n' || char === '\r') {
        out += ' ';
        continue;
      }
      let mapped = this.cache.get(char);
      if (mapped === undefined) {
        mapped = this.encodable(char) ? char : this.fallback(char);
        this.cache.set(char, mapped);
      }
      if (mapped !== char) {
        this.replaced += 1;
        if (!this.seen.has(char)) this.seen.set(char, mapped);
      }
      out += mapped;
    }
    return out;
  }

  replacements() {
    return [...this.seen].map(([from, to]) => ({ from, to }));
  }

  private encodable(char: string) {
    try {
      this.font.encodeText(char);
      return true;
    } catch {
      return false;
    }
  }

  private fallback(char: string) {
    if (char in FALLBACKS) return FALLBACKS[char];
    const plain = char.normalize('NFKD').replace(/\p{M}/gu, '');
    if (plain && plain !== char && [...plain].every(part => this.encodable(part))) return plain;
    return '?';
  }
}

interface Unit {
  height: number;
  draw: (page: PDFPage, top: number) => void;
}

interface Laid {
  units: Unit[];
  /** Drawn again at the top of each new page (table headers). */
  repeat?: Unit;
  /** Tables may break between rows; other blocks move whole to the next page. */
  breakable?: boolean;
  after: number;
}

export async function renderPdf(form: RebuiltForm, options: PdfOptions = {}): Promise<PdfResult> {
  const doc = await PDFDocument.create();
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const encoder = new Encoder(regular);
  const pdfForm = doc.getForm();
  const filled = options.mode === 'filled';
  const values = options.values ?? {};
  const names = new Set<string>();
  let fieldCount = 0;

  const uniqueName = (wanted: string | undefined, label: string) => {
    // pdf-lib reads "." as a level in the field tree.
    const base = (wanted || labelToName(label) || 'Field').replace(/\./g, '_').trim() || 'Field';
    let name = base;
    for (let n = 2; names.has(name); n += 1) name = `${base} ${n}`;
    names.add(name);
    return name;
  };
  const textValue = (fieldName?: string) => {
    if (!filled || !fieldName) return '';
    const value = values[fieldName];
    return typeof value === 'string' ? value : '';
  };

  const ctx = { doc, regular, bold, encoder };
  const textField = (page: PDFPage, fieldName: string | undefined, label: string, rect: Rect, multiline: boolean, size = BODY) => {
    const field = pdfForm.createTextField(uniqueName(fieldName, label));
    if (multiline) field.enableMultiline();
    field.addToPage(page, { ...rect, font: regular, borderWidth: 0, borderColor: undefined, backgroundColor: undefined, textColor: INK });
    field.setFontSize(multiline ? Math.min(size, 9) : size);
    const value = textValue(fieldName);
    if (value) field.setText(encoder.safe(multiline ? value : value.replace(/\s*\n\s*/g, ' '), multiline));
    fieldCount += 1;
  };

  const layouts = new Map<Block, Laid>();
  const lay = (block: Block) => {
    let laid = layouts.get(block);
    if (!laid) {
      laid = layoutBlock(block, ctx, {
        textField,
        checkBox: (page, fieldName, label, rect, checked) => {
          const box = pdfForm.createCheckBox(uniqueName(fieldName, label));
          box.addToPage(page, { ...rect, borderWidth: 1, borderColor: RULE, backgroundColor: undefined, textColor: INK });
          if (checked) box.check();
          fieldCount += 1;
        },
        radioGroup: (fieldName, label) => {
          const group = pdfForm.createRadioGroup(uniqueName(fieldName, label));
          fieldCount += 1;
          return group;
        },
        isChecked: (choice, index) => checked(choice, index, filled, values),
        isTicked: fieldName => filled && !!fieldName && values[fieldName] === true,
      });
      layouts.set(block, laid);
    }
    return laid;
  };

  let page = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  let y = TOP;
  let fresh = true;
  const newPage = () => {
    page = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
    y = TOP;
    fresh = true;
  };
  const draw = (unit: Unit) => {
    unit.draw(page, y);
    y -= unit.height;
    fresh = false;
  };
  const fullHeight = TOP - BOTTOM;

  const blocks = form.sections.flatMap(section => {
    const named: Block[] = section.heading
      ? [{ type: 'heading', id: `${section.id}-name`, text: section.heading, level: 2, sourceIds: [] }]
      : [];
    return [...named, ...section.blocks];
  });

  for (let index = 0; index < blocks.length; index += 1) {
    const laid = lay(blocks[index]);
    const total = laid.units.reduce((sum, unit) => sum + unit.height, 0);
    // Headings keep company with the start of what follows.
    let needed = total;
    if (blocks[index].type === 'heading') {
      // The space after each heading counts too, or the heading is left alone at the foot of the page.
      needed += laid.after;
      for (let next = index + 1; next < blocks.length; next += 1) {
        const following = lay(blocks[next]);
        needed += following.units.slice(0, following.breakable ? 2 : following.units.length)
          .reduce((sum, unit) => sum + unit.height, 0);
        if (blocks[next].type !== 'heading') break;
        needed += following.after;
      }
      needed = Math.min(needed, fullHeight);
    } else if (laid.breakable) {
      needed = laid.units.slice(0, 2).reduce((sum, unit) => sum + unit.height, 0);
    }
    if (!fresh && needed > y - BOTTOM && (laid.breakable || total <= fullHeight || blocks[index].type === 'heading')) newPage();
    laid.units.forEach((unit, position) => {
      if (unit.height > y - BOTTOM && !fresh) {
        newPage();
        if (laid.repeat && position > 0) draw(laid.repeat);
      }
      draw(unit);
    });
    y -= laid.after;
  }

  pdfForm.updateFieldAppearances(regular);
  doc.setTitle(encoder.safe(form.title || 'Form'));
  doc.setProducer('PDFManager Modernize');
  doc.setCreator('PDFManager');
  const bytes = await doc.save();
  return {
    bytes,
    pageCount: doc.getPageCount(),
    fieldCount,
    replaced: encoder.replaced,
    replacements: encoder.replacements(),
  };
}

interface Rect { x: number; y: number; width: number; height: number }

interface Context {
  regular: PDFFont;
  bold: PDFFont;
  encoder: Encoder;
}

interface Makers {
  textField: (page: PDFPage, fieldName: string | undefined, label: string, rect: Rect, multiline: boolean, size?: number) => void;
  checkBox: (page: PDFPage, fieldName: string | undefined, label: string, rect: Rect, checked: boolean) => void;
  radioGroup: (fieldName: string | undefined, label: string) => PDFRadioGroup;
  isChecked: (choice: ChoiceBlock, index: number) => boolean;
  isTicked: (fieldName?: string) => boolean;
}

function checked(choice: ChoiceBlock, index: number, filled: boolean, values: FormValues) {
  if (!filled) return false;
  const option = choice.options[index];
  if (option.fieldName) return values[option.fieldName] === true;
  if (!choice.fieldName) return false;
  const value = values[choice.fieldName];
  return typeof value === 'string' && value !== '' && (value === option.value || value === option.label);
}

/** Splits text into lines that fit `width`, breaking long words if needed. */
function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const word of paragraph.split(/ +/).filter(Boolean)) {
      const candidate = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, size) <= width) {
        line = candidate;
        continue;
      }
      if (line) lines.push(line);
      line = word;
      while (font.widthOfTextAtSize(line, size) > width && line.length > 1) {
        let cut = line.length - 1;
        while (cut > 1 && font.widthOfTextAtSize(line.slice(0, cut), size) > width) cut -= 1;
        lines.push(line.slice(0, cut));
        line = line.slice(cut);
      }
    }
    lines.push(line);
  }
  return lines.length ? lines : [''];
}

function drawLines(page: PDFPage, lines: string[], x: number, top: number, size: number, leading: number, font: PDFFont, color = INK) {
  lines.forEach((line, index) => {
    if (line) page.drawText(line, { x, y: top - size - index * leading, size, font, color });
  });
}

function layoutBlock(block: Block, ctx: Context, make: Makers): Laid {
  const { regular, bold, encoder } = ctx;
  switch (block.type) {
    case 'heading': {
      const size = block.level === 1 ? 16 : block.level === 2 ? 12 : 10.5;
      const leading = size * 1.25;
      const before = block.level === 1 ? 4 : block.level === 2 ? 12 : 8;
      const lines = wrap(encoder.safe(block.text), bold, size, WIDTH);
      const ruled = block.level === 2;
      const height = before + lines.length * leading + (ruled ? 6 : 2);
      return {
        after: 4,
        units: [{
          height,
          draw: (page, top) => {
            drawLines(page, lines, MARGIN, top - before, size, leading, bold);
            if (ruled) {
              const lineY = top - before - lines.length * leading - 2;
              page.drawLine({ start: { x: MARGIN, y: lineY }, end: { x: MARGIN + WIDTH, y: lineY }, thickness: 1.2, color: RULE });
            }
          },
        }],
      };
    }
    case 'paragraph': {
      const lines = wrap(encoder.safe(block.text), regular, BODY, WIDTH);
      return {
        after: 7,
        units: lines.map(line => ({ height: LEADING, draw: (page, top) => drawLines(page, [line], MARGIN, top, BODY, LEADING, regular) })),
      };
    }
    case 'field':
      return { after: 6, units: kvUnits([{ label: block.label, fieldName: block.fieldName, kind: block.kind }], 1, ctx, make) };
    case 'kvTable':
      return { after: 6, units: kvUnits(block.rows, block.columns, ctx, make) };
    case 'choice':
      return { after: 8, units: [...choiceUnits(block, ctx, make), ...(block.details?.length ? kvUnits(block.details, 1, ctx, make) : [])] };
    case 'signature':
      return { after: 8, units: [signatureUnit(block, ctx, make)] };
    case 'table':
      return tableLayout(block, ctx, make);
  }
}

function kvUnits(rows: KvRow[], columns: 1 | 2, ctx: Context, make: Makers): Unit[] {
  const gap = 14;
  const units: Unit[] = [];
  const wide = (row?: KvRow) => !row || !row.label || row.kind === 'multiline';
  const pairUnit = (pair: KvRow[], width: number): Unit => {
    const labels = pair.map(row => (row.label ? wrap(ctx.encoder.safe(row.label), ctx.regular, LABEL, width) : []));
    const labelHeight = Math.max(...labels.map(lines => lines.length * LABEL_LEADING));
    const slotHeight = Math.max(...pair.map(row => (row.kind === 'multiline' ? MULTI_SLOT : SLOT)));
    const height = 4 + labelHeight + (labelHeight ? 1 : 0) + slotHeight + 2;
    return {
      height,
      draw: (page, top) => {
        pair.forEach((row, index) => {
          const x = MARGIN + index * (width + gap);
          drawLines(page, labels[index], x, top - 4, LABEL, LABEL_LEADING, ctx.regular, MUTED);
          const own = row.kind === 'multiline' ? MULTI_SLOT : SLOT;
          const bottom = top - height + 2;
          const slotTop = bottom + own;
          if (row.kind === 'multiline') {
            for (let lineY = slotTop - 17; lineY > bottom + 1; lineY -= 17) {
              page.drawLine({ start: { x, y: lineY }, end: { x: x + width, y: lineY }, thickness: 0.4, color: FAINT });
            }
          }
          page.drawLine({ start: { x, y: bottom }, end: { x: x + width, y: bottom }, thickness: 0.8, color: RULE });
          make.textField(page, row.fieldName, row.label, { x, y: bottom + 1, width, height: own - 1 }, row.kind === 'multiline');
        });
      },
    };
  };
  for (let i = 0; i < rows.length; i += 1) {
    if (columns === 2 && !wide(rows[i]) && !wide(rows[i + 1])) {
      units.push(pairUnit([rows[i], rows[i + 1]], (WIDTH - gap) / 2));
      i += 1;
    } else {
      units.push(pairUnit([rows[i]], WIDTH));
    }
  }
  return units;
}

/**
 * A choice as page-sized pieces: the question's lines, then one piece per row of
 * options, the last question line kept with the first row. A choice that fits on a
 * page still moves whole; a longer one breaks between rows instead of running off the page.
 */
function choiceUnits(block: ChoiceBlock, ctx: Context, make: Makers): Unit[] {
  const { regular, encoder } = ctx;
  const box = 9;
  const question = block.question ? wrap(encoder.safe(block.question), regular, BODY, WIDTH) : [];
  // Flow the options left to right, wrapping when the line is full.
  const placed: { index: number; x: number; line: number; label: string[] }[] = [];
  let x = 0;
  let line = 0;
  let lineHeights: number[] = [0];
  block.options.forEach((option, index) => {
    const labelWidth = Math.min(WIDTH - box - 6, regular.widthOfTextAtSize(encoder.safe(option.label), BODY));
    const label = wrap(encoder.safe(option.label), regular, BODY, WIDTH - box - 6);
    const width = box + 5 + labelWidth;
    if (x > 0 && x + width > WIDTH) {
      x = 0;
      line += 1;
      lineHeights.push(0);
    }
    placed.push({ index, x, line, label });
    lineHeights[line] = Math.max(lineHeights[line], label.length * LEADING);
    x += width + 18;
  });
  if (!block.options.length) lineHeights = [];

  // One radio group for every row, made when the first row is drawn.
  let group: PDFRadioGroup | undefined;
  let grouped = false;
  const radioGroup = () => {
    if (!grouped) {
      grouped = true;
      group = !block.multiple && block.options.length ? make.radioGroup(block.fieldName, block.question || block.options[0]?.label || 'Choice') : undefined;
    }
    return group;
  };
  const used = new Set<string>();
  const drawRow = (page: PDFPage, rowTop: number, row: number) => {
    const radios = radioGroup();
    for (const item of placed) {
      if (item.line !== row) continue;
      const option = block.options[item.index];
      const bx = MARGIN + item.x;
      const by = rowTop - BODY + 0.5;
      drawLines(page, item.label, bx + box + 5, rowTop, BODY, LEADING, regular);
      const rect = { x: bx, y: by - 1, width: box, height: box };
      const on = make.isChecked(block, item.index);
      if (radios) {
        let value = encoder.safe(option.value || option.label || `Option ${item.index + 1}`).trim() || `Option ${item.index + 1}`;
        for (let n = 2; used.has(value); n += 1) value = `${option.value || option.label} ${n}`;
        used.add(value);
        radios.addOptionToPage(value, page, { ...rect, borderWidth: 1, borderColor: RULE, backgroundColor: undefined, textColor: INK });
        if (on) radios.select(value);
      } else {
        make.checkBox(page, option.fieldName, option.label || block.question, rect, on);
      }
    }
  };

  const units: Unit[] = [];
  question.forEach((text, index) => {
    const before = index === 0 ? 2 : 0;
    const last = index === question.length - 1;
    const firstRow = last && lineHeights.length ? lineHeights[0] + 3 : 0;
    units.push({
      height: before + LEADING + (last ? 3 : 0) + firstRow,
      draw: (page, top) => {
        drawLines(page, [text], MARGIN, top - before, BODY, LEADING, regular);
        if (firstRow) drawRow(page, top - before - LEADING - 3, 0);
      },
    });
  });
  lineHeights.forEach((height, row) => {
    if (row === 0 && question.length) return;
    const before = row === 0 ? 2 : 0;
    units.push({ height: before + height + 3, draw: (page, top) => drawRow(page, top - before, row) });
  });
  return units;
}

function signatureUnit(block: SignatureBlock, ctx: Context, make: Makers): Unit {
  const dateWidth = WIDTH * 0.32;
  const signWidth = WIDTH - dateWidth - WIDTH * 0.06;
  const lineHeight = 24;
  const caption = wrap(ctx.encoder.safe(block.label), ctx.regular, LABEL, signWidth);
  const dateCaption = wrap(ctx.encoder.safe(block.dateLabel || 'Date'), ctx.regular, LABEL, dateWidth);
  const captionHeight = Math.max(caption.length, dateCaption.length) * LABEL_LEADING;
  const before = 14;
  const height = before + lineHeight + 3 + captionHeight;
  return {
    height,
    draw: (page, top) => {
      const lineY = top - before - lineHeight;
      const dateX = MARGIN + WIDTH - dateWidth;
      page.drawLine({ start: { x: MARGIN, y: lineY }, end: { x: MARGIN + signWidth, y: lineY }, thickness: 0.9, color: RULE });
      page.drawLine({ start: { x: dateX, y: lineY }, end: { x: dateX + dateWidth, y: lineY }, thickness: 0.9, color: RULE });
      drawLines(page, caption, MARGIN, lineY - 2, LABEL, LABEL_LEADING, ctx.regular, MUTED);
      drawLines(page, dateCaption, dateX, lineY - 2, LABEL, LABEL_LEADING, ctx.regular, MUTED);
      make.textField(page, block.fieldName, block.label, { x: MARGIN, y: lineY + 1, width: signWidth, height: lineHeight - 2 }, false, 12);
      make.textField(page, block.dateFieldName, block.dateLabel || 'Date', { x: dateX, y: lineY + 1, width: dateWidth, height: lineHeight - 6 }, false);
    },
  };
}

function tableLayout(block: TableBlock, ctx: Context, make: Makers): Laid {
  const { regular, bold, encoder } = ctx;
  const count = Math.max(1, block.headers.length, ...block.rows.map(row => row.length));
  const width = WIDTH / count;
  const pad = 4;
  const size = 9;
  const leading = 11.5;
  const cellLines = (text: string, font: PDFFont) => wrap(encoder.safe(text), font, size, width - pad * 2);
  const grid = (page: PDFPage, top: number, height: number, fill = false) => {
    if (fill) page.drawRectangle({ x: MARGIN, y: top - height, width: WIDTH, height, color: SHADE });
    page.drawRectangle({ x: MARGIN, y: top - height, width: WIDTH, height, borderColor: RULE, borderWidth: 0.7 });
    for (let column = 1; column < count; column += 1) {
      const x = MARGIN + column * width;
      page.drawLine({ start: { x, y: top }, end: { x, y: top - height }, thickness: 0.7, color: RULE });
    }
  };
  const hasHeader = block.headers.some(Boolean);
  const headerLines = Array.from({ length: count }, (_, index) => cellLines(block.headers[index] ?? '', bold));
  const headerHeight = Math.max(...headerLines.map(lines => lines.length)) * leading + pad * 2;
  const header: Unit | undefined = hasHeader ? {
    height: headerHeight,
    draw: (page, top) => {
      grid(page, top, headerHeight, true);
      headerLines.forEach((lines, index) => drawLines(page, lines, MARGIN + index * width + pad, top - pad, size, leading, bold));
    },
  } : undefined;
  const rows: Unit[] = block.rows.map(row => {
    const lines = Array.from({ length: count }, (_, index) => {
      const cell = row[index];
      return cell && cell.text !== undefined ? cellLines(cell.text, regular) : [];
    });
    const height = Math.max(22, Math.max(...lines.map(item => item.length)) * leading + pad * 2);
    return {
      height,
      draw: (page, top) => {
        grid(page, top, height);
        row.slice(0, count).forEach((cell, index) => {
          const x = MARGIN + index * width;
          if (cell.text !== undefined) {
            drawLines(page, lines[index], x + pad, top - pad, size, leading, regular);
          } else if (cell.tick) {
            const side = 9;
            const rect = { x: x + pad, y: top - height / 2 - side / 2, width: side, height: side };
            make.checkBox(page, cell.fieldName, block.headers[index] || 'Tick', rect, make.isTicked(cell.fieldName));
          } else {
            make.textField(page, cell.fieldName, block.headers[index] ?? '', { x: x + 1.5, y: top - height + 1.5, width: width - 3, height: height - 3 },
              cell.kind === 'multiline' || height > 30, size);
          }
        });
      },
    };
  });
  return { units: header ? [header, ...rows] : rows, repeat: header, breakable: true, after: 10 };
}
