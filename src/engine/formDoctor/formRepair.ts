// Form repair: fixes the structural faults that make scanned-then-"fillable"
// forms miserable to fill in. Works on any PDF with an AcroForm; pages may also
// come with a layout (text and lines) so boxes can be named and added.
import {
  PDFArray, PDFCheckBox, PDFDict, PDFDocument, PDFName, PDFNumber, PDFPage, PDFRef,
  PDFTextField, PDFRadioGroup, rgb, type PDFField, type PDFForm,
} from 'pdf-lib';
import { groupLines, labelToName, phrases, splitRun, type PageLayout, type Piece } from './layout';
import { measureText } from './measure';

export interface RepairOptions {
  /** Rename boxes after the label printed next to them. */
  renameFields?: boolean;
  /** Add text boxes on blank lines that have none (needs layouts with lines). */
  addMissingFields?: boolean;
  /** Text size for boxes whose size was "auto" and that are taller than a line. */
  textSize?: number;
}

export interface RepairReport {
  splitShared: number;
  yesNoGroups: number;
  tinyToCheckbox: number;
  renamed: number;
  added: number;
  pagesReordered: number;
  notes: string[];
}

interface Rect { x: number; y: number; width: number; height: number }
interface LinePiece { piece: Piece; y: number; size: number }

const YES = /^(yes|y|si)$/i;
const NO = /^(no|n)$/i;

export async function repairForm(
  bytes: Uint8Array, layouts: (PageLayout | undefined)[] = [], options: RepairOptions = {},
): Promise<{ bytes: Uint8Array; report: RepairReport }> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const result = await repairDocument(doc, layouts, options);
  return { bytes: await doc.save({ useObjectStreams: false }), report: result };
}

/** Repairs an already-loaded document in place. */
export async function repairDocument(
  doc: PDFDocument, layouts: (PageLayout | undefined)[] = [], options: RepairOptions = {},
): Promise<RepairReport> {
  const { renameFields = true, addMissingFields = true, textSize = 10 } = options;
  const report: RepairReport = { splitShared: 0, yesNoGroups: 0, tinyToCheckbox: 0, renamed: 0, added: 0, pagesReordered: 0, notes: [] };
  const acro = doc.catalog.lookup(PDFName.of('AcroForm'));
  if (acro instanceof PDFDict && acro.has(PDFName.of('XFA'))) {
    // Dynamic XFA forms keep their real layout elsewhere; editing the AcroForm half breaks them.
    acro.delete(PDFName.of('XFA'));
    report.notes.push('Removed the XFA copy of the form so every reader shows the same boxes.');
  }
  normalizeRects(doc);
  const form = doc.getForm();
  const pages = doc.getPages();
  const pageOf = widgetPages(pages);
  const pieces = layouts.map(layout => layout ? layoutPieces(layout) : []);
  const used = new Set(form.getFields().map(field => field.getName()));
  const uniqueName = (wanted: string, current?: string) => {
    let name = wanted || 'Field';
    for (let n = 2; used.has(name) && name !== current; n += 1) name = `${wanted} ${n}`;
    if (current) used.delete(current);
    used.add(name);
    return name;
  };

  // 1. One box per field: shared fields copy whatever is typed into every box.
  for (const field of form.getFields()) {
    const widgets = field.acroField.getWidgets();
    if (widgets.length < 2) continue;
    if (!(field instanceof PDFTextField) && !(field instanceof PDFCheckBox)) continue;
    const base = field.getName();
    const places = widgets.map(widget => ({ rect: widget.getRectangle(), page: pageOf(widget, field) }));
    if (places.some(place => !place.page)) continue;
    const multiline = field instanceof PDFTextField && field.isMultiline();
    removeField(form, field);
    used.delete(base);
    places.forEach((place, index) => {
      const name = uniqueName(index === 0 ? base : `${base} ${index + 1}`);
      if (field instanceof PDFTextField) {
        const text = form.createTextField(name);
        if (multiline) text.enableMultiline();
        text.addToPage(place.page!, { ...place.rect, ...plainBox });
        text.setFontSize(Math.min(textSize, Math.max(6, place.rect.height - 3)));
      } else {
        form.createCheckBox(name).addToPage(place.page!, { ...place.rect, ...tickBox });
      }
    });
    report.splitShared += 1;
  }

  // 2. A text box drawn over a "[ ]" is really a tick box.
  for (const field of form.getFields()) {
    if (!(field instanceof PDFTextField)) continue;
    const widgets = field.acroField.getWidgets();
    if (widgets.length !== 1) continue;
    const rect = widgets[0].getRectangle();
    const page = pageOf(widgets[0], field);
    const ratio = rect.width / rect.height;
    if (!page || rect.width > 20 || rect.height > 22 || ratio < 0.45 || ratio > 2.2) continue;
    const name = field.getName();
    removeField(form, field);
    form.createCheckBox(name).addToPage(page, { ...rect, ...tickBox });
    report.tinyToCheckbox += 1;
  }

  // 3. Add boxes where the page shows a blank or a "[ ]" but the form has none.
  if (addMissingFields) {
    layouts.forEach((layout, index) => {
      if (!layout || !pages[index]) return;
      const existing = widgetRects(form, pages[index], pageOf);
      for (const rect of tickMarks(pieces[index], existing)) {
        const label = labelToName(textRightOf(pieces[index], rect) || textLeftOf(pieces[index], rect));
        form.createCheckBox(uniqueName(label || `Page ${index + 1} box`)).addToPage(pages[index], { ...rect, ...tickBox });
        existing.push(rect);
        report.added += 1;
      }
      for (const rect of blankLines(layout, pieces[index], existing)) {
        const label = labelToName(textLeftOf(pieces[index], rect));
        const text = form.createTextField(uniqueName(label || `Page ${index + 1} line`));
        text.addToPage(pages[index], { ...rect, ...plainBox });
        text.setFontSize(Math.min(textSize, Math.max(6, rect.height - 3)));
        report.added += 1;
      }
    });
  }

  // 4. Yes / No pairs become one choice, so both can't be ticked.
  const checks = form.getFields().flatMap(field => {
    if (!(field instanceof PDFCheckBox)) return [];
    const widgets = field.acroField.getWidgets();
    if (widgets.length !== 1) return [];
    const page = pageOf(widgets[0], field);
    if (!page) return [];
    const rect = widgets[0].getRectangle();
    const index = pages.indexOf(page);
    const right = textRightOf(pieces[index] ?? [], rect);
    const name = field.getName();
    const answer = YES.test(right) || /\byes$/i.test(name) ? 'Yes' : NO.test(right) || /\bno$/i.test(name) ? 'No' : '';
    return [{ field, page, index, rect, answer }];
  });
  const taken = new Set<PDFCheckBox>();
  for (const yes of checks.filter(check => check.answer === 'Yes')) {
    const partner = checks
      .filter(check => check.answer === 'No' && check.index === yes.index && !taken.has(check.field) &&
        Math.abs(center(check.rect).y - center(yes.rect).y) < Math.max(yes.rect.height, check.rect.height) * 0.9 &&
        Math.abs(check.rect.x - yes.rect.x) < 240)
      .sort((a, b) => Math.abs(a.rect.x - yes.rect.x) - Math.abs(b.rect.x - yes.rect.x))[0];
    if (!partner || taken.has(yes.field)) continue;
    taken.add(yes.field);
    taken.add(partner.field);
    const first = yes.rect.x <= partner.rect.x ? yes : partner;
    const question = renameFields ? labelToName(textLeftOf(pieces[yes.index] ?? [], first.rect)) : '';
    const fallback = yes.field.getName().replace(/[\s_-]*yes$/i, '').trim();
    const before = [yes.field.getName(), partner.field.getName()];
    removeField(form, yes.field);
    removeField(form, partner.field);
    before.forEach(name => used.delete(name));
    const group = form.createRadioGroup(uniqueName(question || fallback || 'Yes or no'));
    group.addOptionToPage('Yes', yes.page, { ...yes.rect, ...tickBox });
    group.addOptionToPage('No', partner.page, { ...partner.rect, ...tickBox });
    report.yesNoGroups += 1;
  }

  // 5. Names that say what the box is for.
  if (renameFields) {
    const named: { rect: Rect; name: string; page: number }[] = [];
    const ordered = form.getFields().flatMap(field => {
      const widget = field.acroField.getWidgets()[0];
      const page = widget && pageOf(widget, field);
      return page ? [{ field, rect: widget.getRectangle(), page: pages.indexOf(page) }] : [];
    }).sort((a, b) => a.page - b.page || b.rect.y + b.rect.height - (a.rect.y + a.rect.height) || a.rect.x - b.rect.x);
    for (const { field, rect, page } of ordered) {
      const current = field.getName();
      let label = '';
      if (field instanceof PDFRadioGroup) {
        named.push({ rect, name: current, page });
        continue;
      }
      if (field instanceof PDFCheckBox) label = textRightOf(pieces[page] ?? [], rect) || textLeftOf(pieces[page] ?? [], rect);
      else label = textLeftOf(pieces[page] ?? [], rect);
      let name = labelToName(label);
      if (!name && field instanceof PDFTextField) name = labelToName(textBelow(pieces[page] ?? [], rect));
      if (!name && field instanceof PDFTextField) {
        const above = named.filter(item => item.page === page && item.rect.y > rect.y && item.rect.y - rect.y < 30 &&
          overlap(item.rect.x, item.rect.x + item.rect.width, rect.x, rect.x + rect.width) > rect.width * 0.4)
          .sort((a, b) => a.rect.y - b.rect.y)[0];
        if (above) name = `${above.name.replace(/ \(line \d+\)$/, '')} (line ${lineNumber(above.name) + 1})`;
      }
      if (name && name !== current && !/^page \d+ (line|box)/i.test(name)) {
        const unique = uniqueName(name, current);
        field.acroField.setPartialName(unique);
        report.renamed += 1;
        named.push({ rect, name: unique, page });
      } else {
        named.push({ rect, name: current, page });
      }
    }
  }

  // 6. Readable text: "auto" size in a tall box makes huge letters.
  for (const field of form.getFields()) {
    if (!(field instanceof PDFTextField)) continue;
    const da = field.acroField.getDefaultAppearance() ?? '';
    const height = field.acroField.getWidgets()[0]?.getRectangle().height ?? 0;
    if (/\b0(\.0+)?\s+Tf/.test(da) && height > 18) field.setFontSize(textSize);
  }

  // 7. Tab moves in reading order.
  for (const page of pages) {
    const annots = page.node.Annots();
    if (!annots || annots.size() < 2) continue;
    const entries = annots.asArray().map(ref => {
      const dict = doc.context.lookup(ref);
      const rect = dict instanceof PDFDict ? dict.lookup(PDFName.of('Rect')) : undefined;
      const values = rect instanceof PDFArray ? rect.asArray().map(value => (value as PDFNumber).asNumber()) : [0, 0, 0, 0];
      return { ref, top: Math.max(values[1], values[3]), left: Math.min(values[0], values[2]), height: Math.abs(values[3] - values[1]) };
    });
    const sorted = [...entries].sort((a, b) =>
      Math.abs(a.top - b.top) <= Math.max(4, Math.min(a.height, b.height) * 0.6) ? a.left - b.left : b.top - a.top);
    if (sorted.some((entry, index) => entry !== entries[index])) report.pagesReordered += 1;
    page.node.set(PDFName.of('Annots'), doc.context.obj(sorted.map(entry => entry.ref)));
    page.node.set(PDFName.of('Tabs'), PDFName.of('R'));
  }

  const acroForm = doc.catalog.lookup(PDFName.of('AcroForm'), PDFDict);
  // Leftovers from e-signature services break other readers' signing tools.
  for (const key of ['ADBE_EchoSign']) acroForm.delete(PDFName.of(key));
  // Every box gets a real appearance on save; asking readers to redraw them
  // makes some (Poppler, Preview) hide tick boxes instead.
  acroForm.delete(PDFName.of('NeedAppearances'));
  return report;
}

const plainBox = { borderWidth: 0, borderColor: undefined, backgroundColor: undefined } as const;
const tickBox = { borderWidth: 1, borderColor: rgb(0, 0, 0), backgroundColor: undefined } as const;

/**
 * pdf-lib's own removeField fails on widgets without an appearance, which
 * scanned forms often have, so this removes the objects directly.
 */
function removeField(form: PDFForm, field: PDFField) {
  const { context } = form.doc;
  const refs = new Set<PDFRef>([field.ref]);
  const kids = field.acroField.dict.lookup(PDFName.of('Kids'));
  if (kids instanceof PDFArray) for (const kid of kids.asArray()) if (kid instanceof PDFRef) refs.add(kid);
  for (const page of form.doc.getPages()) for (const ref of refs) page.node.removeAnnot(ref);
  form.acroForm.removeField(field.acroField);
  for (const ref of refs) context.delete(ref);
}

function lineNumber(name: string) {
  const match = / \(line (\d+)\)$/.exec(name);
  return match ? Number(match[1]) : 1;
}

function center(rect: Rect) {
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
}

function overlap(a1: number, a2: number, b1: number, b2: number) {
  return Math.max(0, Math.min(a2, b2) - Math.max(a1, b1));
}

/** Rect entries stored as indirect numbers trip pdf-lib; make them plain. */
function normalizeRects(doc: PDFDocument) {
  for (const page of doc.getPages()) {
    const annots = page.node.Annots();
    if (!annots) continue;
    for (const ref of annots.asArray()) {
      const dict = doc.context.lookup(ref);
      if (!(dict instanceof PDFDict)) continue;
      const rect = dict.lookup(PDFName.of('Rect'));
      if (!(rect instanceof PDFArray)) continue;
      const numbers = rect.asArray().map(value => doc.context.lookup(value));
      if (numbers.every(value => value instanceof PDFNumber)) {
        dict.set(PDFName.of('Rect'), doc.context.obj(numbers.map(value => (value as PDFNumber).asNumber())));
      }
      // Widgets that forgot which page they are on.
      if (!dict.has(PDFName.of('P')) && ref instanceof PDFRef) dict.set(PDFName.of('P'), page.ref);
    }
  }
}

function widgetPages(pages: PDFPage[]) {
  const byRef = new Map<PDFRef, PDFPage>();
  for (const page of pages) {
    for (const ref of page.node.Annots()?.asArray() ?? []) if (ref instanceof PDFRef) byRef.set(ref, page);
  }
  return (widget: { dict: PDFDict; P(): PDFRef | undefined }, field: PDFField) => {
    const pageRef = widget.P();
    const direct = pageRef && pages.find(page => page.ref === pageRef);
    if (direct) return direct;
    for (const [ref, page] of byRef) {
      if (field.doc.context.lookup(ref) === widget.dict) return page;
    }
    return undefined;
  };
}

function widgetRects(form: PDFForm, page: PDFPage, pageOf: ReturnType<typeof widgetPages>) {
  return form.getFields().flatMap(field => field.acroField.getWidgets()
    .filter(widget => pageOf(widget, field) === page)
    .map(widget => widget.getRectangle()));
}

export function layoutPieces(layout: PageLayout): LinePiece[] {
  // Scanner output comes word by word; labels read better as phrases.
  return groupLines(layout.text).flatMap(phrases).flatMap(run => splitRun(run, text => measureText(text, run.size))
    .map(piece => ({ piece, y: run.y, size: run.size })));
}

function sameLine(item: LinePiece, rect: Rect) {
  return item.y >= rect.y - 4 && item.y <= rect.y + Math.min(Math.max(rect.height, 8), 12) * 0.7;
}

/** A caption printed under a line, like "Applicant signature" or "Date". */
export function textBelow(pieces: LinePiece[], rect: Rect) {
  const under = pieces
    .filter(item => item.piece.kind === 'text' && item.y < rect.y - 2 && rect.y - item.y < 16 &&
      item.piece.x >= rect.x - 6 && item.piece.x < rect.x + rect.width * 0.6)
    .sort((a, b) => b.y - a.y || a.piece.x - b.piece.x)[0];
  return under && under.piece.kind === 'text' ? under.piece.text : '';
}

/** The printed words just left of a box, read back to the previous blank or box. */
export function textLeftOf(pieces: LinePiece[], rect: Rect) {
  const candidates = pieces
    .filter(item => sameLine(item, rect) && item.piece.x < rect.x - 2 &&
      item.piece.x + item.piece.width <= rect.x + 25 && rect.x - (item.piece.x + item.piece.width) < 180)
    .sort((a, b) => b.piece.x - a.piece.x);
  const words: string[] = [];
  let edge = rect.x;
  for (const item of candidates) {
    if (item.piece.kind !== 'text') {
      if (words.length) break;
      edge = item.piece.x;
      continue;
    }
    if (edge - (item.piece.x + item.piece.width) > Math.max(12, item.size * 1.5) && words.length) break;
    words.unshift(item.piece.text);
    edge = item.piece.x;
  }
  return words.join(' ');
}

/** The printed word just right of a box, like the "yes" in "[ ] yes". */
export function textRightOf(pieces: LinePiece[], rect: Rect) {
  const right = rect.x + rect.width;
  const next = pieces
    .filter(item => sameLine(item, rect) && item.piece.kind === 'text' && item.piece.x >= right - 6 && item.piece.x - right < 30)
    .sort((a, b) => a.piece.x - b.piece.x)[0];
  if (!next || next.piece.kind !== 'text') return '';
  return next.piece.text.split(/\s+/)[0].replace(/[^\p{L}]/gu, '') || next.piece.text;
}

/** "[ ]" marks in the printed text that have no tick box over them. */
export function tickMarks(pieces: LinePiece[], boxes: Rect[]): Rect[] {
  const found: Rect[] = [];
  for (const { piece, y, size } of pieces) {
    if (piece.kind !== 'box') continue;
    const side = Math.max(7, Math.min(14, size * 0.8));
    const rect = { x: piece.x + piece.width / 2 - side / 2, y: y - size * 0.12, width: side, height: side };
    const hit = boxes.concat(found).some(box => overlap(box.x, box.x + box.width, rect.x, rect.x + side) > side * 0.3 &&
      overlap(box.y, box.y + box.height, rect.y, rect.y + side) > side * 0.3);
    if (!hit) found.push(rect);
  }
  return found;
}

/** Long empty lines with no text sitting on them and no box over them. */
export function blankLines(layout: PageLayout, pieces: LinePiece[], boxes: Rect[]): Rect[] {
  const verticals = layout.rules.filter(rule => rule.x1 === rule.x2);
  const found: Rect[] = [];
  const lines = layout.rules
    .filter(rule => rule.y1 === rule.y2 && rule.x2 - rule.x1 >= 36 && rule.thickness < 3)
    .sort((a, b) => b.y1 - a.y1 || a.x1 - b.x1);
  for (const rule of lines) {
    const length = rule.x2 - rule.x1;
    const y = rule.y1;
    const written = pieces.filter(item => item.piece.kind === 'text' && item.y - y > -3 && item.y - y < 9)
      .reduce((sum, item) => sum + overlap(item.piece.x, item.piece.x + item.piece.width, rule.x1, rule.x2), 0);
    if (written > length * 0.25) continue;
    const covered = boxes.concat(found).some(box => box.y < y + 16 && box.y + box.height > y - 3 &&
      overlap(box.x, box.x + box.width, rule.x1, rule.x2) > Math.min(length, box.width) * 0.3);
    if (covered) continue;
    // A line inside a table grid is a border, not a blank.
    if (verticals.some(v => v.x1 > rule.x1 + 6 && v.x1 < rule.x2 - 6 && Math.min(v.y1, v.y2) <= y + 2 && Math.max(v.y1, v.y2) >= y - 2)) continue;
    const ceiling = pieces.filter(item => item.y > y + 4 &&
      overlap(item.piece.x, item.piece.x + item.piece.width, rule.x1, rule.x2) > 0)
      .reduce((lowest, item) => Math.min(lowest, item.y - item.size * 0.25), y + 16);
    const height = Math.max(9, Math.min(15, ceiling - y - 1));
    found.push({ x: rule.x1 + 1, y: y + rule.thickness / 2 + 0.5, width: length - 2, height });
  }
  return found;
}

export function describeRepair(report: RepairReport) {
  const lines: string[] = [];
  if (report.splitShared) lines.push(`${report.splitShared} linked ${report.splitShared === 1 ? 'box was' : 'boxes were'} split so each spot holds its own answer.`);
  if (report.yesNoGroups) lines.push(`${report.yesNoGroups} yes/no ${report.yesNoGroups === 1 ? 'question now takes' : 'questions now take'} one answer.`);
  if (report.tinyToCheckbox) lines.push(`${report.tinyToCheckbox} tiny text ${report.tinyToCheckbox === 1 ? 'box became a tick box' : 'boxes became tick boxes'}.`);
  if (report.added) lines.push(`${report.added} missing ${report.added === 1 ? 'box was' : 'boxes were'} added on blank lines.`);
  if (report.renamed) lines.push(`${report.renamed} ${report.renamed === 1 ? 'box was' : 'boxes were'} renamed after ${report.renamed === 1 ? 'its' : 'their'} printed label.`);
  if (report.pagesReordered) lines.push(`Tab order fixed on ${report.pagesReordered} ${report.pagesReordered === 1 ? 'page' : 'pages'}.`);
  return lines.concat(report.notes);
}

