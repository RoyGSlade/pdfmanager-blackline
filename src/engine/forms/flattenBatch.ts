// Flatten a filled form to a locked PDF and read its values as JSON.
// Pure pdf-lib; works in the browser and in Node. Never mutates its input.
import {
  PDFArray, PDFCheckBox, PDFDict, PDFDocument, PDFDropdown, PDFName, PDFOptionList, PDFRadioGroup, PDFTextField,
  type PDFField,
} from 'pdf-lib';
import { fillForm, flattenForm, hasAcroForm, type FillReport } from './fill';

export type FormValues = Record<string, string | boolean>;

const N = (name: string) => PDFName.of(name);

/** Every field's current answer: text and choices as strings, checkboxes as booleans, radios as the chosen name. Sorted by name. */
export function readFormValues(doc: PDFDocument): FormValues {
  const out: FormValues = {};
  if (!hasAcroForm(doc)) return out;
  let fields: PDFField[] = [];
  try {
    fields = doc.getForm().getFields();
  } catch {
    return out;
  }
  for (const field of fields) {
    let name: string;
    try { name = field.getName(); } catch { continue; }
    try {
      if (field instanceof PDFTextField) out[name] = field.getText() ?? '';
      else if (field instanceof PDFCheckBox) out[name] = field.isChecked();
      else if (field instanceof PDFRadioGroup) out[name] = field.getSelected() ?? '';
      else if (field instanceof PDFDropdown || field instanceof PDFOptionList) out[name] = field.getSelected()[0] ?? '';
    } catch {
      // A field whose value cannot be read is left out of the JSON.
    }
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

export interface FlattenResult {
  bytes: Uint8Array;
  /** What the form held when it was flattened (after `values` were applied). */
  values: FormValues;
  fill: FillReport;
  flattened: number;
  /** Answers that were asked for but no field matched. */
  unknownKeys: string[];
}

/**
 * Applies `values` (optional), burns every box into the page and removes the
 * form: the result has no AcroForm, no XFA, no widgets and no form scripts.
 */
export async function flattenFilledForm(bytes: Uint8Array, values: FormValues = {}): Promise<FlattenResult> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: false });
  // A form's XFA copy is dropped first: readers would otherwise show it instead of the page.
  const acro = doc.catalog.lookup(N('AcroForm'));
  if (acro instanceof PDFDict) acro.delete(N('XFA'));
  const names = new Set(Object.keys(readFormValues(doc)));
  const unknownKeys = Object.keys(values).filter(key => !names.has(key)).sort();
  const fill = await fillForm(doc, values);
  const held = readFormValues(doc);
  const { flattened } = flattenForm(doc);
  stripFormLeftovers(doc);
  return { bytes: await doc.save({ useObjectStreams: false }), values: held, fill, flattened, unknownKeys };
}

/** Removes anything that could still run or edit the form after it was flattened. */
function stripFormLeftovers(doc: PDFDocument) {
  doc.catalog.delete(N('AcroForm'));
  doc.catalog.delete(N('OpenAction'));
  doc.catalog.delete(N('AA'));
  const names = doc.catalog.lookup(N('Names'));
  if (names instanceof PDFDict) names.delete(N('JavaScript'));
  for (const page of doc.getPages()) {
    page.node.delete(N('AA'));
    const annots = page.node.Annots();
    if (annots instanceof PDFArray && annots.size() === 0) page.node.delete(N('Annots'));
  }
}
