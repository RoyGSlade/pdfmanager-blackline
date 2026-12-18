// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { PDFDict, PDFDocument, PDFName, PDFRawStream, PDFString, decodePDFRawStream } from 'pdf-lib';
import { fillFormBytes } from '../fillBytes';
import { flattenFilledForm, readFormValues } from '../flattenBatch';
import { makeFilledForm } from '../../redact/__tests__/fixtures';

describe('batch flatten', () => {
  it('applies answers, locks every box into the page and reports the values', async () => {
    const original = await makeFilledForm();
    const result = await flattenFilledForm(original, { Name: 'Alex Example', Agree: false, 'No such box': 'x' });
    expect(result.unknownKeys).toEqual(['No such box']);
    expect(result.values.Name).toBe('Alex Example');
    expect(result.values.Agree).toBe(false);
    expect(result.values.SSN).toBe('123-45-6789');
    expect(result.flattened).toBeGreaterThanOrEqual(7);
    const out = await PDFDocument.load(result.bytes);
    expect(out.catalog.lookup(PDFName.of('AcroForm')) instanceof PDFDict).toBe(false);
    expect(out.getPages().every(p => (p.node.Annots()?.asArray() ?? []).every(r => (out.context.lookup(r) as PDFDict).get(PDFName.of('Subtype')) !== PDFName.of('Widget')))).toBe(true);
    // the values are readable page text, not form state
    expect(readFormValues(out)).toEqual({});
  });

  it('is deterministic and leaves its input untouched', async () => {
    const original = await makeFilledForm();
    const copy = original.slice();
    const a = await flattenFilledForm(original);
    const b = await flattenFilledForm(original);
    expect(Buffer.from(a.bytes).equals(Buffer.from(b.bytes))).toBe(true);
    expect(Buffer.from(original).equals(Buffer.from(copy))).toBe(true);
  });

  it('fills with synthetic answers and reports the state', async () => {
    const filled = await fillFormBytes(await makeFilledForm(), 'synthetic');
    expect(filled.report.failed).toEqual([]);
    expect(filled.values.Agree).toBe(true);
    expect(String(filled.values['Comb SSN'])).toHaveLength(9);
  });

  it('does not cut a long answer off in a short comb box: the whole answer is drawn and kept', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 200]);
    const field = doc.getForm().createTextField('Code');
    field.addToPage(page, { x: 40, y: 100, width: 120, height: 24 });
    field.setMaxLength(2);
    field.enableCombing();
    const reloaded = await PDFDocument.load(await doc.save());
    // what a form-filling tool may leave behind: an answer longer than the comb allows
    reloaded.getForm().getTextField('Code').acroField.dict.set(PDFName.of('V'), PDFString.of('ZQX007'));
    const result = await flattenFilledForm(await reloaded.save({ updateFieldAppearances: false }));
    expect(result.values.Code).toBe('ZQX007');
    const out = await PDFDocument.load(result.bytes);
    const drawn: string[] = [];
    for (const [, obj] of out.context.enumerateIndirectObjects()) {
      if (obj instanceof PDFRawStream) drawn.push(new TextDecoder('latin1').decode(decodePDFRawStream(obj).decode()));
    }
    // pdf-lib writes the text as hex: 5A5158303037 is ZQX007, drawn in one piece (a comb would show two single letters)
    expect(drawn.some(t => t.includes('<5A5158303037> Tj'))).toBe(true);
  });
});
