// Generated form fixtures for the forms tests. Nothing here is a real document.
import { PDFDocument, PDFHexString, PDFName, PDFNumber, PDFObject, PDFRef, PDFArray, PDFDict, PDFString, rgb } from 'pdf-lib';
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

/**
 * A form pre-filled the way scripts often do it: /V set after the empty
 * appearances were drawn, NeedAppearances on, and a checkbox whose /V names
 * its on state while /AS still says Off.
 */
export async function staleAppearanceForm(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  const form = doc.getForm();
  const name = form.createTextField('Name');
  name.addToPage(page, { x: 40, y: 300, width: 200, height: 18 });
  name.acroField.dict.set(PDFName.of('DA'), PDFString.of('/Helv 10 Tf 0 g'));
  const agree = form.createCheckBox('Agree');
  agree.addToPage(page, { x: 40, y: 250, width: 12, height: 12 });
  form.updateFieldAppearances();
  name.acroField.dict.set(PDFName.of('V'), PDFString.of('JOHN SMITH'));
  agree.acroField.dict.set(PDFName.of('V'), PDFName.of('Yes'));
  doc.catalog.lookup(PDFName.of('AcroForm'), PDFDict).set(PDFName.of('NeedAppearances'), doc.context.obj(true));
  return doc.save({ updateFieldAppearances: false });
}

/** Pre-filled answers the standard font can't encode, plus an empty City box. */
export async function unicodeForm(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  const form = doc.getForm();
  const name = form.createTextField('Name');
  name.addToPage(page, { x: 40, y: 300, width: 200, height: 18 });
  name.acroField.dict.set(PDFName.of('V'), PDFHexString.fromText('Łukasz Żółć'));
  form.createTextField('City').addToPage(page, { x: 40, y: 250, width: 200, height: 18 });
  const town = form.createDropdown('Town');
  town.addToPage(page, { x: 40, y: 200, width: 120, height: 18 });
  town.acroField.dict.set(PDFName.of('Opt'), doc.context.obj([PDFHexString.fromText('Łódź'), PDFHexString.fromText('Kraków')]));
  town.acroField.dict.set(PDFName.of('V'), PDFHexString.fromText('Łódź'));
  return doc.save({ updateFieldAppearances: false });
}

/** A text field shown twice whose widget kids carry no /Subtype. */
export async function noSubtypeForm(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  const name = doc.getForm().createTextField('Name');
  name.addToPage(page, { x: 40, y: 300, width: 200, height: 18 });
  name.addToPage(page, { x: 40, y: 200, width: 200, height: 18 });
  for (const widget of name.acroField.getWidgets()) widget.dict.delete(PDFName.of('Subtype'));
  return doc.save({ updateFieldAppearances: false });
}

/**
 * Faults in boxes nobody touches: a checkbox whose /AP /N points at nothing,
 * a field whose /Kids isn't an array (its two boxes still name it /Parent),
 * and an option list with a choice Helvetica can't draw.
 */
export async function brokenUntouchedForm(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  const form = doc.getForm();
  form.createTextField('A').addToPage(page, { x: 20, y: 340, width: 150, height: 16 });
  const b = form.createTextField('B');
  b.addToPage(page, { x: 20, y: 300, width: 150, height: 16 });
  b.addToPage(page, { x: 200, y: 300, width: 150, height: 16 });
  b.setText('both');
  const c = form.createCheckBox('C');
  c.addToPage(page, { x: 20, y: 260, width: 12, height: 12 });
  const list = form.createOptionList('List');
  list.addOptions(['Ann', 'Bob']);
  list.addToPage(page, { x: 20, y: 150, width: 120, height: 60 });
  list.select('Ann');
  form.updateFieldAppearances();
  list.acroField.dict.set(PDFName.of('Opt'), doc.context.obj([PDFHexString.fromText('Ann'), PDFHexString.fromText('Łukasz')]));
  c.acroField.getWidgets()[0].dict.set(PDFName.of('AP'), doc.context.obj({ N: PDFRef.of(9997) }));
  b.acroField.dict.set(PDFName.of('Kids'), PDFNumber.of(1));
  return doc.save({ updateFieldAppearances: false });
}

/** A checkbox and a text box painted with a white background (/MK /BG), like many real forms. */
export async function backgroundBoxForm(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  const form = doc.getForm();
  const box = form.createCheckBox('Evenings');
  box.addToPage(page, { x: 100, y: 200, width: 18, height: 18, backgroundColor: rgb(1, 1, 1) });
  const note = form.createTextField('Note');
  note.addToPage(page, { x: 100, y: 100, width: 150, height: 18, backgroundColor: rgb(1, 1, 1) });
  return doc.save();
}

/** A page whose CropBox sits inside its MediaBox (2.88 pt in, 2.4 pt up), with one text box. */
export async function cropBoxForm(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([618, 796.8]);
  page.setCropBox(2.88, 2.4, 612, 792);
  doc.getForm().createTextField('Name').addToPage(page, { x: 12.88, y: 22.4, width: 30, height: 15, borderWidth: 0 });
  return doc.save();
}

/**
 * A checkbox widget whose appearance streams are written inline inside its
 * /AP dictionary instead of as objects of their own (real forms do this).
 */
export async function inlineStreamForm(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  const box = doc.getForm().createCheckBox('Inline');
  box.addToPage(page, { x: 40, y: 300, width: 12, height: 12 });
  const widget = box.acroField.getWidgets()[0];
  const normal = widget.dict.lookup(PDFName.of('AP'), PDFDict).lookup(PDFName.of('N'), PDFDict);
  for (const state of normal.keys()) {
    const stream = doc.context.lookup(normal.get(state) as PDFRef);
    normal.set(state, stream as PDFObject);
  }
  return doc.save({ useObjectStreams: false });
}

/**
 * "Sex": one checkbox name with two boxes whose on states differ, so it works
 * like a radio button (the second box is ticked), and a shown-twice text
 * field with a format action and a calculate action listed in /CO.
 */
export async function radioLikeForm(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  const form = doc.getForm();
  const total = form.createTextField('Total');
  total.addToPage(page, { x: 40, y: 300, width: 150, height: 16 });
  total.addToPage(page, { x: 220, y: 300, width: 150, height: 16 });
  total.acroField.dict.set(PDFName.of('AA'), doc.context.obj({
    F: { S: 'JavaScript', JS: PDFString.of('AFNumber_Format(2, 0, 0, 0, "", true);') },
    C: { S: 'JavaScript', JS: PDFString.of('event.value = 1;') },
  }));
  const acroForm = doc.catalog.lookup(PDFName.of('AcroForm'), PDFDict);
  acroForm.set(PDFName.of('CO'), doc.context.obj([total.ref]));
  const sex = form.createCheckBox('Sex');
  sex.addToPage(page, { x: 40, y: 200, width: 12, height: 12 });
  sex.addToPage(page, { x: 80, y: 200, width: 12, height: 12 });
  const [first, second] = sex.acroField.getWidgets();
  for (const kind of ['N', 'D']) {
    const states = second.dict.lookup(PDFName.of('AP'), PDFDict).lookup(PDFName.of(kind));
    if (!(states instanceof PDFDict)) continue;
    const on = states.get(PDFName.of('Yes'));
    if (!on) continue;
    states.delete(PDFName.of('Yes'));
    states.set(PDFName.of('F'), on);
  }
  sex.acroField.dict.set(PDFName.of('V'), PDFName.of('F'));
  first.dict.set(PDFName.of('AS'), PDFName.of('Off'));
  second.dict.set(PDFName.of('AS'), PDFName.of('F'));
  return doc.save({ updateFieldAppearances: false });
}
