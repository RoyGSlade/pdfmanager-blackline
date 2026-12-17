// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { PDFDict, PDFDocument, PDFName } from 'pdf-lib';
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
});
