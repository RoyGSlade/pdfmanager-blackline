// Writes the user's answers into a private copy of a form: values, auto-fit
// font sizes, fresh appearances, and (for flattened copies) burning the boxes
// into the page. Shared by both export paths.
import {
  PDFArray, PDFBool, PDFCheckBox, PDFDict, PDFDocument, PDFDropdown, PDFFont, PDFName, PDFNumber, PDFOptionList,
  PDFPage, PDFRadioGroup, PDFRef, PDFStream, PDFString, PDFHexString, PDFTextField, StandardFonts,
  concatTransformationMatrix, drawObject, popGraphicsState, pushGraphicsState, type PDFField,
} from 'pdf-lib';
import { sanitizeForms, registerFormFont, emptySanitizeReport, isWidgetAnnotation, type SanitizeReport } from './sanitize';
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
  /** Fields whose new answer could not be written or drawn. Fails the proof. */
  failed: string[];
  /**
   * Boxes the user didn't change that could not be redrawn; they keep the
   * look they had in the file. Doesn't fail the proof.
   */
  keptLook: string[];
  /**
   * Characters the standard font can't show, drawn as "?" in the boxes. The
   * stored answers keep the real characters.
   */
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

/** Writes one answer. Returns true when the field's value changed. */
function setValue(field: PDFField, value: string | boolean): boolean {
  if (field instanceof PDFTextField) {
    if (typeof value !== 'string') return false;
    const maxLength = field.getMaxLength();
    const limited = maxLength !== undefined && value.length > maxLength ? value.slice(0, maxLength) : value;
    // Compare with what the file holds (what inspection read): an untouched
    // answer is never rewritten. The real characters are stored; only the
    // drawing substitutes what the font can't show (see drawField).
    if (limited === (field.getText() ?? '')) return false;
    field.setText(limited);
    return true;
  }
  if (field instanceof PDFCheckBox) {
    if (typeof value !== 'boolean' || value === field.isChecked()) return false;
    if (value) field.check();
    else field.uncheck();
    return true;
  }
  if (field instanceof PDFRadioGroup) {
    if (typeof value !== 'string' || value === (field.getSelected() ?? '')) return false;
    if (!value) field.clear();
    else if (field.getOptions().includes(value)) field.select(value);
    else return false;
    return true;
  }
  if (field instanceof PDFDropdown || field instanceof PDFOptionList) {
    if (typeof value !== 'string' || value === (field.getSelected()[0] ?? '')) return false;
    if (!value) field.clear();
    else field.select(value);
    return true;
  }
  return false;
}

/** The text a text box or choice box shows, or undefined for other kinds. */
function shownText(field: PDFField): string | undefined {
  if (field instanceof PDFTextField) return field.getText() ?? '';
  if (field instanceof PDFDropdown || field instanceof PDFOptionList) return field.getSelected()[0] ?? '';
  return undefined;
}

/**
 * Draws a field's appearance with Helvetica. Characters it can't encode are
 * drawn as "?", but the stored value (/V) keeps them. Returns how many were
 * substituted.
 */
function drawField(field: PDFField, font: PDFFont): number {
  const text = shownText(field);
  const safe = text === undefined ? { text: '', replaced: 0 } : encodable(text, font);
  if (!safe.replaced) {
    field.defaultUpdateAppearances(font);
    return 0;
  }
  const dict = field.acroField.dict;
  const original = dict.get(N('V'));
  dict.set(N('V'), PDFHexString.fromText(safe.text));
  try {
    field.defaultUpdateAppearances(font);
  } finally {
    if (original === undefined) dict.delete(N('V'));
    else dict.set(N('V'), original);
  }
  return safe.replaced;
}

/**
 * A checkbox or radio button shows the state named by each box's /AS. Tools
 * that pre-fill forms often set only /V; point /AS at the state /V names so
 * the box (and its flattened copy) shows the answer the form holds.
 */
function syncButtonStates(field: PDFField) {
  if (!(field instanceof PDFCheckBox) && !(field instanceof PDFRadioGroup)) return;
  // Only a well-formed value (a name) says which state to show.
  const current = field.acroField.V();
  if (!(current instanceof PDFName)) return;
  for (const widget of field.acroField.getWidgets()) {
    const onValue = widget.getOnValue();
    if (!onValue) continue;
    const state = onValue === current ? onValue : N('Off');
    if (widget.getAppearanceState() !== state) widget.setAppearanceState(state);
  }
}

/**
 * True when a field's look should be drawn afresh: its answer changed, it has
 * no appearance, it shows text (a stale appearance from a tool that only set
 * the value would otherwise be kept, and burned in when flattening), or the
 * file asks readers to redraw every box.
 */
function wantsRedraw(field: PDFField, redrawAll: boolean) {
  if (field.needsAppearancesUpdate()) return true;
  const text = shownText(field);
  if (text === undefined) return false;
  return redrawAll || text !== '';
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
 * Fields whose answer changed, text and choice boxes that show an answer, and
 * boxes without any appearance are redrawn; checkboxes and radio buttons keep
 * their own look with their state matched to the answer. NeedAppearances is
 * only dropped when every box that needed it was drawn faithfully.
 */
export async function fillForm(doc: PDFDocument, values: Record<string, string | boolean>): Promise<FillReport> {
  const report: FillReport = {
    fieldCount: 0, changed: 0, shrunk: 0, overflowing: [], failed: [], keptLook: [], replacedChars: 0,
    sanitize: emptySanitizeReport(),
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
  const acroForm = doc.catalog.lookup(N('AcroForm'), PDFDict);
  const asked = acroForm.lookup(N('NeedAppearances'));
  const redrawAll = asked instanceof PDFBool && asked.asBoolean();

  const nameOf = (field: PDFField) => {
    try { return field.getName(); } catch { return 'Unnamed box'; }
  };
  const written = new Set<PDFField>();
  for (const field of fields) {
    const name = nameOf(field);
    if (!(name in values)) continue;
    try {
      if (setValue(field, values[name])) {
        written.add(field);
        report.changed += 1;
      }
    } catch {
      if (!report.failed.includes(name)) report.failed.push(name);
    }
  }
  // A comb box draws only as many characters as it has cells. When the file already holds a longer answer, drawing the comb
  // would hide the rest (and the flattened copy would lose it for good), so such a box is drawn as one plain line instead.
  // The stored answer is never cut; the comb flag only matters to the drawing.
  for (const field of fields) {
    if (!(field instanceof PDFTextField) || !field.isCombed()) continue;
    const max = field.getMaxLength();
    if (max !== undefined && (field.getText() ?? '').length > max) field.disableCombing();
  }
  fitAnswers(doc, fields, font, report);

  let faithful = true;
  for (const field of fields) {
    const name = nameOf(field);
    try {
      syncButtonStates(field);
      if (!wantsRedraw(field, redrawAll)) continue;
      const replaced = drawField(field, font);
      if (replaced) {
        report.replacedChars += replaced;
        faithful = false;
      }
    } catch {
      faithful = false;
      // Only a new answer that can't be shown fails the copy; a box the user
      // never touched keeps the look it had in the file.
      const list = written.has(field) ? report.failed : report.keptLook;
      if (!list.includes(name) && !report.failed.includes(name)) list.push(name);
    }
  }
  // pdf-lib names the font in each redrawn box's style; list it so readers that
  // redraw boxes find it.
  registerFormFont(doc, font.name, font.ref);
  // Every box now carries a faithful appearance unless some couldn't be drawn
  // or show "?" for characters the font lacks: then ask readers to redraw them
  // from the stored answers.
  if (faithful && !report.failed.length) acroForm.delete(N('NeedAppearances'));
  else acroForm.set(N('NeedAppearances'), doc.context.obj(true));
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
      if (dict instanceof PDFDict && isWidgetAnnotation(dict) && !widgetsOnPage.has(dict)) widgetsOnPage.set(dict, page);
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
      return dict instanceof PDFDict && !isWidgetAnnotation(dict);
    });
    if (kept.length !== annots.size()) page.node.set(N('Annots'), doc.context.obj(kept));
  }
  doc.catalog.delete(N('AcroForm'));
  return { flattened };
}
