import { describe, expect, it } from 'vitest';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFRef, StandardFonts, decodePDFRawStream, degrees } from 'pdf-lib';
import { describeSanitize, sanitizeCount, sanitizeForms } from '../sanitize';
import { buildInventory, fieldLabel, humanizeFieldName, readingOrder } from '../inventory';
import { unlinkAll, unlinkField } from '../unlink';
import { fitFontSize, withFontSize, fontSizeFromStyle } from '../autoFit';
import { exportModifiedPdf, inspectPdfDocument, editableExportBlocker, displayFrame } from '../../pdfEngine';
import type { ExportSettings, FormFieldInfo, OverlayObject } from '../../../types';
import { escapedStyleForm, linkedForm, malformedForm, openFixture } from './fixtures';

function settings(flattenForms: boolean): ExportSettings {
  return { format: 'final', quality: 'balanced', flattenForms, pageRange: 'all', fileName: 'copy' };
}

function widgetCount(doc: PDFDocument) {
  return doc.getPages().reduce((total, page) => total + (page.node.Annots()?.asArray() ?? []).filter(ref => {
    const dict = doc.context.lookup(ref);
    return dict instanceof PDFDict && dict.get(PDFName.of('Subtype')) === PDFName.of('Widget');
  }).length, 0);
}

describe('sanitizeForms', () => {
  it('mends indirect and reversed rects, dangling refs, missing pages and missing text styles', async () => {
    const doc = await PDFDocument.load(await malformedForm());
    const report = sanitizeForms(doc);
    expect(report.droppedAnnots).toBe(1);
    expect(report.droppedRefs).toBe(1);
    expect(report.fixedRects).toBe(2);
    expect(report.fixedPages).toBe(1);
    expect(report.defaultStyles).toBe(1);
    expect(report.addedHelvetica).toBe(true);
    expect(sanitizeCount(report)).toBe(6);
    expect(describeSanitize(report)).toBe('Fixed 6 broken boxes so this form can be saved.');

    const form = doc.getForm();
    const city = form.getTextField('City');
    expect(city.acroField.getDefaultAppearance()).toBe('/Helv 0 Tf 0 g');
    const rect = city.acroField.getWidgets()[0].dict.get(PDFName.of('Rect')) as PDFArray;
    expect(rect.asArray().map(value => (value as PDFNumber).asNumber())).toEqual([20, 300, 220, 316]);
    // pdf-lib can now draw and save the form.
    city.setText('Springfield');
    form.updateFieldAppearances();
    expect((await doc.save()).byteLength).toBeGreaterThan(100);
  });

  it('rewrites text styles written with escape codes, without calling them broken', async () => {
    const doc = await PDFDocument.load(await escapedStyleForm());
    const report = sanitizeForms(doc);
    expect(report.plainStyles).toBe(1);
    expect(sanitizeCount(report)).toBe(0);
    expect(doc.getForm().getTextField('Phone').acroField.getDefaultAppearance()).toBe('/Helv 9 Tf 0 g');

    // The export keeps the box's own 9 pt instead of pdf-lib's own guess.
    const { source, pages, inspection } = await openFixture(await escapedStyleForm());
    expect(inspection.textSizes!.Phone).toBe(9);
    const result = await exportModifiedPdf([source], pages, [], { Phone: '555-0100' }, settings(false));
    const field = (await PDFDocument.load(result.pdfBytes)).getForm().getTextField('Phone');
    expect(fontSizeFromStyle(field.acroField.getDefaultAppearance())).toBe(9);
  });

  it('reports nothing for a healthy form', async () => {
    const doc = await PDFDocument.load(await linkedForm());
    expect(sanitizeCount(sanitizeForms(doc))).toBe(0);
    expect(describeSanitize(sanitizeForms(doc))).toBe('');
  });

  it('inspects and exports the malformed form both ways with the answers intact', async () => {
    const bytes = await malformedForm();
    const { source, inspection, pages } = await openFixture(bytes);
    expect(source.bytes).toEqual(bytes);
    expect(inspection.formFields.map(field => field.name).sort()).toEqual(['Agree', 'City', 'Name', 'Notes']);
    expect(sanitizeCount(inspection.repairs)).toBe(6);
    const city = inspection.formFields.find(field => field.name === 'City')!;
    expect(city.widgets?.[0]).toMatchObject({ pageIndex: 0, rect: { x: 20, y: 300, width: 200, height: 16 } });

    const values = { Name: 'Pat Doe', City: 'Springfield', Agree: true, Notes: 'Both boxes' };
    const editable = await exportModifiedPdf([source], pages, [], values, settings(false));
    expect(editable.verification.isValid).toBe(true);
    const reopened = await PDFDocument.load(editable.pdfBytes);
    const form = reopened.getForm();
    expect(form.getFields()).toHaveLength(4);
    expect(form.getTextField('Name').getText()).toBe('Pat Doe');
    expect(form.getTextField('City').getText()).toBe('Springfield');
    expect(form.getCheckBox('Agree').isChecked()).toBe(true);

    const flat = await exportModifiedPdf([source], pages, [], values, settings(true));
    expect(flat.verification.isValid).toBe(true);
    const flatDoc = await PDFDocument.load(flat.pdfBytes);
    expect(widgetCount(flatDoc)).toBe(0);
    expect(flatDoc.catalog.lookup(PDFName.of('AcroForm'))).toBeUndefined();
    // The retained source never changed.
    expect(source.bytes).toEqual(bytes);
  });
});

describe('inventory', () => {
  const field = (name: string, rects: [number, number, number, number][], extra: Partial<FormFieldInfo> = {}): FormFieldInfo => ({
    name, type: 'text', value: '', pageIndex: 0,
    widgets: rects.map(([x, y, width, height]) => ({ pageIndex: extra.pageIndex ?? 0, rect: { x, y, width, height } })),
    ...extra,
  });

  it('orders boxes top-to-bottom, then left-to-right, treating near tops as one row', () => {
    const fields = [
      field('Right of row 1', [[300, 700, 100, 14]]),
      field('Below', [[20, 600, 100, 14]]),
      // Its top is 4 pt lower than the box beside it: still the same row.
      field('Left of row 1', [[20, 696, 100, 14]]),
      field('Page 2', [[20, 700, 100, 14]], { pageIndex: 1 }),
      field('Nowhere', []),
    ];
    const groups = buildInventory(fields);
    expect(groups.map(group => group.pageIndex)).toEqual([0, 1, null]);
    expect(groups[0].entries.map(entry => entry.name)).toEqual(['Left of row 1', 'Right of row 1', 'Below']);
    expect(groups[2].entries.map(entry => entry.name)).toEqual(['Nowhere']);
  });

  it('starts a new row when tops differ by more than 60% of the smaller box', () => {
    const rects = [
      { x: 300, y: 700, width: 50, height: 10 },
      { x: 20, y: 693, width: 50, height: 10 },
    ];
    expect(readingOrder(rects, rect => rect).map(rect => rect.x)).toEqual([300, 20]);
  });

  it('lists a linked field at each of its boxes and a radio group once', () => {
    const fields = [
      field('Date', [[20, 700, 100, 14], [20, 100, 100, 14]], { linked: true }),
      { ...field('Pick', [[20, 400, 12, 12], [60, 400, 12, 12]]), type: 'radio' as const, options: ['A', 'B'] },
    ];
    const [page] = buildInventory(fields);
    expect(page.entries.map(entry => [entry.name, entry.widgetIndex, entry.linked, entry.linkedCount]))
      .toEqual([['Date', 0, true, 2], ['Pick', 0, false, 1], ['Date', 1, true, 2]]);
  });

  it('makes readable labels from raw names', () => {
    expect(humanizeFieldName('topmostSubform[0].Page1[0].home_phone[0]')).toBe('Home phone');
    expect(humanizeFieldName('applicantName')).toBe('Applicant name');
  });

  it('ignores tooltips that only say "undefined"', async () => {
    expect(fieldLabel({ name: 'home_phone', tooltip: 'undefined' })).toBe('Home phone');
    expect(fieldLabel({ name: 'home_phone', tooltip: ' Home phone number ' })).toBe('Home phone number');
    const { inspection } = await openFixture(await escapedStyleForm());
    expect(inspection.formFields.find(item => item.name === 'Phone')?.tooltip).toBeUndefined();
  });
});

describe('unlink', () => {
  it('splits three boxes sharing a name into three fields with their own values and the same rects', async () => {
    const bytes = await linkedForm();
    const before = await inspectPdfDocument('linked.pdf', bytes);
    const date = before.inspection.formFields.find(field => field.name === 'Date')!;
    expect(date.linked).toBe(true);
    expect(before.inspection.formFields.find(field => field.name === 'Pick')?.linked).toBe(false);

    const result = await unlinkField(bytes, 'Date');
    // "Date (2)" already exists, so the new names skip it.
    expect(result.renamed).toEqual({ Date: ['Date (3)', 'Date (4)'] });
    const after = await inspectPdfDocument('linked.pdf', result.bytes);
    const names = ['Date', 'Date (3)', 'Date (4)'];
    const fields = names.map(name => after.inspection.formFields.find(field => field.name === name)!);
    expect(fields.map(field => field.widgets?.length)).toEqual([1, 1, 1]);
    expect(fields.map(field => field.widgets![0].rect)).toEqual(date.widgets!.map(widget => widget.rect));
    expect(fields.map(field => field.widgets![0].pageIndex)).toEqual([0, 0, 1]);
    expect(fields.every(field => !field.linked && field.multiline && field.maxLength === 20 && field.tooltip === 'Date signed')).toBe(true);
    expect(fields.map(field => field.value)).toEqual(['12/16/2026', '12/16/2026', '12/16/2026']);

    const doc = await PDFDocument.load(result.bytes);
    const form = doc.getForm();
    for (const name of names) {
      expect(fontSizeFromStyle(form.getTextField(name).acroField.getDefaultAppearance())).toBe(9);
    }
    form.getTextField('Date').setText('01/02/2027');
    expect(form.getTextField('Date (3)').getText()).toBe('12/16/2026');
  });

  it('unlinks every linked field, keeps a ticked box ticked once, and leaves radio groups alone', async () => {
    const result = await unlinkAll(await linkedForm());
    expect(result.renamed).toEqual({ Date: ['Date (3)', 'Date (4)'], OK: ['OK (2)'] });
    expect(result.split).toBe(3);
    const doc = await PDFDocument.load(result.bytes);
    const form = doc.getForm();
    expect(form.getCheckBox('OK').isChecked()).toBe(true);
    expect(form.getCheckBox('OK (2)').isChecked()).toBe(true);
    expect(form.getRadioGroup('Pick').acroField.getWidgets()).toHaveLength(2);
    expect(form.getFields().every(field => field.acroField.getWidgets().length === 1 || field.getName() === 'Pick')).toBe(true);
    // Nothing left to unlink.
    expect((await unlinkAll(result.bytes)).split).toBe(0);
  });
});

describe('autoFit', () => {
  it('shrinks long text to fit the width', () => {
    const fit = fitFontSize('A rather long street address, Apartment 12B', 150, 16, { maxSize: 10 });
    expect(fit.overflow).toBe(false);
    expect(fit.size).toBeLessThan(10);
    expect(fit.size).toBeGreaterThanOrEqual(6);
  });

  it('keeps short text at the box size and never enlarges', () => {
    expect(fitFontSize('Pat', 150, 40, { maxSize: 9 })).toEqual({ size: 9, overflow: false });
    expect(fitFontSize('Pat', 150, 40, { maxSize: 0 })).toEqual({ size: 10, overflow: false });
  });

  it('clamps at the minimum and flags overflow', () => {
    const fit = fitFontSize('This answer is far too long for a tiny box', 40, 12, { maxSize: 10, minSize: 6 });
    expect(fit).toEqual({ size: 6, overflow: true });
  });

  it('wraps multiline text and fits all lines in the height', () => {
    const text = 'One two three four five six seven eight nine ten eleven twelve';
    const fit = fitFontSize(text, 120, 40, { maxSize: 12, multiline: true });
    expect(fit.overflow).toBe(false);
    expect(fit.size).toBeLessThan(12);
    expect(fitFontSize(text, 120, 40, { maxSize: 12 }).size).toBeLessThan(fit.size);
  });

  it('measures with the real font when given one', async () => {
    const font = await (await PDFDocument.create()).embedFont(StandardFonts.Helvetica);
    const ours = fitFontSize('Springfield, Illinois 62704', 110, 16, { maxSize: 10 });
    const real = fitFontSize('Springfield, Illinois 62704', 110, 16, { maxSize: 10, font });
    expect(real).toEqual(ours);
  });

  it('edits the size in a text style string', () => {
    expect(withFontSize('/Helv 0 Tf 0 g', 7.5)).toBe('/Helv 7.5 Tf 0 g');
    expect(fontSizeFromStyle('0 g /TiRo 11 Tf')).toBe(11);
  });
});

describe('export paths', () => {
  it('editable keeps the fields with the typed values; flattened leaves none', async () => {
    const { source, pages, inspection } = await openFixture(await linkedForm());
    const long = 'A long answer that will not fit in this box at its own size';
    const values = { Date: 'Short', 'Date (2)': long, OK: false, Pick: 'B' };
    const editable = await exportModifiedPdf([source], pages, [], values, settings(false));
    expect(editable.verification.isValid).toBe(true);
    expect(editable.verification.checks.find(check => check.name === 'Fillable Boxes Kept')?.detail)
      .toBe('Reopened form still has 4 fields');
    const form = (await PDFDocument.load(editable.pdfBytes)).getForm();
    expect(form.getFields()).toHaveLength(4);
    expect(form.getTextField('Date').getText()).toBe('Short');
    expect(form.getTextField('Date (2)').getText()).toBe(long);
    expect(form.getCheckBox('OK').isChecked()).toBe(false);
    expect(form.getRadioGroup('Pick').getSelected()).toBe('B');
    // Auto-fit shrank the long answer below the box's own size and kept the short one at 9 pt.
    const ownSize = inspection.textSizes!['Date (2)'];
    expect(ownSize).toBeGreaterThan(0);
    expect(fontSizeFromStyle(form.getTextField('Date (2)').acroField.getDefaultAppearance())).toBeLessThan(ownSize);
    expect(fontSizeFromStyle(form.getTextField('Date').acroField.getDefaultAppearance())).toBe(9);

    const flat = await exportModifiedPdf([source], pages, [], values, settings(true));
    expect(flat.verification.isValid).toBe(true);
    const flatDoc = await PDFDocument.load(flat.pdfBytes);
    expect(flatDoc.getForm().getFields()).toHaveLength(0);
    expect(widgetCount(flatDoc)).toBe(0);
  });

  it('says why a fillable copy is not possible', async () => {
    const { pages } = await openFixture(await linkedForm());
    expect(editableExportBlocker(pages)).toBeNull();
    expect(editableExportBlocker([pages[1], pages[0]])).toMatch(/moved/);
    expect(editableExportBlocker([pages[0]])).toBeNull();
    expect(editableExportBlocker([...pages, { ...pages[0], pageId: 'x', sourceId: 'blank', isBlank: true }])).toMatch(/blank/);
    expect(editableExportBlocker(pages, { pageRange: 'current' })).toMatch(/whole/);
  });

  it('draws ticks and crosses as vectors where they were placed, on rotated pages too', async () => {
    const { source, pages } = await openFixture(await linkedForm());
    const rotated = pages.map(page => ({ ...page, rotationDelta: 90 as const }));
    const marks: OverlayObject[] = [
      { id: 'x', pageId: 'page-0', type: 'crossmark', x: 30, y: 40, width: 14, height: 14, zIndex: 1, strokeColor: '#000000', strokeWidth: 1.6 },
      { id: 'v', pageId: 'page-0', type: 'checkmark', x: 60, y: 40, width: 14, height: 14, zIndex: 2, strokeColor: '#000000', strokeWidth: 1.6 },
    ];
    for (const flatten of [true, false]) {
      const result = await exportModifiedPdf([source], rotated, marks, {}, settings(flatten));
      expect(result.verification.isValid).toBe(true);
      const page = (await PDFDocument.load(result.pdfBytes)).getPage(0);
      expect(page.getRotation().angle).toBe(90);
      // Flattened: drawn into the page. Editable: each mark is a Stamp
      // annotation above the boxes, drawn by the same code in page space.
      const content = page.node.Contents();
      const stamps = (page.node.Annots()?.asArray() ?? [])
        .map(ref => page.doc.context.lookup(ref))
        .filter((annot): annot is PDFDict => annot instanceof PDFDict && annot.get(PDFName.of('Subtype')) === PDFName.of('Stamp'))
        .map(annot => annot.lookup(PDFName.of('AP'), PDFDict).get(PDFName.of('N')));
      expect(stamps).toHaveLength(flatten ? 0 : 2);
      const streams = flatten ? (content instanceof PDFArray ? content.asArray() : [content]) : stamps;
      const text = streams.map(ref => {
        const stream = page.doc.context.lookup(ref as PDFRef);
        return stream instanceof PDFRawStream ? new TextDecoder().decode(decodePDFRawStream(stream).decode()) : '';
      }).join('\n');
      // The display frame is rotated onto the page: 0 1 -1 0 400 0 cm for a 400 pt page.
      expect(text).toMatch(/0 1 -1 0 400 0 cm/);
      // Two crossing strokes plus two tick strokes, as lines, with round caps.
      expect((text.match(/ l\b/g) ?? []).length).toBeGreaterThanOrEqual(4);
      expect(text).toMatch(/1 J/);
    }
  });

  it('maps the displayed page onto the page for every rotation', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 500]);
    const apply = (m: number[], x: number, y: number) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
    for (const angle of [0, 90, 180, 270]) {
      page.setRotation(degrees(angle));
      const frame = displayFrame(page);
      expect([frame.width, frame.height]).toEqual(angle % 180 ? [500, 300] : [300, 500]);
      // The displayed top-left corner (0, height in the bottom-up frame).
      const topLeft = apply(frame.matrix, 0, frame.height);
      const expected = { 0: [0, 500], 90: [0, 0], 180: [300, 0], 270: [300, 500] }[angle];
      expect(topLeft.map(value => Math.round(value))).toEqual(expected);
    }
    expect(page.getSize()).toEqual({ width: 300, height: 500 });
  });
});
