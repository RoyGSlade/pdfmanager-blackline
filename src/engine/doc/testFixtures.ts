/**
 * Generated PDFs and images for unit tests (Node only; never corpus files).
 * Born-digital pages come from pdf-lib text; "scans" are those pages rendered
 * to pixels and re-embedded as a plain image with no text layer.
 */
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { createCanvas } from '@napi-rs/canvas';

export const FIXTURE_LINES = [
  'The quick brown fox jumps over the lazy dog',
  'Pack my box with five dozen liquor jugs',
  'How vexingly quick daft zebras jump',
];

/** A US-letter-ish page (400x300 pt) with three lines of Helvetica 16 pt text at known positions. */
export async function makeTextPdf(lines: string[] = FIXTURE_LINES, rotate = 0): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([400, 300]);
  lines.forEach((line, i) => page.drawText(line, { x: 20, y: 250 - i * 40, size: 16, font }));
  if (rotate) page.setRotation({ type: 'degrees' as never, angle: rotate } as never);
  return doc.save();
}

/** Black text on white, drawn straight onto a canvas (for OCR on a small rendered image). */
export function makeTextCanvas(lines: string[] = FIXTURE_LINES, width = 1300, height = 420, fontPx = 44) {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#000';
  ctx.font = `${fontPx}px sans-serif`;
  lines.forEach((line, i) => ctx.fillText(line, 40, 90 + i * 110));
  return canvas;
}

/** A scan-like PDF: one page whose only content is a PNG of rendered text. No text layer. */
export async function makeScanPdf(lines: string[] = FIXTURE_LINES): Promise<Uint8Array> {
  const canvas = makeTextCanvas(lines);
  const png = canvas.toBuffer('image/png');
  const doc = await PDFDocument.create();
  const image = await doc.embedPng(png);
  // 1300x420 px at 300 dpi = 312x100.8 pt
  const w = (canvas.width * 72) / 300;
  const h = (canvas.height * 72) / 300;
  const page = doc.addPage([w, h]);
  page.drawImage(image, { x: 0, y: 0, width: w, height: h });
  return doc.save();
}
