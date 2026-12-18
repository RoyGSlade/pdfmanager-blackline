// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { PDFDocument, PDFName, StandardFonts, concatTransformationMatrix, drawObject, popGraphicsState, pushGraphicsState } from 'pdf-lib';
import { nodePlatform } from '../../platform/node';
import { makeFillable } from '../fillable';

// A text page whose answer lines are 1-bit pictures, the way an OCR-converted scan stores them: a strip holding two rules,
// a rule stored as its own thin picture, all placed a hair rotated (0.17 degrees).
async function page(deg: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.TimesRoman);
  const pg = doc.addPage([612, 792]);
  const text = (s: string, x: number, y: number) => pg.drawText(s, { x, y, size: 9.5, font });
  let n = 0;
  const bits = (w: number, h: number, ink: (x: number, y: number) => boolean) => {
    const rb = Math.ceil(w / 8), b = new Uint8Array(rb * h).fill(0xff);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (ink(x, y)) b[y * rb + (x >> 3)] &= ~(0x80 >> (x & 7));
    return { b, w, h };
  };
  const place = (img: { b: Uint8Array; w: number; h: number }, x: number, y: number, wpt: number, hpt: number) => {
    const ref = doc.context.register(doc.context.flateStream(img.b, { Type: 'XObject', Subtype: 'Image', Width: img.w, Height: img.h, ColorSpace: 'DeviceGray', BitsPerComponent: 1 }));
    const name = PDFName.of(`Im${++n}`);
    pg.node.setXObject(name, ref);
    const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
    pg.pushOperators(pushGraphicsState(), concatTransformationMatrix(wpt * c, wpt * s, -hpt * s, hpt * c, x, y), drawObject(name), popGraphicsState());
  };
  text('Please answer every question in the space provided and return this form to the office before the closing date.', 54, 740);
  text('Describe the incident:', 54, 690);
  place(bits(1873, 162, (x, y) => ((y >= 58 && y <= 60) || (y >= 118 && y <= 120)) && x > 4 && x < 1868), 60, 640, 449.5, 38.9);
  text('Witness name:', 54, 610);
  place(bits(1850, 11, (x, y) => y >= 4 && y <= 6 && x > 4 && x < 1845), 115, 606.5, 444.3, 2.64);
  return doc.save();
}

describe('answer lines stored as 1-bit pictures on a text page', () => {
  it.each([0, 0.17])('finds every line, one field each (rotation %s degrees)', async deg => {
    const { fields } = await makeFillable(nodePlatform, await page(deg), { ocr: 'off' });
    const lines = fields.filter(f => f.kind === 'text' && f.box.w > 400).sort((a, b) => a.box.y - b.box.y);
    expect(lines).toHaveLength(3);
    expect(lines.every(f => f.box.h < 16)).toBe(true);
  });
});
