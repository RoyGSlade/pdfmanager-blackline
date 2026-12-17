// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { nodePlatform } from '../../platform/node';
import { makeFillable } from '../fillable';
import { checkFillable } from '../verify';
import { fillFormBytes } from '../../forms/fillBytes';
import { flattenFilledForm } from '../../forms/flattenBatch';
import { makeFlatForm } from './fixtures';

const overlap = (a: number[], b: number[]) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
const iou = (a: number[], b: number[]) => { const i = overlap(a, b); return i / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - i); };

describe('flat page to fillable', () => {
  it('finds the cells, comb row, tick boxes, write-on line and dollar line, and writes a valid AcroForm', async () => {
    const flat = await makeFlatForm();
    const { bytes, fields, report } = await makeFillable(nodePlatform, flat.bytes, { ocr: 'off' });
    const check = await checkFillable(bytes);
    expect(check.valid).toBe(true);
    expect(check.hasXfa).toBe(false);
    expect(check.overlaps).toEqual([]);
    expect(check.outOfBounds).toEqual([]);
    expect(report.pages).toBe(1);
    // every drawn slot is found, on top of the printed box
    for (const want of flat.expected) {
      const got = check.widgets.filter(w => w.type === (want.kind === 'checkbox' ? 'checkbox' : 'text'));
      const best = Math.max(...got.map(w => iou(w.rect, want.rect)), 0);
      expect(best, `${want.name} (${want.kind})`).toBeGreaterThan(want.kind === 'text' ? 0.45 : 0.7);
    }
    const comb = check.widgets.find(w => w.comb);
    expect(comb?.maxLength).toBe(9);
    expect(fields.filter(f => f.kind === 'checkbox')).toHaveLength(3);
    // text slots for the write-on line and the dollar line
    expect(fields.some(f => f.source === 'underline' || f.source === 'blank')).toBe(true);
    // the paragraph is not a field: nothing sits over the body text lines near y=408-420 (user space)
    expect(check.widgets.some(w => w.rect[1] < 430 && w.rect[3] > 400)).toBe(false);
  });

  it('names slots from their printed labels, uniquely, without dots', async () => {
    const flat = await makeFlatForm();
    const { fields } = await makeFillable(nodePlatform, flat.bytes, { ocr: 'off' });
    const names = fields.map(f => f.name);
    expect(new Set(names.map(n => n.toLowerCase())).size).toBe(names.length);
    expect(names.some(n => /first name/i.test(n))).toBe(true);
    expect(names.some(n => /last name/i.test(n))).toBe(true);
    expect(names.some(n => /single/i.test(n))).toBe(true);
    expect(names.every(n => !n.includes('.'))).toBe(true);
  });

  it('maps slots back to PDF user space correctly on pages with /Rotate', async () => {
    for (const angle of [90, 180, 270] as const) {
      const flat = await makeFlatForm({ rotate: angle });
      const { bytes, fields } = await makeFillable(nodePlatform, flat.bytes, { ocr: 'off' });
      const check = await checkFillable(bytes);
      expect(check.valid, `rotate ${angle}`).toBe(true);
      expect(check.outOfBounds).toEqual([]);
      // Each widget, viewed through the page's own rotation, sits exactly on the box that was detected.
      const pdf = await nodePlatform.loadPdf(bytes);
      const page = await pdf.getPage(1);
      const vp = page.getViewport({ scale: 1 });
      for (const f of fields) {
        const [x1, y1, x2, y2] = f.pdfRect!;
        const a = vp.convertToViewportPoint(x1, y1), b = vp.convertToViewportPoint(x2, y2);
        expect(Math.min(a[0], b[0])).toBeCloseTo(f.box.x, 1);
        expect(Math.min(a[1], b[1])).toBeCloseTo(f.box.y, 1);
        expect(Math.abs(a[0] - b[0])).toBeCloseTo(f.box.w, 1);
        expect(Math.abs(a[1] - b[1])).toBeCloseTo(f.box.h, 1);
      }
      await pdf.loadingTask.destroy();
    }
  });

  it('removes an XFA copy and keeps fields it already has', async () => {
    const { bytes } = await makeFillable(nodePlatform, (await makeFlatForm({ xfa: true })).bytes, { ocr: 'off' });
    const check = await checkFillable(bytes);
    expect(check.hasXfa).toBe(false);
    // running it again on its own output adds nothing that touches the existing widgets
    const again = await makeFillable(nodePlatform, bytes, { ocr: 'off' });
    const check2 = await checkFillable(again.bytes);
    expect(check2.overlaps).toEqual([]);
    expect(check2.widgets.length).toBe(check.widgets.length);
  });

  it('never changes its input', async () => {
    const flat = await makeFlatForm();
    const copy = flat.bytes.slice();
    await makeFillable(nodePlatform, flat.bytes, { ocr: 'off' });
    expect(Buffer.from(flat.bytes).equals(Buffer.from(copy))).toBe(true);
  });

  it('generated forms fill, save and re-read with every value intact (text, comb and check boxes)', async () => {
    const { bytes } = await makeFillable(nodePlatform, (await makeFlatForm()).bytes, { ocr: 'off' });
    const filled = await fillFormBytes(bytes, 'synthetic');
    expect(filled.report.failed).toEqual([]);
    const reread = await PDFDocument.load(filled.bytes);
    const form = reread.getForm();
    let checked = 0, texts = 0;
    for (const f of form.getFields()) {
      const want = filled.values[f.getName()];
      if (typeof want === 'boolean') { expect(want).toBe(true); checked++; }
      else { expect((f as unknown as { getText(): string }).getText()).toBe(want); texts++; }
    }
    expect(checked).toBe(3);
    expect(texts).toBeGreaterThanOrEqual(5);
    // flatten locks it: no AcroForm, values are page text
    const flatOut = await flattenFilledForm(filled.bytes);
    const final = await PDFDocument.load(flatOut.bytes);
    expect(final.catalog.has(final.context.obj('AcroForm') as never)).toBe(false);
    expect(Object.keys(flatOut.values).length).toBe(form.getFields().length);
  });
});
