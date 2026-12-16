// Generated form fixtures for the forms tests. Nothing here is a real document.
import { PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRef, PDFArray, PDFDict, PDFString } from 'pdf-lib';
import { inspectPdfDocument } from '../../pdfEngine';
import type { PageNode, SourceDocument } from '../../../types';

/**
 * A form with the faults old PDF tools leave behind: an indirect /Rect, a
 * reversed rectangle made of indirect numbers, a dangling annotation
 * reference, a dangling kid reference, a widget without /P and a text field
 * without any /DA.
 */
export async function malformedForm(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  const form = doc.getForm();
  const name = form.createTextField('Name');
  name.addToPage(page, { x: 20, y: 340, width: 200, height: 16 });
  const city = form.createTextField('City');
  city.addToPage(page, { x: 20, y: 300, width: 200, height: 16 });
  const agree = form.createCheckBox('Agree');
  agree.addToPage(page, { x: 20, y: 260, width: 12, height: 12 });
  const notes = form.createTextField('Notes');
  notes.addToPage(page, { x: 20, y: 200, width: 150, height: 16 });
  notes.addToPage(page, { x: 200, y: 200, width: 150, height: 16 });

  const { context } = doc;
  // 1. Indirect /Rect.
  const nameWidget = name.acroField.getWidgets()[0];
  nameWidget.dict.set(PDFName.of('Rect'), context.register(context.obj([20, 340, 220, 356])));
  // 2. Reversed rectangle built from indirect numbers, and no /P.
  const cityWidget = city.acroField.getWidgets()[0];
  cityWidget.dict.set(PDFName.of('Rect'), context.obj([context.register(PDFNumber.of(220)), 300, 20, 316]));
  cityWidget.dict.delete(PDFName.of('P'));
  // 3. No text style anywhere for City.
  city.acroField.dict.delete(PDFName.of('DA'));
  cityWidget.dict.delete(PDFName.of('DA'));
  const acroForm = doc.catalog.lookup(PDFName.of('AcroForm'), PDFDict);
  acroForm.delete(PDFName.of('DA'));
  // 4. Dangling references on the page and in a field's kids.
  page.node.Annots()!.push(PDFRef.of(9990));
  (notes.acroField.dict.lookup(PDFName.of('Kids'), PDFArray)).push(PDFRef.of(9991));
  return doc.save({ updateFieldAppearances: false });
}

/** One page with a single source page node. */
export async function openFixture(bytes: Uint8Array, fileName = 'fixture.pdf') {
  const { sourceDoc, inspection } = await inspectPdfDocument(fileName, bytes);
  const pages: PageNode[] = inspection.pages.map((page, index) => ({
    pageId: `page-${index}`,
    sourceId: sourceDoc.sourceId,
    sourcePageIndex: index,
    rotationDelta: 0,
    width: page.width,
    height: page.height,
  }));
  return { source: sourceDoc as SourceDocument, inspection, pages };
}

/** A text field shown in three places: typing in one fills all three. */
export async function linkedForm(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const pageOne = doc.addPage([400, 400]);
  const pageTwo = doc.addPage([400, 400]);
  const form = doc.getForm();
  const date = form.createTextField('Date');
  date.setText('12/16/2026');
  date.enableMultiline();
  date.setMaxLength(20);
  date.addToPage(pageOne, { x: 40, y: 300, width: 120, height: 18 });
  date.addToPage(pageOne, { x: 200, y: 300, width: 120, height: 18 });
  date.addToPage(pageTwo, { x: 40, y: 100, width: 120, height: 18 });
  date.setFontSize(9);
  date.acroField.dict.set(PDFName.of('TU'), PDFHexString.fromText('Date signed'));
  form.createTextField('Date (2)').addToPage(pageTwo, { x: 40, y: 50, width: 120, height: 18 });
  const ok = form.createCheckBox('OK');
  ok.addToPage(pageOne, { x: 40, y: 200, width: 12, height: 12 });
  ok.addToPage(pageOne, { x: 80, y: 200, width: 12, height: 12 });
  ok.check();
  const pick = form.createRadioGroup('Pick');
  pick.addOptionToPage('A', pageOne, { x: 40, y: 150, width: 12, height: 12 });
  pick.addOptionToPage('B', pageOne, { x: 80, y: 150, width: 12, height: 12 });
  return doc.save();
}

/**
 * A text field whose style is written with an escape code ("\057" for "/"),
 * the way some form tools save it, and whose tooltip just says "undefined".
 */
export async function escapedStyleForm(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  const phone = doc.getForm().createTextField('Phone');
  phone.addToPage(page, { x: 40, y: 300, width: 160, height: 14 });
  phone.acroField.dict.set(PDFName.of('DA'), PDFString.of('\\057Helv 9 Tf 0 g'));
  phone.acroField.dict.set(PDFName.of('TU'), PDFString.of('undefined'));
  return doc.save({ updateFieldAppearances: false });
}
