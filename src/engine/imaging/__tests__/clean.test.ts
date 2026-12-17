// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { PDFDocument, PDFRawStream, PDFName } from 'pdf-lib';
import { createCanvas } from '@napi-rs/canvas';
import { FIXTURE_LINES, makeTextCanvas, makeTextPdf } from '../../doc/testFixtures';
import { nodePlatform } from '../../platform/node';
import { renderPageToCanvas } from '../../platform/render';
import { cleanPdf, findFigureRegions } from '../clean';
import { canvasToGray, createGray } from '../gray';
import { estimateSkew } from '../skew';

/** Scan PDF whose single image is the fixture text rotated by `deg` (bilevel PNG). */
async function skewedScan(deg: number): Promise<Uint8Array> {
  const src = makeTextCanvas(FIXTURE_LINES.concat(FIXTURE_LINES, FIXTURE_LINES), 1300, 1300, 44);
  const out = createCanvas(1300, 1300);
  const ctx = out.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, 1300, 1300);
  ctx.translate(650, 650);
  ctx.rotate((-deg * Math.PI) / 180);
  ctx.drawImage(src, -650, -650);
  const doc = await PDFDocument.create();
  const img = await doc.embedPng(out.toBuffer('image/png'));
  const page = doc.addPage([312, 312]);
  page.drawImage(img, { x: 0, y: 0, width: 312, height: 312 });
  return doc.save();
}

const jpeg = async (c: unknown, q: number) => new Uint8Array((c as { toBuffer(t: string, q: number): Buffer }).toBuffer('image/jpeg', q));

describe('cleanPdf', () => {
  it('straightens a skewed scan and keeps a level one byte for byte', async () => {
    const skewed = await skewedScan(2.5);
    const r = await cleanPdf(nodePlatform, skewed, { encodeJpeg: jpeg });
    expect(r.pages[0].action).toMatch(/rerastered/);
    expect(Math.abs(r.pages[0].skewDeg - 2.5)).toBeLessThan(0.3);
    const doc = await nodePlatform.loadPdf(r.bytes);
    const canvas = await renderPageToCanvas(nodePlatform, await doc.getPage(1), 150);
    const after = estimateSkew(canvasToGray(nodePlatform, canvas, 150));
    expect(Math.abs(after.angle)).toBeLessThan(0.5);
    await doc.loadingTask.destroy();

    const level = await skewedScan(0);
    const r2 = await cleanPdf(nodePlatform, level, { encodeJpeg: jpeg });
    expect(r2.pages[0].action).toBe('untouched-level');
    const imgBytes = async (b: Uint8Array) => {
      const d = await PDFDocument.load(b);
      for (const [, o] of d.context.enumerateIndirectObjects()) if (o instanceof PDFRawStream && o.dict.get(PDFName.of('Subtype'))?.toString() === '/Image') return o.contents;
    };
    expect(Buffer.from((await imgBytes(r2.bytes))!).equals(Buffer.from((await imgBytes(level))!))).toBe(true);
  }, 60_000);

  it('passes vector pages through untouched', async () => {
    const pdf = await makeTextPdf();
    const r = await cleanPdf(nodePlatform, pdf, { encodeJpeg: jpeg });
    expect(r.pages[0].action).toBe('untouched-vector');
  });
});

describe('findFigureRegions', () => {
  it('finds a continuous-tone block and ignores plain text', () => {
    const g = createGray(900, 900, 150);
    for (let y = 200; y < 600; y++) for (let x = 200; x < 700; x++) g.data[y * 900 + x] = 60 + ((x * 7 + y * 13) % 120);
    const boxes = findFigureRegions(g);
    expect(boxes.length).toBe(1);
    expect(boxes[0].x).toBeLessThan(260);
    expect(boxes[0].w).toBeGreaterThan(400);
    const text = canvasToGray(nodePlatform, makeTextCanvas() as never, 150);
    expect(findFigureRegions(text).length).toBe(0);
  });
});
