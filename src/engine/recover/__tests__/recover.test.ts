// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { recoverPdf } from '../index';
import { nodePlatform } from '../../platform/node';
import { extractTextLayerWords } from '../../ocr/textLayer';

async function sample(pages = 6): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= pages; i++) {
    const p = doc.addPage([300, 200]);
    p.drawText(`Page number ${i}`, { x: 20, y: 100, size: 18, font });
  }
  return doc.save({ useObjectStreams: false });
}

describe('recoverPdf', () => {
  it('keeps the complete pages of a file cut off mid-way and the output opens', async () => {
    const full = await sample();
    const cut = full.subarray(0, Math.floor(full.length * 0.6));
    await expect(nodePlatform.loadPdf(cut)).rejects.toBeDefined();
    const r = await recoverPdf(cut);
    expect(r.bytes).toBeDefined();
    expect(r.pagesRecovered).toBeGreaterThanOrEqual(1);
    expect(r.pagesRecovered).toBeLessThan(6);
    const doc = await nodePlatform.loadPdf(r.bytes!);
    expect(doc.numPages).toBe(r.pagesRecovered);
    const words = await extractTextLayerWords(await doc.getPage(1));
    expect(words.map(w => w.text).join(' ')).toBe('Page number 1');
    await doc.loadingTask.destroy();
  });

  it('keeps everything from a file that only lost its trailer', async () => {
    const full = await sample(3);
    const text = new TextDecoder('latin1').decode(full);
    const cutAt = text.lastIndexOf('xref');
    const r = await recoverPdf(full.subarray(0, cutAt));
    expect(r.pagesRecovered).toBe(3);
    expect(r.dropped).toEqual([]);
  });

  it('does not modify the input and reports nothing for garbage', async () => {
    const full = await sample(2);
    const copy = new Uint8Array(full);
    await recoverPdf(full.subarray(0, 900));
    expect(Buffer.from(full).equals(Buffer.from(copy))).toBe(true);
    const r = await recoverPdf(new TextEncoder().encode('not a pdf at all'));
    expect(r.bytes).toBeUndefined();
    expect(r.pagesRecovered).toBe(0);
  });

  it('rebuilds pages from page images when the page objects were cut off', async () => {
    // Hand-written file: two big image objects and nothing else (page tree lost).
    const img = (n: number) => `${n} 0 obj\n<< /Type /XObject /Subtype /Image /Width 1200 /Height 1600 /ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /JBIG2Decode /Length 20 >>\nstream\n12345678901234567890\nendstream\nendobj\n`;
    const body = `%PDF-1.4\n${img(1)}${img(2)}3 0 obj\n<< /Type /Page /Cont`;
    const r = await recoverPdf(new TextEncoder().encode(body));
    expect(r.pagesRebuilt).toBe(2);
    const pdf = await PDFDocument.load(r.bytes!);
    expect(pdf.getPageCount()).toBe(2);
    const size = pdf.getPage(0).getSize();
    expect(size.width).toBeCloseTo(144, 0); // 1200 px at the assumed 600 dpi
    expect(size.height).toBeCloseTo(192, 0);
  });
});
