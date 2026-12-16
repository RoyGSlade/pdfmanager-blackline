// Unlinking: one field name that owns several boxes makes typing in one box
// fill every box. These helpers give each box its own field, keeping its
// exact position, look, flags, tooltip and current value.
import {
  PDFArray, PDFCheckBox, PDFDict, PDFDocument, PDFField, PDFHexString, PDFName, PDFNumber, PDFObject,
  PDFRadioGroup, PDFRef, PDFSignature, PDFButton,
} from 'pdf-lib';
import { sanitizeForms } from './sanitize';
import { readingOrder } from './inventory';

export interface UnlinkResult {
  bytes: Uint8Array;
  /** Old name -> the new names that now hold copies of its value. */
  renamed: Record<string, string[]>;
  /** How many boxes became fields of their own. */
  split: number;
}

const N = (name: string) => PDFName.of(name);
/** Field entries a box needs to stand alone, looked up through its parents. */
const INHERITED = ['FT', 'Ff', 'V', 'DV', 'DA', 'Q', 'MaxLen'];
/** Field-only entries copied from the field itself. */
const OWN = ['TU', 'TM', 'Opt', 'TI'];

interface Occurrence {
  field: PDFField;
  widget: PDFDict;
  ref: PDFRef;
  /** The box is the field dictionary itself (no separate kid). */
  merged: boolean;
  page: number;
  rect: { x: number; y: number; width: number; height: number };
}

function canLink(field: PDFField) {
  return !(field instanceof PDFRadioGroup) && !(field instanceof PDFButton) && !(field instanceof PDFSignature);
}

function inherited(dict: PDFDict, key: string): PDFObject | undefined {
  let node: PDFDict | undefined = dict;
  for (let depth = 0; node && depth < 32; depth += 1) {
    const value = node.get(N(key));
    if (value !== undefined) return value;
    const parent: PDFObject | undefined = node.lookup(N('Parent'));
    node = parent instanceof PDFDict ? parent : undefined;
  }
  return undefined;
}

function rectOf(dict: PDFDict) {
  const rect = dict.lookup(N('Rect'));
  const numbers = rect instanceof PDFArray
    ? rect.asArray().slice(0, 4).map(value => {
      const resolved = value instanceof PDFRef ? undefined : value;
      return resolved instanceof PDFNumber ? resolved.asNumber() : 0;
    })
    : [0, 0, 0, 0];
  const [x1, y1, x2, y2] = numbers;
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) };
}

function pageIndexer(doc: PDFDocument) {
  const pages = doc.getPages();
  const byDict = new Map<PDFDict, number>();
  pages.forEach((page, index) => {
    for (const ref of page.node.Annots()?.asArray() ?? []) {
      const dict = doc.context.lookup(ref);
      if (dict instanceof PDFDict && !byDict.has(dict)) byDict.set(dict, index);
    }
  });
  return (dict: PDFDict) => {
    const listed = byDict.get(dict);
    if (listed !== undefined) return listed;
    const pageRef = dict.get(N('P'));
    const index = pages.findIndex(page => page.ref === pageRef);
    return index >= 0 ? index : Number.MAX_SAFE_INTEGER;
  };
}

function occurrencesByName(doc: PDFDocument) {
  const pageOf = pageIndexer(doc);
  const byName = new Map<string, Occurrence[]>();
  for (const field of doc.getForm().getFields()) {
    if (!canLink(field)) continue;
    const dict = field.acroField.dict;
    const kids = dict.lookup(N('Kids'));
    const list: Occurrence[] = [];
    if (kids instanceof PDFArray) {
      for (const kid of kids.asArray()) {
        const widget = kid instanceof PDFRef ? doc.context.lookup(kid) : undefined;
        if (!(kid instanceof PDFRef) || !(widget instanceof PDFDict) || widget.has(N('T'))) continue;
        list.push({ field, widget, ref: kid, merged: false, page: pageOf(widget), rect: rectOf(widget) });
      }
    } else {
      list.push({ field, widget: dict, ref: field.ref, merged: true, page: pageOf(dict), rect: rectOf(dict) });
    }
    const name = field.getName();
    byName.set(name, [...(byName.get(name) ?? []), ...list]);
  }
  return byName;
}

function inReadingOrder(items: Occurrence[]) {
  const pages = [...new Set(items.map(item => item.page))].sort((a, b) => a - b);
  return pages.flatMap(page => readingOrder(items.filter(item => item.page === page), item => item.rect));
}

function onValueOf(widget: PDFDict): PDFName | undefined {
  const ap = widget.lookup(N('AP'));
  const normal = ap instanceof PDFDict ? ap.lookup(N('N')) : undefined;
  if (!(normal instanceof PDFDict)) return undefined;
  return normal.keys().find(key => key !== N('Off'));
}

/**
 * The field's own actions (/AA: format, keystroke, validate, calculate) go
 * with a box that becomes a field of its own, merged with the box's own
 * annotation actions (enter, exit, focus...). A box that now calculates is
 * listed in the calculation order (/CO) right after the field it came from.
 */
function copyActions(
  doc: PDFDocument, acroForm: PDFDict, field: PDFField, fieldDict: PDFDict, widget: PDFDict, ref: PDFRef,
  ordered: Map<PDFField, number>,
) {
  const fieldActions = fieldDict.lookup(N('AA'));
  if (!(fieldActions instanceof PDFDict)) return;
  const own = widget.lookup(N('AA'));
  const merged = doc.context.obj({}) as PDFDict;
  for (const [key, value] of fieldActions.entries()) merged.set(key, value);
  if (own instanceof PDFDict) for (const [key, value] of own.entries()) merged.set(key, value);
  widget.set(N('AA'), merged);
  if (!fieldActions.has(N('C'))) return;
  const order = acroForm.lookup(N('CO'));
  if (!(order instanceof PDFArray) || order.indexOf(ref) !== undefined) return;
  const at = order.indexOf(field.ref);
  // Boxes split off one field keep their reading order after it.
  const before = ordered.get(field) ?? 0;
  if (at === undefined) order.push(ref);
  else order.insert(at + 1 + before, ref);
  ordered.set(field, before + 1);
}

function arrayIn(doc: PDFDocument, dict: PDFDict, key: string): PDFArray {
  const existing = dict.lookup(N(key));
  if (existing instanceof PDFArray) return existing;
  const created = doc.context.obj([]);
  dict.set(N(key), created);
  return created;
}

function removeRef(array: PDFArray, ref: PDFRef) {
  const index = array.indexOf(ref);
  if (index !== undefined) array.remove(index);
}

/** Splits one name's boxes into separate fields inside an already-loaded document. */
function unlinkInDocument(doc: PDFDocument, name: string, used: Set<string>): string[] {
  const items = occurrencesByName(doc).get(name);
  if (!items || items.length < 2) return [];
  const ordered = inReadingOrder(items);
  const acroForm = doc.catalog.lookup(N('AcroForm'), PDFDict);
  const newNames: string[] = [];
  let counter = 2;
  const nextName = () => {
    while (used.has(`${name} (${counter})`)) counter += 1;
    const next = `${name} (${counter})`;
    counter += 1;
    used.add(next);
    return next;
  };
  const keptByField = new Set<PDFField>();
  const calculated = new Map<PDFField, number>();
  const partials = new Map(ordered.map(item => [item.field, item.field.acroField.getPartialName() ?? name]));
  for (const [index, item] of ordered.entries()) {
    const { field, widget, ref } = item;
    if (index === 0) {
      keptByField.add(field);
      continue;
    }
    const fullName = nextName();
    const newPartial = `${partials.get(field)}${fullName.slice(name.length)}`;
    newNames.push(fullName);
    if (item.merged || !keptByField.has(field)) {
      // Another field that happens to share the name: rename it; it keeps this box.
      field.acroField.setPartialName(newPartial);
      keptByField.add(field);
      continue;
    }
    // A kid box of a field that keeps another box: make it a field of its own.
    const fieldDict = field.acroField.dict;
    const isCheckBox = field instanceof PDFCheckBox;
    for (const key of INHERITED) {
      if (key === 'DA' && widget.has(N('DA'))) continue;
      if (isCheckBox && (key === 'V' || key === 'DV')) continue;
      const value = key === 'DA'
        ? inherited(fieldDict, key) ?? acroForm.get(N('DA'))
        : inherited(fieldDict, key);
      if (value !== undefined) widget.set(N(key), value);
    }
    for (const key of OWN) {
      const value = fieldDict.get(N(key));
      if (value !== undefined && !widget.has(N(key))) widget.set(N(key), value);
    }
    copyActions(doc, acroForm, field, fieldDict, widget, ref, calculated);
    if (isCheckBox) {
      const onValue = onValueOf(widget);
      const current = inherited(fieldDict, 'V');
      const checked = onValue !== undefined && current === onValue;
      widget.set(N('V'), checked ? onValue! : N('Off'));
      widget.set(N('AS'), checked ? onValue! : N('Off'));
    }
    widget.set(N('T'), PDFHexString.fromText(newPartial));
    removeRef(arrayIn(doc, fieldDict, 'Kids'), ref);
    const parentRef = fieldDict.get(N('Parent'));
    const parent = parentRef instanceof PDFRef ? doc.context.lookup(parentRef) : undefined;
    if (parentRef instanceof PDFRef && parent instanceof PDFDict) {
      widget.set(N('Parent'), parentRef);
      arrayIn(doc, parent, 'Kids').push(ref);
    } else {
      widget.delete(N('Parent'));
      arrayIn(doc, acroForm, 'Fields').push(ref);
    }
  }
  // A checkbox that kept one box keeps the value only if that box shows it.
  for (const field of keptByField) {
    if (!(field instanceof PDFCheckBox)) continue;
    const kept = field.acroField.getWidgets()[0];
    const onValue = kept ? onValueOf(kept.dict) : undefined;
    const current = field.acroField.dict.get(N('V'));
    if (current instanceof PDFName && current !== N('Off') && current !== onValue) {
      field.acroField.dict.set(N('V'), N('Off'));
    }
  }
  return newNames;
}

async function load(bytes: Uint8Array) {
  const doc = await PDFDocument.load(new Uint8Array(bytes), { updateMetadata: false });
  sanitizeForms(doc);
  return doc;
}

async function save(doc: PDFDocument) {
  return doc.save({ useObjectStreams: false, updateFieldAppearances: false });
}

function usedNames(doc: PDFDocument) {
  return new Set(doc.getForm().getFields().map(field => field.getName()));
}

/** Names that own more than one non-radio box. */
export async function findLinkedFields(bytes: Uint8Array): Promise<string[]> {
  const doc = await load(bytes);
  return [...occurrencesByName(doc).entries()].filter(([, items]) => items.length > 1).map(([name]) => name);
}

/**
 * Gives each box of `name` its own field. The first box in reading order keeps
 * the name; the others become "<name> (2)", "<name> (3)"... (always unique).
 */
export async function unlinkField(bytes: Uint8Array, name: string): Promise<UnlinkResult> {
  const doc = await load(bytes);
  const newNames = unlinkInDocument(doc, name, usedNames(doc));
  if (!newNames.length) return { bytes: new Uint8Array(bytes), renamed: {}, split: 0 };
  return { bytes: await save(doc), renamed: { [name]: newNames }, split: newNames.length };
}

/** Unlinks every linked field in the document. */
export async function unlinkAll(bytes: Uint8Array): Promise<UnlinkResult> {
  const doc = await load(bytes);
  const used = usedNames(doc);
  const renamed: Record<string, string[]> = {};
  let split = 0;
  const linked = [...occurrencesByName(doc).entries()].filter(([, items]) => items.length > 1).map(([name]) => name);
  for (const name of linked) {
    const newNames = unlinkInDocument(doc, name, used);
    if (newNames.length) {
      renamed[name] = newNames;
      split += newNames.length;
    }
  }
  if (!split) return { bytes: new Uint8Array(bytes), renamed: {}, split: 0 };
  return { bytes: await save(doc), renamed, split };
}
