// Writes the user's answers into a private copy of a form: values, auto-fit
// font sizes, fresh appearances, and (for flattened copies) burning the boxes
// into the page. Shared by both export paths.
import {
  PDFArray, PDFCheckBox, PDFDict, PDFDocument, PDFDropdown, PDFFont, PDFName, PDFNumber, PDFOptionList,
  PDFPage, PDFRadioGroup, PDFRef, PDFStream, PDFString, PDFHexString, PDFTextField, StandardFonts,
  concatTransformationMatrix, drawObject, popGraphicsState, pushGraphicsState, type PDFField,
} from 'pdf-lib';
import { sanitizeForms, registerFormFont, emptySanitizeReport, type SanitizeReport } from './sanitize';
import { fitAcrossBoxes, fontSizeFromStyle, withFontSize } from './autoFit';

export interface FillReport {
  /** Fields in the form after repairs. */
  fieldCount: number;
  /** Fields whose answer changed. */
  changed: number;
  /** Text boxes drawn smaller than their own size so the answer fits. */
  shrunk: number;
  /** Answers too long for their box even at the smallest size. */
  overflowing: string[];
  /** Fields whose answer could not be drawn. */
  failed: string[];
  /** Characters the standard font can't show, replaced with "?". */
  replacedChars: number;
  sanitize: SanitizeReport;
}

const N = (name: string) => PDFName.of(name);

export function hasAcroForm(doc: PDFDocument) {
  try {
    return doc.catalog.lookup(N('AcroForm')) instanceof PDFDict;
  } catch {
    return false;
  }
}

/** Replaces characters the font can't encode (anything outside WinAnsi for Helvetica). */
export function encodable(text: string, font: PDFFont): { text: string; replaced: number } {
  let replaced = 0;
  let out = '';
  for (const char of text) {
    if (char === '\n' || char === '\r' || char === '\t') {
      out += char;
      continue;
    }
    try {
      font.encodeText(char);
      out += char;
    } catch {
      out += '?';
      replaced += 1;
    }
  }
  return { text: out, replaced };
}

function styleOf(dict: PDFDict): string | undefined {
  const value = dict.lookup(N('DA'));
  return value instanceof PDFString || value instanceof PDFHexString ? value.decodeText() : undefined;
}

function widgetBox(dict: PDFDict) {
  const rect = dict.lookup(N('Rect'));
  const values = rect instanceof PDFArray ? rect.asArray().map(value => (value instanceof PDFNumber ? value.asNumber() : 0)) : [];
  if (values.length < 4) return { width: 0, height: 0 };
  let width = Math.abs(values[2] - values[0]);
  let height = Math.abs(values[3] - values[1]);
  const mk = dict.lookup(N('MK'));
  const rotation = mk instanceof PDFDict ? mk.lookup(N('R')) : undefined;
  if (rotation instanceof PDFNumber && Math.abs(rotation.asNumber()) % 180 === 90) [width, height] = [height, width];
  return { width, height };
}

function setValue(field: PDFField, value: string | boolean, font: PDFFont, report: FillReport) {
  if (field instanceof PDFTextField) {
    if (typeof value !== 'string') return;
    const maxLength = field.getMaxLength();
    const limited = maxLength !== undefined && value.length > maxLength ? value.slice(0, maxLength) : value;
    const { text, replaced } = encodable(limited, font);
    if (text === (field.getText() ?? '')) return;
    report.replacedChars += replaced;
    field.setText(text);
    report.changed += 1;
  } else if (field instanceof PDFCheckBox) {
    if (typeof value !== 'boolean' || value === field.isChecked()) return;
    if (value) field.check();
    else field.uncheck();
    report.changed += 1;
  } else if (field instanceof PDFRadioGroup) {
    if (typeof value !== 'string' || value === (field.getSelected() ?? '')) return;
    if (!value) field.clear();
    else if (field.getOptions().includes(value)) field.select(value);
    else return;
    report.changed += 1;
  } else if (field instanceof PDFDropdown || field instanceof PDFOptionList) {
    if (typeof value !== 'string' || value === (field.getSelected()[0] ?? '')) return;
    if (!value) field.clear();
    else field.select(encodable(value, font).text);
    report.changed += 1;
  }
}

/** Fits every text answer into its boxes (smallest size across a field's boxes). */
function fitAnswers(doc: PDFDocument, fields: PDFField[], font: PDFFont, report: FillReport) {
  const acroForm = doc.catalog.lookup(N('AcroForm'));
  const formStyle = acroForm instanceof PDFDict ? styleOf(acroForm) : undefined;
  for (const field of fields) {
    if (!(field instanceof PDFTextField) || field.isCombed()) continue;
    const text = field.getText() ?? '';
    if (!text) continue;
    try {
      const fieldStyle = styleOf(field.acroField.dict) ?? formStyle;
      const widgets = field.acroField.getWidgets();
      const boxes = widgets.map(widget => ({
        ...widgetBox(widget.dict),
        maxSize: fontSizeFromStyle(styleOf(widget.dict)) ?? fontSizeFromStyle(fieldStyle),
      })).filter(box => box.width > 0 && box.height > 0);
      if (!boxes.length) continue;
      const fit = fitAcrossBoxes(text, boxes, { font, multiline: field.isMultiline() });
      if (fit.overflow) report.overflowing.push(field.getName());
      if (fit.size < fit.maxSize) report.shrunk += 1;
      // Keep the box's own size when it already fits; only ever shrink.
      const unchanged = boxes.every(box => (box.maxSize ?? 0) > 0 && box.maxSize === fit.size);
      if (unchanged) continue;
      field.setFontSize(fit.size);
      for (const widget of widgets) {
        const own = styleOf(widget.dict);
        if (own && fontSizeFromStyle(own) !== undefined) widget.dict.set(N('DA'), PDFString.of(withFontSize(own, fit.size)));
      }
    } catch {
      // A box we can't measure keeps pdf-lib's own sizing.
    }
  }
}

/**
 * Repairs the form, writes the answers, fits text and draws fresh appearances.
 * Only fields whose answer changed, text fields with an answer and boxes
 * without any appearance are redrawn; everything else keeps its original look.
 */
export async function fillForm(doc: PDFDocument, values: Record<string, string | boolean>): Promise<FillReport> {
  const report: FillReport = {
    fieldCount: 0, changed: 0, shrunk: 0, overflowing: [], failed: [], replacedChars: 0, sanitize: emptySanitizeReport(),
  };
  report.sanitize = sanitizeForms(doc);
  if (!hasAcroForm(doc)) return report;
  let fields: PDFField[];
  try {
    fields = doc.getForm().getFields();
  } catch {
    return report;
  }
  report.fieldCount = fields.length;
  if (!fields.length) return report;
  const font = await doc.embedFont(StandardFonts.Helvetica);

  for (const field of fields) {
    let name = '';
    try {
      name = field.getName();
      if (!(name in values)) continue;
      setValue(field, values[name], font, report);
    } catch {
      report.failed.push(name || 'Unnamed box');
    }
  }
  fitAnswers(doc, fields, font, report);

  for (const field of fields) {
    try {
      if (field.needsAppearancesUpdate()) field.defaultUpdateAppearances(font);
    } catch {
      let name = 'Unnamed box';
      try { name = field.getName(); } catch { /* keep the placeholder */ }
      if (!report.failed.includes(name)) report.failed.push(name);
    }
  }
  // pdf-lib names the font in each redrawn box's style; list it so readers that
  // redraw boxes find it.
  registerFormFont(doc, font.name, font.ref);
  const acroForm = doc.catalog.lookup(N('AcroForm'), PDFDict);
  // Boxes now carry real appearances; only ask readers to redraw if some failed.
  if (report.failed.length) acroForm.set(N('NeedAppearances'), doc.context.obj(true));
  else acroForm.delete(N('NeedAppearances'));
  return report;
}

function numbersOf(doc: PDFDocument, value: unknown, fallback: number[]): number[] {
  const array = value instanceof PDFRef ? doc.context.lookup(value) : value;
  if (!(array instanceof PDFArray)) return fallback;
  const numbers = array.asArray().map(item => {
    const resolved = item instanceof PDFRef ? doc.context.lookup(item) : item;
    return resolved instanceof PDFNumber ? resolved.asNumber() : NaN;
  });
  return numbers.length === fallback.length && numbers.every(Number.isFinite) ? numbers : fallback;
}

/** The appearance a box shows right now, as an indirect form XObject. */
function currentAppearance(doc: PDFDocument, widget: PDFDict): PDFRef | undefined {
  const ap = widget.lookup(N('AP'));
  if (!(ap instanceof PDFDict)) return undefined;
  let normal = ap.get(N('N'));
  let resolved = normal instanceof PDFRef ? doc.context.lookup(normal) : normal;
  if (resolved instanceof PDFDict && !(resolved instanceof PDFStream)) {
    const state = widget.lookup(N('AS'));
    normal = (state instanceof PDFName ? resolved.get(state) : undefined) ?? resolved.get(N('Off'));
    resolved = normal instanceof PDFRef ? doc.context.lookup(normal) : normal;
  }
  if (!(resolved instanceof PDFStream)) return undefined;
  return normal instanceof PDFRef ? normal : doc.context.register(resolved);
}

/** Draws a form XObject into the box the way readers do (PDF 32000-1, 12.5.5). */
function drawAppearance(doc: PDFDocument, page: PDFPage, ref: PDFRef, rect: number[]) {
  const stream = doc.context.lookup(ref, PDFStream);
  const [x1, y1, x2, y2] = rect;
  const box = { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) };
  if (box.width <= 0 || box.height <= 0) return;
  const bbox = numbersOf(doc, stream.dict.get(N('BBox')), [0, 0, box.width, box.height]);
  const [a, b, c, d, e, f] = numbersOf(doc, stream.dict.get(N('Matrix')), [1, 0, 0, 1, 0, 0]);
  const corners = [[bbox[0], bbox[1]], [bbox[2], bbox[1]], [bbox[0], bbox[3]], [bbox[2], bbox[3]]]
    .map(([x, y]) => [a * x + c * y + e, b * x + d * y + f]);
  const minX = Math.min(...corners.map(p => p[0]));
  const maxX = Math.max(...corners.map(p => p[0]));
  const minY = Math.min(...corners.map(p => p[1]));
  const maxY = Math.max(...corners.map(p => p[1]));
  if (maxX - minX <= 0 || maxY - minY <= 0) return;
  const sx = box.width / (maxX - minX);
  const sy = box.height / (maxY - minY);
  const name = page.node.newXObject('FlatWidget', ref);
  page.pushOperators(
    pushGraphicsState(),
    concatTransformationMatrix(sx, 0, 0, sy, box.x - minX * sx, box.y - minY * sy),
    drawObject(name),
    popGraphicsState(),
  );
}

/**
 * Burns every box's current appearance into its page, then removes the boxes
 * and the form. Unlike pdf-lib's flatten() it skips boxes it can't draw
 * instead of stopping halfway, and it honours appearance matrices.
 */
export function flattenForm(doc: PDFDocument): { flattened: number } {
  if (!hasAcroForm(doc)) return { flattened: 0 };
  let flattened = 0;
  const pages = doc.getPages();
  const widgetsOnPage = new Map<PDFDict, PDFPage>();
  for (const page of pages) {
    for (const ref of page.node.Annots()?.asArray() ?? []) {
      const dict = doc.context.lookup(ref);
      if (dict instanceof PDFDict && dict.get(N('Subtype')) === N('Widget') && !widgetsOnPage.has(dict)) widgetsOnPage.set(dict, page);
    }
  }
  for (const [widget, page] of widgetsOnPage) {
    try {
      const flags = widget.lookup(N('F'));
      // Hidden (2) and no-view (32) boxes don't show, so they aren't drawn.
      if (flags instanceof PDFNumber && (flags.asNumber() & (2 | 32))) continue;
      const ref = currentAppearance(doc, widget);
      if (!ref) continue;
      drawAppearance(doc, page, ref, numbersOf(doc, widget.get(N('Rect')), [0, 0, 0, 0]));
      flattened += 1;
    } catch {
      // Skip a box that can't be drawn; the rest still are.
    }
  }
  for (const page of pages) {
    const annots = page.node.Annots();
    if (!annots) continue;
    const kept = annots.asArray().filter(ref => {
      const dict = doc.context.lookup(ref);
      return dict instanceof PDFDict && dict.get(N('Subtype')) !== N('Widget');
    });
    if (kept.length !== annots.size()) page.node.set(N('Annots'), doc.context.obj(kept));
  }
  doc.catalog.delete(N('AcroForm'));
  return { flattened };
}
