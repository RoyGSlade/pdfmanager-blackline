// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { inspectPdfDocument } from '../../pdfEngine';
import { makeScanPdf, makeTextPdf } from '../../doc/testFixtures';
import { nodePlatform } from '../node';
import { renderPageImage, renderPageToCanvas } from '../render';
import { PdfOpenError } from '../types';

describe('node platform', () => {
  it('opens a generated PDF and reports its size', async () => {
    const doc = await nodePlatform.loadPdf(await makeTextPdf());
    expect(doc.numPages).toBe(1);
    const page = await doc.getPage(1);
    expect(page.view).toEqual([0, 0, 400, 300]);
    await doc.loadingTask.destroy();
  });

  it('renders a page at the requested dpi with real pixels', async () => {
    const doc = await nodePlatform.loadPdf(await makeTextPdf());
    const image = await renderPageImage(nodePlatform, await doc.getPage(1), 144);
    expect([image.width, image.height, image.dpi]).toEqual([800, 600, 144]);
    const data = image.getData();
    expect(data.length).toBe(800 * 600 * 4);
    let dark = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i] < 100) dark++;
    expect(dark).toBeGreaterThan(500); // text was drawn
    expect(data[0]).toBe(255); // white corner
    await doc.loadingTask.destroy();
  });

  it('encodes PNG', async () => {
    const doc = await nodePlatform.loadPdf(await makeScanPdf());
    const canvas = await renderPageToCanvas(nodePlatform, await doc.getPage(1), 72);
    const png = await nodePlatform.canvasToPng(canvas);
    expect(Array.from(png.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
    await doc.loadingTask.destroy();
  });

  it('gives a clean PdfOpenError for damaged and cut-off files', async () => {
    const good = await makeTextPdf();
    await expect(nodePlatform.loadPdf(new TextEncoder().encode('not a pdf at all'))).rejects.toBeInstanceOf(PdfOpenError);
    await expect(nodePlatform.loadPdf(good.slice(0, Math.floor(good.length / 2)))).rejects.toBeInstanceOf(PdfOpenError);
  });

  it('runs an existing engine function (pdfEngine.inspectPdfDocument) under Node', async () => {
    const bytes = await makeTextPdf();
    const { sourceDoc, inspection } = await inspectPdfDocument('fixture.pdf', bytes);
    expect(sourceDoc.pageCount).toBe(1);
    expect(inspection.pages[0].width).toBe(400);
    expect(inspection.sha256).toMatch(/^[0-9a-f]{64}$/);
  });
});
