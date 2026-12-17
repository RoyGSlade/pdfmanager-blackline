// Generated PDFs for the redaction tests. Nothing here is a real document; every number is made up.
import { PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib';
import { createCanvas } from '@napi-rs/canvas';
import { flattenFilledForm } from '../../forms/flattenBatch';

export const PLANTED = {
  ssn: '123-45-6789',
  ein: '98-7654321',
  account: '0012345678',
  routing: '021000021',
  comb: '555443333',
  keyword: 'Falcon',
};

/** A one-page form: printed text that holds a number, text fields that hold others, a comb box and a signature field. */
export async function makeFilledForm(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`Return for ${PLANTED.ssn}`);
  doc.setSubject(`Project ${PLANTED.keyword}`);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  page.drawText('Payee statement', { x: 50, y: 740, size: 16, font });
  page.drawText(`Printed copy of the number: ${PLANTED.ssn} (keep safe)`, { x: 50, y: 710, size: 11, font });
  page.drawText(`Project ${PLANTED.keyword} is confidential.`, { x: 50, y: 690, size: 11, font });
  const form = doc.getForm();
  const labels: [string, string, number][] = [
    ['Name', 'Jane Q Taxpayer', 650], ['SSN', PLANTED.ssn, 620], ['EIN', PLANTED.ein, 590], ['Account number', PLANTED.account, 560], ['Routing number', PLANTED.routing, 530],
  ];
  for (const [name, value, y] of labels) {
    page.drawText(name, { x: 50, y: y + 4, size: 9, font });
    const f = form.createTextField(name);
    f.addToPage(page, { x: 160, y, width: 220, height: 18, borderWidth: 1 });
    f.setText(value);
  }
  page.drawText('Comb', { x: 50, y: 504, size: 9, font });
  const comb = form.createTextField('Comb SSN');
  comb.setMaxLength(9);
  comb.enableCombing();
  comb.addToPage(page, { x: 160, y: 500, width: 180, height: 20, borderWidth: 1 });
  comb.setText(PLANTED.comb);
  page.drawText('Check', { x: 50, y: 474, size: 9, font });
  const check = form.createCheckBox('Agree');
  check.addToPage(page, { x: 160, y: 470, width: 14, height: 14 });
  check.check();
  const sig = form.createTextField('Signature');
  sig.addToPage(page, { x: 160, y: 420, width: 220, height: 30, borderWidth: 1 });
  sig.setText('J Taxpayer');
  form.updateFieldAppearances(font);
  // A text note annotation that repeats the number.
  const note = doc.context.obj({ Type: 'Annot', Subtype: 'Text', Rect: [400, 600, 420, 620], Contents: PDFString.of(`note ${PLANTED.ssn}`), F: 4 });
  page.node.addAnnot(doc.context.register(note));
  return doc.save({ useObjectStreams: false });
}


/** The same form flattened: values become page content inside form XObjects. */
export async function makeFlattenedForm(): Promise<Uint8Array> {
  return (await flattenFilledForm(await makeFilledForm())).bytes;
}

/** A scan: the page is one PNG of rendered text, with an invisible text layer on top (render mode 3). */
export async function makeScanWithHiddenLayer(): Promise<Uint8Array> {
  const canvas = createCanvas(1700, 600);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, 1700, 600);
  ctx.fillStyle = '#000';
  ctx.font = '60px sans-serif';
  ctx.fillText(`Taxpayer number ${PLANTED.ssn}`, 80, 160);
  ctx.fillText(`Project ${PLANTED.keyword} budget`, 80, 320);
  ctx.fillText('Nothing else on this page', 80, 480);
  const doc = await PDFDocument.create();
  const png = await doc.embedPng(canvas.toBuffer('image/png'));
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const w = 1700 * 72 / 200, h = 600 * 72 / 200;
  const page = doc.addPage([w, h]);
  page.drawImage(png, { x: 0, y: 0, width: w, height: h });
  // Real hidden text: render mode 3, drawn over the picture.
  const fontName = page.node.newFontDictionary('HT', font.ref);
  const hidden = `BT /${fontName.decodeText()} 21.6 Tf 3 Tr 28.8 ${(h - 57.6).toFixed(2)} Td (Taxpayer number ${PLANTED.ssn}) Tj 0 -57.6 Td (Project ${PLANTED.keyword} budget) Tj ET`;
  page.node.addContentStream(doc.context.register(doc.context.flateStream(hidden)));
  doc.setSubject(`about ${PLANTED.keyword}`);
  return doc.save({ useObjectStreams: false });
}

