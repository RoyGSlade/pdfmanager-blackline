// Legacy form guardrails: mends the structural faults in old or hand-made PDF
// forms that make pdf-lib crash while drawing answers or saving. Works on a
// loaded document in place (always a private copy; never the retained source).
import {
  PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFObject, PDFPage, PDFRef, PDFStream, PDFString,
} from 'pdf-lib';

export interface SanitizeReport {
  /** Page annotation entries that pointed at nothing usable. */
  droppedAnnots: number;
  /** Box rectangles stored indirectly, reversed or unreadable, rewritten as plain numbers. */
  fixedRects: number;
  /** Boxes that didn't know which page they sit on, or weren't listed on it. */
  fixedPages: number;
  /** Field tree references that pointed at nothing (missing kids, parents, fields). */
  droppedRefs: number;
  /** Text boxes without a usable text style that got the default one. */
  defaultStyles: number;
  /** Field entries of the wrong kind (names, flags, alignment, length limits). */
  fixedEntries: number;
  /** Page entries (annotation lists) that weren't valid. */
  fixedPageEntries: number;
  /** A Helvetica font was added to the form's resources. Not counted as a fix. */
  addedHelvetica: boolean;
  /**
   * Text styles written with escape codes (such as "\057Helv" for "/Helv"),
   * rewritten plainly because pdf-lib reads them raw and then ignores the
   * box's own size. Not counted as a fix: these boxes weren't broken.
   */
  plainStyles: number;
  /**
   * Streams written inline inside another object (the format requires them to
   * be separate objects), moved out so the saved copy can use object streams.
   * Not counted as a fix: readers show these boxes fine.
   */
  inlineStreams: number;
}

export const DEFAULT_TEXT_STYLE = '/Helv 0 Tf 0 g';

const N = (name: string) => PDFName.of(name);
const TF = /\/[^\s/]+\s+[\d.]+\s+Tf/;

export function emptySanitizeReport(): SanitizeReport {
  return {
    droppedAnnots: 0, fixedRects: 0, fixedPages: 0, droppedRefs: 0,
    defaultStyles: 0, fixedEntries: 0, fixedPageEntries: 0, addedHelvetica: false, plainStyles: 0, inlineStreams: 0,
  };
}

/** How many separate problems were fixed. */
export function sanitizeCount(report: SanitizeReport | undefined): number {
  if (!report) return 0;
  return report.droppedAnnots + report.fixedRects + report.fixedPages + report.droppedRefs +
    report.defaultStyles + report.fixedEntries + report.fixedPageEntries;
}

/** One plain sentence for the form panel, or '' when nothing needed fixing. */
export function describeSanitize(report: SanitizeReport | undefined): string {
  const count = sanitizeCount(report);
  if (!count) return '';
  return `Fixed ${count} broken ${count === 1 ? 'box' : 'boxes'} so this form can be saved.`;
}

function resolve(doc: PDFDocument, value: PDFObject | undefined): PDFObject | undefined {
  return value instanceof PDFRef ? doc.context.lookup(value) : value;
}

function textOf(value: PDFObject | undefined): string | undefined {
  if (value instanceof PDFString || value instanceof PDFHexString) return value.decodeText();
  return undefined;
}

/**
 * pdf-lib reads a literal text style without decoding its escape codes, so a
 * style such as "\057Helv 10 Tf 0 g" loses its font and size. Rewrite it as
 * the plain text it stands for, when that text can be written back as is.
 */
function plainStyle(dict: PDFDict, report: SanitizeReport) {
  const value = dict.get(N('DA'));
  if (!(value instanceof PDFString)) return;
  const raw = value.asString();
  if (!raw.includes('\\')) return;
  const text = value.decodeText();
  if (text === raw || /[\\()]/.test(text)) return;
  dict.set(N('DA'), PDFString.of(text));
  report.plainStyles += 1;
}

function replaceContents(array: PDFArray, items: PDFObject[]) {
  while (array.size() > 0) array.remove(array.size() - 1);
  for (const item of items) array.push(item);
}

/** Reads a rectangle, following indirect numbers. Returns undefined if unusable. */
function readRect(doc: PDFDocument, value: PDFObject | undefined): { numbers?: number[]; indirect: boolean } {
  const array = resolve(doc, value);
  if (!(array instanceof PDFArray) || array.size() < 4) return { indirect: false };
  const raw = array.asArray().slice(0, 4);
  const resolved = raw.map(item => resolve(doc, item));
  if (!resolved.every(item => item instanceof PDFNumber)) return { indirect: false };
  const numbers = resolved.map(item => (item as PDFNumber).asNumber());
  if (!numbers.every(Number.isFinite)) return { indirect: false };
  return {
    numbers,
    indirect: value instanceof PDFRef || array.size() !== 4 || raw.some(item => item instanceof PDFRef),
  };
}

function fixRect(doc: PDFDocument, dict: PDFDict, report: SanitizeReport) {
  const raw = dict.get(N('Rect'));
  const { numbers, indirect } = readRect(doc, raw);
  if (!numbers) {
    // A box with no readable position can't be drawn anywhere; park it at zero
    // size so nothing that walks the form trips over it.
    dict.set(N('Rect'), doc.context.obj([0, 0, 0, 0]));
    report.fixedRects += 1;
    return;
  }
  const [x1, y1, x2, y2] = numbers;
  const normal = [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)];
  const reversed = normal.some((value, index) => value !== numbers[index]);
  if (indirect || reversed) {
    dict.set(N('Rect'), doc.context.obj(normal));
    report.fixedRects += 1;
  }
}

/**
 * True for a form box's annotation. Some generators leave /Subtype off widget
 * kids; a dictionary with a rectangle that belongs to a field counts too.
 * Shared by the sanitizer, the flattener and the export proof so they agree.
 */
export function isWidgetAnnotation(dict: PDFDict) {
  const subtype = dict.get(N('Subtype'));
  return subtype === N('Widget') || (subtype === undefined && (dict.has(N('Parent')) || dict.has(N('FT'))) && dict.has(N('Rect')));
}

/** Gives a widget that lacks it its /Subtype, so every reader (and pdf-lib) treats it as a box. */
function fixSubtype(dict: PDFDict, report: SanitizeReport) {
  if (dict.get(N('Subtype')) !== undefined) return;
  dict.set(N('Subtype'), N('Widget'));
  report.fixedEntries += 1;
}

/**
 * Drops appearance entries that point at nothing. pdf-lib crashes reading a
 * box whose /AP /N is a dangling reference; without it the box is simply
 * drawn afresh.
 */
function fixAppearance(doc: PDFDocument, dict: PDFDict, report: SanitizeReport) {
  const raw = dict.get(N('AP'));
  if (raw === undefined) return;
  const ap = resolve(doc, raw);
  if (!(ap instanceof PDFDict)) {
    dict.delete(N('AP'));
    report.droppedRefs += 1;
    return;
  }
  for (const key of ['N', 'R', 'D']) {
    const value = ap.get(N(key));
    if (value === undefined) continue;
    const resolved = resolve(doc, value);
    if (resolved instanceof PDFStream) continue;
    if (resolved instanceof PDFDict) {
      // A state dictionary (checkboxes, radio buttons): keep the states that resolve.
      for (const state of resolved.keys()) {
        if (!(resolve(doc, resolved.get(state)) instanceof PDFStream)) {
          resolved.delete(state);
          report.droppedRefs += 1;
        }
      }
      if (resolved.keys().length > 0) continue;
    } else {
      report.droppedRefs += 1;
    }
    ap.delete(N(key));
  }
  if (!ap.has(N('N'))) dict.delete(N('AP'));
}

/**
 * The annotations and fields whose /Parent points at a field, in object
 * order: what its /Kids should list when that list is unusable.
 */
function kidsPointingAt(doc: PDFDocument, ref: PDFRef, dict: PDFDict): PDFRef[] {
  const kids: PDFRef[] = [];
  for (const [kidRef, object] of doc.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFDict) || object === dict) continue;
    const type = object.get(N('Type'));
    if (type === N('Page') || type === N('Pages')) continue;
    const parent = object.get(N('Parent'));
    if (parent === ref || (parent !== undefined && resolve(doc, parent) === dict)) kids.push(kidRef);
  }
  return kids.sort((a, b) => a.objectNumber - b.objectNumber || a.generationNumber - b.generationNumber);
}

/**
 * Moves streams written inline inside a dictionary or array (some form tools
 * put checkbox appearances straight into the widget's /AP) out into objects
 * of their own. The format requires every stream to be an indirect object.
 * pdf-lib packs ordinary objects into compressed object streams when saving,
 * and a stream can't live inside one: Poppler (Evince, Okular) then fails to
 * read the box that held it ("Form field child is not a dictionary").
 * Returns how many streams were moved.
 */
export function hoistInlineStreams(doc: PDFDocument): number {
  const { context } = doc;
  let moved = 0;
  const seen = new Set<PDFObject>();
  const visit = (value: PDFObject) => {
    if (seen.has(value)) return;
    seen.add(value);
    if (value instanceof PDFDict) {
      for (const [key, item] of value.entries()) {
        if (item instanceof PDFStream) {
          value.set(key, context.register(item));
          moved += 1;
        }
        visit(item);
      }
    } else if (value instanceof PDFArray) {
      for (let index = 0; index < value.size(); index += 1) {
        const item = value.get(index);
        if (item instanceof PDFStream) {
          value.set(index, context.register(item));
          moved += 1;
        }
        visit(item);
      }
    } else if (value instanceof PDFStream) {
      visit(value.dict);
    }
  };
  try {
    for (const [, object] of context.enumerateIndirectObjects()) visit(object);
  } catch {
    // Whatever couldn't be walked stays as it is.
  }
  return moved;
}

/**
 * Mends what makes pdf-lib's updateFieldAppearances(), flatten() or save()
 * crash on malformed forms, and what makes its saved copies unreadable in
 * other readers. Never throws; returns what it fixed.
 */
export function sanitizeForms(doc: PDFDocument): SanitizeReport {
  const report = emptySanitizeReport();
  const { context } = doc;
  report.inlineStreams = hoistInlineStreams(doc);
  let pages: PDFPage[] = [];
  try {
    pages = doc.getPages();
  } catch {
    return report;
  }
  const pagesByRef = new Map<PDFRef, PDFPage>(pages.map(page => [page.ref, page]));
  const listedOn = new Map<PDFDict, PDFPage[]>();

  // 1. Every page's annotation list: drop what resolves to nothing, make
  //    entries indirect, give rectangles plain numbers and widgets their page.
  for (const page of pages) {
    try {
      const raw = page.node.get(N('Annots'));
      if (raw === undefined) continue;
      const annots = resolve(doc, raw);
      if (!(annots instanceof PDFArray)) {
        page.node.delete(N('Annots'));
        report.fixedPageEntries += 1;
        continue;
      }
      const kept: PDFObject[] = [];
      let changed = false;
      for (const entry of annots.asArray()) {
        const dict = resolve(doc, entry);
        if (!(dict instanceof PDFDict)) {
          report.droppedAnnots += 1;
          changed = true;
          continue;
        }
        let ref = entry instanceof PDFRef ? entry : undefined;
        if (!ref) {
          // pdf-lib finds a box's page by reference; a box written inline has none.
          ref = context.register(dict);
          report.fixedPageEntries += 1;
          changed = true;
        }
        kept.push(ref);
        listedOn.set(dict, [...(listedOn.get(dict) ?? []), page]);
        if (isWidgetAnnotation(dict)) {
          fixSubtype(dict, report);
          fixRect(doc, dict, report);
          fixAppearance(doc, dict, report);
        }
      }
      if (changed) replaceContents(annots, kept);
    } catch {
      // Leave a page we can't read as it is.
    }
  }

  for (const [dict, onPages] of listedOn) {
    if (!isWidgetAnnotation(dict)) continue;
    const pageRef = dict.get(N('P'));
    if (pageRef instanceof PDFRef && onPages.some(page => page.ref === pageRef)) continue;
    dict.set(N('P'), onPages[0].ref);
    report.fixedPages += 1;
  }

  // 2. The field tree.
  let acro: PDFObject | undefined;
  try {
    const raw = doc.catalog.get(N('AcroForm'));
    acro = resolve(doc, raw);
    if (raw !== undefined && !(acro instanceof PDFDict)) {
      doc.catalog.delete(N('AcroForm'));
      report.droppedRefs += 1;
      return report;
    }
  } catch {
    return report;
  }
  if (!(acro instanceof PDFDict)) return report;
  const acroForm = acro;

  let hasText = false;
  const visited = new Set<PDFDict>();

  const fixEntries = (dict: PDFDict) => {
    const name = dict.get(N('T'));
    if (name !== undefined && !(resolve(doc, name) instanceof PDFString) && !(resolve(doc, name) instanceof PDFHexString)) {
      const value = resolve(doc, name);
      if (value instanceof PDFName) dict.set(N('T'), PDFHexString.fromText(value.decodeText()));
      else if (value instanceof PDFNumber) dict.set(N('T'), PDFHexString.fromText(String(value.asNumber())));
      else dict.delete(N('T'));
      report.fixedEntries += 1;
    }
    for (const key of ['Ff', 'Q', 'MaxLen', 'F']) {
      const value = dict.get(N(key));
      if (value !== undefined && !(resolve(doc, value) instanceof PDFNumber)) {
        dict.delete(N(key));
        report.fixedEntries += 1;
      }
    }
  };

  const walk = (
    array: PDFArray, parentRef: PDFRef | undefined, ancestors: Set<PDFDict>,
    inherited: { ft?: PDFObject; da?: string },
  ) => {
    const kept: PDFObject[] = [];
    let changed = false;
    for (const entry of array.asArray()) {
      const dict = resolve(doc, entry);
      if (!(dict instanceof PDFDict) || ancestors.has(dict)) {
        report.droppedRefs += 1;
        changed = true;
        continue;
      }
      let ref = entry instanceof PDFRef ? entry : undefined;
      if (!ref) {
        ref = context.register(dict);
        changed = true;
        report.fixedEntries += 1;
      }
      kept.push(ref);
      if (visited.has(dict)) continue;
      visited.add(dict);
      try {
        const parent = dict.get(N('Parent'));
        if (parent !== undefined && !(resolve(doc, parent) instanceof PDFDict)) {
          if (parentRef) dict.set(N('Parent'), parentRef);
          else dict.delete(N('Parent'));
          report.droppedRefs += 1;
        } else if (parent === undefined && parentRef && !dict.has(N('T')) && isWidgetAnnotation(dict)) {
          // A widget kid that forgot its field.
          dict.set(N('Parent'), parentRef);
          report.droppedRefs += 1;
        }
        fixEntries(dict);
        plainStyle(dict, report);
        const ft = dict.get(N('FT')) ?? inherited.ft;
        const kidsRaw = dict.get(N('Kids'));
        let kids = resolve(doc, kidsRaw);
        if (kidsRaw !== undefined && !(kids instanceof PDFArray)) {
          // The field's boxes still point at it through /Parent: list them
          // again rather than cutting the field off from its boxes.
          const found = kidsPointingAt(doc, ref, dict);
          if (found.length) {
            kids = context.obj(found);
            dict.set(N('Kids'), kids);
          } else {
            dict.delete(N('Kids'));
            kids = undefined;
          }
          report.droppedRefs += 1;
        }
        // Widget kids of a field carry no name; only named entries (or top-level
        // ones) are fields.
        const isField = dict.has(N('T')) || !parentRef;
        const terminal = !(kids instanceof PDFArray) || !kids.asArray().some(kid => {
          const kidDict = resolve(doc, kid);
          return kidDict instanceof PDFDict && kidDict.has(N('T'));
        });
        let ownDa = textOf(resolve(doc, dict.get(N('DA'))));
        if (isField && terminal && ft === N('Tx')) {
          hasText = true;
          if (!ownDa || !TF.test(ownDa)) {
            if (inherited.da) {
              // The style lives on a parent or the form; pdf-lib only reads the field's own.
              ownDa = inherited.da;
            } else {
              ownDa = ownDa ? `/Helv 0 Tf ${ownDa}` : DEFAULT_TEXT_STYLE;
              report.defaultStyles += 1;
            }
            dict.set(N('DA'), PDFString.of(ownDa));
          }
        }
        if (kids instanceof PDFArray) {
          walk(kids, ref, new Set([...ancestors, dict]), { ft, da: ownDa && TF.test(ownDa) ? ownDa : inherited.da });
        }
        // A box that knows its page but isn't on that page's list is invisible
        // in other readers, yet we would draw it; list it so both agree.
        if (isWidgetAnnotation(dict) && !listedOn.has(dict)) {
          fixSubtype(dict, report);
          fixRect(doc, dict, report);
          fixAppearance(doc, dict, report);
          const page = pagesByRef.get(dict.get(N('P')) as PDFRef);
          if (page) {
            page.node.addAnnot(ref);
            listedOn.set(dict, [page]);
            report.fixedPages += 1;
          }
        }
      } catch {
        // Keep the field as it is; the export paths guard each field again.
      }
    }
    if (changed) replaceContents(array, kept);
  };

  try {
    const fieldsRaw = acroForm.get(N('Fields'));
    const fields = resolve(doc, fieldsRaw);
    if (!(fields instanceof PDFArray)) {
      acroForm.set(N('Fields'), context.obj([]));
      if (fieldsRaw !== undefined) report.droppedRefs += 1;
    } else {
      plainStyle(acroForm, report);
      const formDa = textOf(resolve(doc, acroForm.get(N('DA'))));
      walk(fields, undefined, new Set(), { da: formDa && TF.test(formDa) ? formDa : undefined });
    }
  } catch {
    // An unreadable field list is left to the guarded export paths.
  }

  if (hasText) report.addedHelvetica = ensureHelvetica(doc, acroForm);
  return report;
}

/** Makes sure the form's resources name Helvetica as /Helv, the default text style's font. */
function ensureHelvetica(doc: PDFDocument, acroForm: PDFDict): boolean {
  try {
    let dr = resolve(doc, acroForm.get(N('DR')));
    if (!(dr instanceof PDFDict)) {
      dr = doc.context.obj({});
      acroForm.set(N('DR'), dr);
    }
    const resources = dr as PDFDict;
    let fonts = resolve(doc, resources.get(N('Font')));
    if (!(fonts instanceof PDFDict)) {
      fonts = doc.context.obj({});
      resources.set(N('Font'), fonts);
    }
    const fontDict = fonts as PDFDict;
    if (resolve(doc, fontDict.get(N('Helv'))) instanceof PDFDict) return false;
    fontDict.set(N('Helv'), doc.context.register(doc.context.obj({
      Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding',
    })));
    return true;
  } catch {
    return false;
  }
}

/** Lists a font under its own name in the form's resources, so text styles that name it resolve. */
export function registerFormFont(doc: PDFDocument, name: string, ref: PDFRef) {
  try {
    const acroForm = resolve(doc, doc.catalog.get(N('AcroForm')));
    if (!(acroForm instanceof PDFDict)) return;
    let dr = resolve(doc, acroForm.get(N('DR')));
    if (!(dr instanceof PDFDict)) {
      dr = doc.context.obj({});
      acroForm.set(N('DR'), dr);
    }
    let fonts = resolve(doc, (dr as PDFDict).get(N('Font')));
    if (!(fonts instanceof PDFDict)) {
      fonts = doc.context.obj({});
      (dr as PDFDict).set(N('Font'), fonts);
    }
    if (!(fonts as PDFDict).has(N(name))) (fonts as PDFDict).set(N(name), ref);
  } catch {
    // Appearances are already drawn; a missing resource only matters to readers that redraw.
  }
}
