// A flat (no form fields) page drawn from ruled lines, boxes and labels. Nothing here is a real form.
import { PDFDocument, PDFName, StandardFonts, rgb } from 'pdf-lib';

export interface FlatFixture {
  bytes: Uint8Array;
  /** Where the slots were drawn, in PDF user space [x1, y1, x2, y2]. */
  expected: { name: string; kind: 'text' | 'checkbox' | 'comb'; rect: [number, number, number, number]; maxLength?: number }[];
}

/**
 * Page 612x792 with: two ruled name cells (label inside, empty strip below), a row of
 * 9 equal comb cells, three tick boxes with text, a write-on line with a label, and a
 * "$" amount line with no box. Also a paragraph of body text that must not become a field.
 */
export async function makeFlatForm(options: { rotate?: 90 | 180 | 270; xfa?: boolean } = {}): Promise<FlatFixture> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  const seg = (x1: number, y1: number, x2: number, y2: number, t = 0.5) => page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: t, color: rgb(0, 0, 0) });
  const text = (s: string, x: number, y: number, size = 8) => page.drawText(s, { x, y, size, font });
  const box = (x: number, y: number, w: number, h: number) => page.drawRectangle({ x, y, width: w, height: h, borderWidth: 0.5, borderColor: rgb(0, 0, 0) });

  text('Employee withholding test form', 50, 750, 14);
  // Two name cells side by side, label at the top of each, empty strip below.
  box(40, 690, 250, 36); text('First name', 44, 716);
  box(290, 690, 250, 36); text('Last name', 294, 716);
  // A comb row: 9 cells of 14 x 18 with a label to the left.
  text('Account number', 40, 656);
  for (let i = 0; i < 9; i++) box(140 + i * 14, 650, 14, 18);
  // Tick boxes with text on the right.
  const ticks: [string, number][] = [['Single', 610], ['Married', 590], ['Head of household', 570]];
  for (const [label, y] of ticks) { box(60, y, 8, 8); text(label, 76, y + 1, 9); }
  // A write-on line with its label above and a hairline.
  text('Employer address', 40, 550);
  seg(40, 530, 340, 530, 0.5);
  // A dollar line.
  text('1 Wages and tips . . . . . . . . . . . . . . . . $', 40, 470, 9);
  // A paragraph: must not produce fields.
  const para = 'This certificate is used by your employer to work out how much tax to take from your pay. Read the instructions before you fill it in and keep a copy for your records.';
  text(para.slice(0, 92), 40, 420, 9); text(para.slice(92), 40, 408, 9);
  if (options.rotate) page.setRotation({ type: 'degrees', angle: options.rotate } as never);
  if (options.xfa) {
    // A leftover XFA entry on a form with no fields still counts as a dynamic form.
    const form = doc.getForm();
    form.acroForm.dict.set(PDFName.of('XFA'), doc.context.obj(['template', doc.context.register(doc.context.flateStream('<xdp/>'))]));
  }
  return {
    bytes: await doc.save({ useObjectStreams: false }),
    expected: [
      { name: 'First name', kind: 'text', rect: [40, 690, 290, 716] },
      { name: 'Last name', kind: 'text', rect: [290, 690, 540, 716] },
      { name: 'Account number', kind: 'comb', rect: [140, 650, 266, 668], maxLength: 9 },
      { name: 'Single', kind: 'checkbox', rect: [60, 610, 68, 618] },
      { name: 'Married', kind: 'checkbox', rect: [60, 590, 68, 598] },
      { name: 'Head of household', kind: 'checkbox', rect: [60, 570, 68, 578] },
    ],
  };
}
