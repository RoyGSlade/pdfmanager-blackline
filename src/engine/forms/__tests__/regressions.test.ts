// Regression tests for the form editing and export review findings.
import { describe, expect, it } from 'vitest';
import {
  PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFObject, PDFRawStream, PDFRef, PDFStream, PDFString,
  decodePDFRawStream, degrees,
} from 'pdf-lib';
import { hoistInlineStreams, isWidgetAnnotation, sanitizeForms } from '../sanitize';
import { fillForm, flattenForm } from '../fill';
import { unlinkAll } from '../unlink';
import {
  MARK_ANNOTATION_PREFIX, displayFrame, editableExportBlocker, exportModifiedPdf, pageViewBox,
} from '../../pdfEngine';
import { widgetDisplayRect } from '../../../utils/coordinates';
import type { ExportSettings, OverlayObject, SourceDocument } from '../../../types';
import {
  backgroundBoxForm, brokenUntouchedForm, cropBoxForm, inlineStreamForm, linkedForm, noSubtypeForm, openFixture,
  radioLikeForm, staleAppearanceForm, unicodeForm,
} from './fixtures';

function settings(flattenForms: boolean): ExportSettings {
  return { format: 'final', quality: 'balanced', flattenForms, pageRange: 'all', fileName: 'copy' };
}

function streamText(doc: PDFDocument, value: PDFObject | undefined): string {
  const stream = value instanceof PDFRef ? doc.context.lookup(value) : value;
  if (stream instanceof PDFRawStream) return new TextDecoder('latin1').decode(decodePDFRawStream(stream).decode());
  return '';
}

/** Everything a page draws: its content streams plus every form XObject they (or those) name. */
function drawnText(doc: PDFDocument, pageIndex = 0): string {
  const page = doc.getPage(pageIndex);
  const contents = page.node.Contents();
  const parts = contents instanceof PDFArray ? contents.asArray() : [contents as PDFObject];
  const seen = new Set<PDFObject>();
  const collect = (resources: PDFObject | undefined): string[] => {
    const dict = resources instanceof PDFRef ? doc.context.lookup(resources) : resources;
    const xobjects = dict instanceof PDFDict ? dict.lookup(PDFName.of('XObject')) : undefined;
    if (!(xobjects instanceof PDFDict)) return [];
    return xobjects.values().flatMap(ref => {
      const stream = ref instanceof PDFRef ? doc.context.lookup(ref) : ref;
      if (!(stream instanceof PDFStream) || seen.has(stream)) return [];
      seen.add(stream);
      return [streamText(doc, stream), ...collect(stream.dict.get(PDFName.of('Resources')))];
    });
  };
  return [...parts.map(part => streamText(doc, part)), ...collect(page.node.get(PDFName.of('Resources')))].join('\n');
}

const hex = (text: string) => [...text].map(char => char.charCodeAt(0).toString(16).padStart(2, '0')).join('').toUpperCase();

function annotations(doc: PDFDocument, pageIndex = 0): PDFDict[] {
  return (doc.getPage(pageIndex).node.Annots()?.asArray() ?? []).map(ref => doc.context.lookup(ref) as PDFDict);
}

function initialValues(inspection: { formFields: { name: string; value: string | boolean }[] }): Record<string, string | boolean> {
  return Object.fromEntries(inspection.formFields.map(field => [field.name, field.value]));
}

describe('pre-filled answers with stale appearances (finding 1)', () => {
  it('redraws them before flattening and before dropping NeedAppearances', async () => {
    const { source, pages, inspection } = await openFixture(await staleAppearanceForm());
    const values = initialValues(inspection);
    expect(values).toEqual({ Name: 'JOHN SMITH', Agree: true });

    const flat = await exportModifiedPdf([source], pages, [], values, settings(true));
    expect(flat.verification.isValid).toBe(true);
    const flatDoc = await PDFDocument.load(flat.pdfBytes);
    expect(drawnText(flatDoc)).toContain(`<${hex('JOHN SMITH')}> Tj`);
    // The ticked checkbox burns in its on appearance (pdf-lib's stroked tick), not the empty Off one.
    expect(drawnText(flatDoc)).toMatch(/ m\n[^\n]+ l\n[^\n]+ l\nS\n/);

    const editable = await exportModifiedPdf([source], pages, [], values, settings(false));
    expect(editable.verification.isValid).toBe(true);
    const doc = await PDFDocument.load(editable.pdfBytes);
    const acroForm = doc.catalog.lookup(PDFName.of('AcroForm'), PDFDict);
    expect(acroForm.has(PDFName.of('NeedAppearances'))).toBe(false);
    const name = doc.getForm().getTextField('Name');
    expect(streamText(doc, name.acroField.getWidgets()[0].getNormalAppearance() as PDFObject)).toContain(`<${hex('JOHN SMITH')}> Tj`);
    expect(doc.getForm().getCheckBox('Agree').acroField.getWidgets()[0].getAppearanceState()).toBe(PDFName.of('Yes'));
  });
});

describe('characters Helvetica cannot encode (finding 4)', () => {
  it('keeps them in the stored answers and only substitutes in the drawing', async () => {
    const { source, pages, inspection } = await openFixture(await unicodeForm());
    const values: Record<string, string | boolean> = { ...initialValues(inspection), City: 'Kraków' };
    expect(values.Name).toBe('Łukasz Żółć');
    expect(values.Town).toBe('Łódź');

    const editable = await exportModifiedPdf([source], pages, [], values, settings(false));
    expect(editable.verification.isValid).toBe(true);
    const doc = await PDFDocument.load(editable.pdfBytes);
    const form = doc.getForm();
    expect(form.getTextField('Name').getText()).toBe('Łukasz Żółć');
    expect(form.getTextField('City').getText()).toBe('Kraków');
    const town = form.getDropdown('Town');
    expect(town.getSelected()).toEqual(['Łódź']);
    // The answer is one of the options, so the dropdown didn't become editable.
    expect(town.isEditable()).toBe(false);
    // Readers that can redraw boxes are asked to, from the real characters.
    expect(doc.catalog.lookup(PDFName.of('AcroForm'), PDFDict).lookup(PDFName.of('NeedAppearances'))?.toString()).toBe('true');
    const characters = editable.verification.checks.find(check => check.name === 'Characters');
    expect(characters?.detail).toMatch(/keep the real characters/);
  });
});

describe('widget annotations without /Subtype (finding 7)', () => {
  it('are named widgets by the sanitizer and burned in by the flattener', async () => {
    const doc = await PDFDocument.load(await noSubtypeForm());
    const report = sanitizeForms(doc);
    expect(report.fixedEntries).toBe(2);
    expect(annotations(doc).every(annot => annot.get(PDFName.of('Subtype')) === PDFName.of('Widget'))).toBe(true);

    const { source, pages } = await openFixture(await noSubtypeForm());
    const flat = await exportModifiedPdf([source], pages, [], { Name: 'JANE DOE' }, settings(true));
    expect(flat.verification.isValid).toBe(true);
    const flatDoc = await PDFDocument.load(flat.pdfBytes);
    expect(annotations(flatDoc)).toHaveLength(0);
    expect(drawnText(flatDoc).split(`<${hex('JANE DOE')}> Tj`).length - 1).toBe(2);
  });

  it('flattenForm and the proof use the same widget test', async () => {
    const doc = await PDFDocument.load(await noSubtypeForm());
    // Without the sanitizer: the bare kids still count as widgets and are removed.
    expect(annotations(doc).every(isWidgetAnnotation)).toBe(true);
    flattenForm(doc);
    expect(annotations(doc)).toHaveLength(0);
  });
});

describe('broken boxes the user never touched (finding 8)', () => {
  it('do not block either copy; a field whose /Kids broke gets its boxes back', async () => {
    const { source, pages, inspection } = await openFixture(await brokenUntouchedForm());
    expect(inspection.formFields.map(field => field.name).sort()).toEqual(['A', 'B', 'C', 'List']);
    expect(inspection.formFields.find(field => field.name === 'B')?.widgets).toHaveLength(2);
    expect(inspection.formFields.find(field => field.name === 'B')?.value).toBe('both');
    const values = { ...initialValues(inspection), A: 'alpha' };
    for (const flatten of [true, false]) {
      const result = await exportModifiedPdf([source], pages, [], values, settings(flatten));
      expect(result.verification.checks.filter(check => !check.passed)).toEqual([]);
      // The option list can't be redrawn (a choice Helvetica lacks) and keeps its look.
      expect(result.verification.checks.find(check => check.name === 'Boxes Kept As They Were')?.detail).toMatch(/List/);
    }
    const editable = await exportModifiedPdf([source], pages, [], values, settings(false));
    const form = (await PDFDocument.load(editable.pdfBytes)).getForm();
    expect(form.getTextField('B').acroField.getWidgets()).toHaveLength(2);
    expect(form.getTextField('A').getText()).toBe('alpha');
  });

  it('still fail the copy when the user changed that box', async () => {
    const { source, pages, inspection } = await openFixture(await brokenUntouchedForm());
    const result = await exportModifiedPdf([source], pages, [], { ...initialValues(inspection), List: 'Łukasz' }, settings(false));
    const drawn = result.verification.checks.find(check => check.name === 'Answers Drawn');
    expect(drawn?.passed).toBe(false);
    expect(drawn?.detail).toMatch(/List/);
  });
});

function crossOn(pageId: string, x: number, y: number): OverlayObject {
  return { id: `x-${x}-${y}`, pageId, type: 'crossmark', x, y, width: 14, height: 14, zIndex: 1, strokeColor: '#000000', strokeWidth: 1.6 };
}

describe('marks over boxes with a background (finding 2)', () => {
  it('sit in a Stamp annotation after the widgets in the editable copy', async () => {
    const { source, pages, inspection } = await openFixture(await backgroundBoxForm());
    const height = inspection.pages[0].height;
    // On the checkbox at (100, 200, 18 x 18): 2 pt in from its top-left corner.
    const mark = crossOn('page-0', 102, height - 218 + 2);
    const editable = await exportModifiedPdf([source], pages, [mark], initialValues(inspection), settings(false));
    expect(editable.verification.isValid).toBe(true);
    expect(editable.verification.checks.find(check => check.name === 'Marks On Top')?.passed).toBe(true);
    const doc = await PDFDocument.load(editable.pdfBytes);
    const annots = annotations(doc);
    const stampIndex = annots.findIndex(annot => annot.get(PDFName.of('Subtype')) === PDFName.of('Stamp'));
    const lastWidget = annots.map(annot => annot.get(PDFName.of('Subtype')) === PDFName.of('Widget')).lastIndexOf(true);
    expect(stampIndex).toBeGreaterThan(lastWidget);
    const stamp = annots[stampIndex];
    expect((stamp.lookup(PDFName.of('NM')) as PDFString).decodeText()).toBe(`${MARK_ANNOTATION_PREFIX}${mark.id}`);
    expect((stamp.lookup(PDFName.of('F')) as PDFNumber).asNumber() & 4).toBe(4);
    const rect = (stamp.lookup(PDFName.of('Rect'), PDFArray)).asArray().map(value => (value as PDFNumber).asNumber());
    // The annotation covers the mark (and no more than the mark plus its stroke).
    expect(rect[0]).toBeLessThanOrEqual(102);
    expect(rect[1]).toBeLessThanOrEqual(202);
    expect(rect[2]).toBeGreaterThanOrEqual(116);
    expect(rect[3]).toBeGreaterThanOrEqual(216);
    expect(rect[2] - rect[0]).toBeLessThan(30);
    const appearance = stamp.lookup(PDFName.of('AP'), PDFDict).get(PDFName.of('N'));
    const drawing = streamText(doc, appearance);
    expect((drawing.match(/ l\b/g) ?? []).length).toBe(2);
    expect(drawing).toMatch(/1 J/);
    // The page content itself no longer carries the strokes.
    const content = doc.getPage(0).node.Contents();
    const contentText = (content instanceof PDFArray ? content.asArray() : [content as PDFObject]).map(part => streamText(doc, part)).join('');
    expect(contentText).not.toMatch(/1 J/);

    const flat = await exportModifiedPdf([source], pages, [mark], initialValues(inspection), settings(true));
    expect(flat.verification.isValid).toBe(true);
    const flatDoc = await PDFDocument.load(flat.pdfBytes);
    expect(annotations(flatDoc)).toHaveLength(0);
    expect(drawnText(flatDoc)).toMatch(/1 J/);
  });
});

describe('pages measured by their CropBox (finding 9)', () => {
  it('uses the CropBox clipped to the MediaBox in inspection, on screen and in the display frame', async () => {
    const { source, pages, inspection } = await openFixture(await cropBoxForm());
    const shown = inspection.pages[0];
    expect(shown.width).toBeCloseTo(612, 5);
    expect(shown.height).toBeCloseTo(792, 5);
    expect(shown.x).toBeCloseTo(2.88, 5);
    expect(shown.y).toBeCloseTo(2.4, 5);
    // The box at (12.88, 22.4) in user space is 10 pt from the visible left edge and 20 pt above its bottom.
    const widget = inspection.formFields[0].widgets![0];
    const box = widgetDisplayRect(widget.rect, pages[0], 0, shown);
    expect(box.x).toBeCloseTo(10, 5);
    expect(box.y).toBeCloseTo(792 - 20 - 15, 5);

    const doc = await PDFDocument.load(await cropBoxForm());
    const page = doc.getPage(0);
    expect(pageViewBox(page)).toEqual({ x: 2.88, y: 2.4, width: expect.closeTo(612, 5), height: expect.closeTo(792, 5) });
    const frame = displayFrame(page);
    expect(frame.matrix.map(value => Math.round(value * 100) / 100)).toEqual([1, 0, 0, 1, 2.88, 2.4]);
    page.setRotation(degrees(90));
    const turned = displayFrame(page);
    expect([turned.width, turned.height].map(Math.round)).toEqual([792, 612]);
    // The displayed top-left corner is the visible box's bottom-left corner on a page turned 90 degrees.
    const [a, b, c, d, e, f] = turned.matrix;
    const topLeft = [a * 0 + c * turned.height + e, b * 0 + d * turned.height + f];
    expect(topLeft.map(value => Math.round(value * 100) / 100)).toEqual([2.88, 2.4]);

    // A mark placed on the box exports onto the box, not 2.88 pt left and 2.4 pt high.
    const mark = crossOn(pages[0].pageId, box.x, box.y);
    const flat = await exportModifiedPdf([source], pages, [mark], {}, settings(true));
    expect(drawnText(await PDFDocument.load(flat.pdfBytes))).toMatch(/1 0 0 1 2\.88 2\.4 cm/);
    const editable = await exportModifiedPdf([source], pages, [mark], {}, settings(false));
    const stamp = annotations(await PDFDocument.load(editable.pdfBytes)).find(annot => annot.get(PDFName.of('Subtype')) === PDFName.of('Stamp'))!;
    const rect = stamp.lookup(PDFName.of('Rect'), PDFArray).asArray().map(value => (value as PDFNumber).asNumber());
    expect(rect[0]).toBeLessThanOrEqual(12.88);
    expect(rect[0]).toBeGreaterThan(12.88 - 6);
    expect(rect[3]).toBeGreaterThanOrEqual(37.4);
    expect(rect[3]).toBeLessThan(37.4 + 6);
  });
});

describe('fillable copy blocker (finding 12)', () => {
  it('notices trailing pages that were deleted', async () => {
    const { source, pages } = await openFixture(await linkedForm());
    expect(editableExportBlocker(pages, undefined, [source])).toBeNull();
    expect(editableExportBlocker(pages.slice(0, 1), undefined, [source])).toMatch(/removed/);
    await expect(exportModifiedPdf([source], pages.slice(0, 1), [], {}, settings(false))).rejects.toThrow(/removed/);
  });
});

describe('inline appearance streams (finding 14)', () => {
  it('are moved out so the copy can use object streams', async () => {
    const doc = await PDFDocument.load(await inlineStreamForm());
    const widget = doc.getForm().getCheckBox('Inline').acroField.getWidgets()[0];
    const normal = widget.dict.lookup(PDFName.of('AP'), PDFDict).lookup(PDFName.of('N'), PDFDict);
    expect(normal.values().every(value => value instanceof PDFStream)).toBe(true);
    expect(hoistInlineStreams(doc)).toBe(2);
    expect(normal.values().every(value => value instanceof PDFRef)).toBe(true);

    const { source, pages } = await openFixture(await inlineStreamForm());
    const editable = await exportModifiedPdf([source], pages, [], { Inline: true }, settings(false));
    expect(editable.verification.isValid).toBe(true);
    const out = await PDFDocument.load(editable.pdfBytes);
    const outNormal = out.getForm().getCheckBox('Inline').acroField.getWidgets()[0].dict
      .lookup(PDFName.of('AP'), PDFDict).lookup(PDFName.of('N'), PDFDict);
    // Every state is its own object: none is written inside the (compressed) widget.
    expect(outNormal.values().every(value => value instanceof PDFRef)).toBe(true);
    expect(out.getForm().getCheckBox('Inline').isChecked()).toBe(true);
  });
});

describe('unlinking keeps actions and calculation order (finding 10)', () => {
  it('copies /AA to split-off boxes and lists calculating ones in /CO', async () => {
    const result = await unlinkAll(await radioLikeForm());
    expect(result.renamed).toEqual({ Total: ['Total (2)'], Sex: ['Sex (2)'] });
    const doc = await PDFDocument.load(result.bytes);
    const form = doc.getForm();
    const split = form.getTextField('Total (2)').acroField.dict.lookup(PDFName.of('AA'), PDFDict);
    expect(split.has(PDFName.of('F'))).toBe(true);
    expect(split.has(PDFName.of('C'))).toBe(true);
    const order = doc.catalog.lookup(PDFName.of('AcroForm'), PDFDict).lookup(PDFName.of('CO'), PDFArray).asArray();
    expect(order).toEqual([form.getTextField('Total').ref, form.getTextField('Total (2)').ref]);
    // Each checkbox box keeps its own state: the second one stays ticked.
    expect(form.getCheckBox('Sex').isChecked()).toBe(false);
    expect(form.getCheckBox('Sex (2)').isChecked()).toBe(true);
  });
});

describe('the proof tells the truth about the source (finding 11)', () => {
  it('says the file on disk is never changed and counts box fixes in the working copy', async () => {
    const { source, pages } = await openFixture(await linkedForm());
    const plain = await exportModifiedPdf([source], pages, [], {}, settings(true));
    const untouched = plain.verification.checks.find(check => check.name === 'Your File Untouched');
    expect(untouched?.passed).toBe(true);
    expect(untouched?.detail).toMatch(/matches the file you opened/);

    const edited: SourceDocument = { ...source, originalSha256: 'f'.repeat(64), boxFixes: 2 };
    const fixed = await exportModifiedPdf([edited], pages, [], {}, settings(true));
    const detail = fixed.verification.checks.find(check => check.name === 'Your File Untouched')?.detail;
    expect(detail).toMatch(/never changed/);
    expect(detail).toMatch(/2 box fixes/);
  });
});

describe('fillForm on its own', () => {
  it('reports a failure only for answers it wrote', async () => {
    const doc = await PDFDocument.load(await brokenUntouchedForm());
    const report = await fillForm(doc, { A: 'x' });
    expect(report.failed).toEqual([]);
    expect(report.keptLook).toEqual(['List']);
    expect(report.changed).toBe(1);
    // A box that couldn't be redrawn keeps NeedAppearances on for readers that can.
    expect(doc.catalog.lookup(PDFName.of('AcroForm'), PDFDict).lookup(PDFName.of('NeedAppearances'))?.toString()).toBe('true');
  });
});
