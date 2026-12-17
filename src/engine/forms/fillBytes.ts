// Fill a form from a values map, or with synthetic test values, and report the state. Pure pdf-lib.
import { PDFCheckBox, PDFDocument, PDFDropdown, PDFOptionList, PDFRadioGroup, PDFTextField, type PDFField } from 'pdf-lib';
import { fillForm, hasAcroForm, type FillReport } from './fill';
import { readFormValues, type FormValues } from './flattenBatch';

export interface FillResult {
  bytes: Uint8Array;
  /** What the form holds afterwards (field name to value). */
  values: FormValues;
  report: FillReport;
  /** Keys in `values` that no field matched. */
  unknownKeys: string[];
}

/** Deterministic test answers: digits for comb boxes, "Sample N" for text, true for check boxes. */
export function syntheticValues(doc: PDFDocument): FormValues {
  const out: FormValues = {};
  if (!hasAcroForm(doc)) return out;
  let n = 0;
  const fields: PDFField[] = doc.getForm().getFields();
  for (const field of fields) {
    const name = field.getName();
    n++;
    if (field instanceof PDFCheckBox) out[name] = true;
    else if (field instanceof PDFTextField) {
      const max = field.getMaxLength();
      if (field.isCombed() && max) out[name] = Array.from({ length: max }, (_, i) => String((n + i) % 10)).join('');
      else out[name] = max && max < 9 ? String(1000 + n).slice(0, max) : `Sample ${n}`;
    } else if (field instanceof PDFRadioGroup) {
      const first = field.getOptions()[0];
      if (first) out[name] = first;
    } else if (field instanceof PDFDropdown || field instanceof PDFOptionList) {
      const first = field.getOptions()[0];
      if (first) out[name] = first;
    }
  }
  return out;
}

export async function fillFormBytes(bytes: Uint8Array, values: FormValues | 'synthetic'): Promise<FillResult> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const answers = values === 'synthetic' ? syntheticValues(doc) : values;
  const known = new Set(Object.keys(readFormValues(doc)));
  const unknownKeys = Object.keys(answers).filter(k => !known.has(k)).sort();
  const report = await fillForm(doc, answers);
  const held = readFormValues(doc);
  return { bytes: await doc.save({ useObjectStreams: false }), values: held, report, unknownKeys };
}
