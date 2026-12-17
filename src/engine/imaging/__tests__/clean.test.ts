// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { PDFDocument, PDFRawStream, PDFName } from 'pdf-lib';
import { createCanvas } from '@napi-rs/canvas';
import { FIXTURE_LINES, makeTextCanvas, makeTextPdf } from '../../doc/testFixtures';
import { nodePlatform } from '../../platform/node';
import { renderPageToCanvas } from '../../platform/render';
import { cleanPdf, findFigureRegions, jpegComponents } from '../clean';
import { canvasToGray, createGray } from '../gray';
import { estimateSkew } from '../skew';
import { impulseNoiseFraction, removeImpulseNoise, rotateGray } from '../ops';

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

/** Page of text lines (rotated by `deg`) with a continuous-tone block, as a JPEG scan with `speckle` salt-and-pepper density. */
async function photoScan(deg: number, speckle: number): Promise<{ pdf: Uint8Array; block: { x: number; y: number; w: number; h: number } }> {
  const size = 1300;
  const src = makeTextCanvas(FIXTURE_LINES.concat(FIXTURE_LINES), size, 900, 44);
  const page = createCanvas(size, size);
  const ctx = page.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, size, size);
  ctx.drawImage(src, 0, 0);
  const block = { x: 300, y: 900, w: 700, h: 320 };
  const img = ctx.getImageData(block.x, block.y, block.w, block.h);
  for (let y = 0; y < block.h; y++) for (let x = 0; x < block.w; x++) {
    const v = 70 + Math.round(90 * (0.5 + 0.5 * Math.sin(x / 23) * Math.cos(y / 17)));
    const i = (y * block.w + x) * 4;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
    img.data[i + 3] = 255;
  }
  ctx.putImageData(img, block.x, block.y);
  const out = createCanvas(size, size);
  const o = out.getContext('2d');
  o.fillStyle = '#fff';
  o.fillRect(0, 0, size, size);
  o.translate(size / 2, size / 2);
  o.rotate((-deg * Math.PI) / 180);
  o.drawImage(page, -size / 2, -size / 2);
  o.setTransform(1, 0, 0, 1, 0, 0);
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const d = o.getImageData(0, 0, size, size);
  for (let i = 0; i < size * size * speckle; i++) {
    const p = Math.floor(rnd() * size * size) * 4;
    const v = rnd() < 0.5 ? 0 : 255;
    d.data[p] = d.data[p + 1] = d.data[p + 2] = v;
  }
  o.putImageData(d, 0, 0);
  const doc = await PDFDocument.create();
  const emb = await doc.embedJpg(out.toBuffer('image/jpeg', 92));
  const pg = doc.addPage([312, 312]);
  pg.drawImage(emb, { x: 0, y: 0, width: 312, height: 312 });
  return { pdf: await doc.save(), block };
}

describe('cleanPdf on mixed scans', () => {
  it('deskews a speckled photo+text scan, keeps the photo gray and writes a JPEG whose colour space matches its components', async () => {
    const { pdf } = await photoScan(3, 0.005);
    const r = await cleanPdf(nodePlatform, pdf, { encodeJpeg: jpeg });
    expect(r.pages[0].action).toBe('rerastered-gray');
    expect(Math.abs(r.pages[0].skewDeg - 3)).toBeLessThan(0.2);
    const doc = await PDFDocument.load(r.bytes);
    let comps = 0;
    let cs = '';
    for (const [, o] of doc.context.enumerateIndirectObjects()) {
      if (o instanceof PDFRawStream && o.dict.get(PDFName.of('Subtype'))?.toString() === '/Image') {
        comps = jpegComponents(o.contents);
        cs = o.dict.get(PDFName.of('ColorSpace'))!.toString();
      }
    }
    expect(cs).toBe(comps === 1 ? '/DeviceGray' : '/DeviceRGB');
    const out = await nodePlatform.loadPdf(r.bytes);
    const canvas = await renderPageToCanvas(nodePlatform, await out.getPage(1), 150);
    const g = canvasToGray(nodePlatform, canvas, 150);
    expect(Math.abs(estimateSkew(g).angle)).toBeLessThan(0.5);
    // The photo block is still continuous tone (not thresholded to black and white).
    let mid = 0;
    for (let y = 460; y < 540; y++) for (let x = 180; x < 480; x++) { const v = g.data[y * g.width + x]; if (v > 60 && v < 200) mid++; }
    expect(mid / (80 * 300)).toBeGreaterThan(0.6);
    await out.loadingTask.destroy();
  }, 60_000);

  it('keeps a bilevel scan bilevel and the halftone block as a gray image on top', async () => {
    const size = 1300;
    const text = makeTextCanvas(FIXTURE_LINES.concat(FIXTURE_LINES), size, 900, 44);
    const c = createCanvas(size, size);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, size, size);
    ctx.translate(size / 2, size / 2);
    ctx.rotate((-2.5 * Math.PI) / 180);
    ctx.drawImage(text, -size / 2, -size / 2);
    const g0 = canvasToGray(nodePlatform, c as never, 300);
    // 1-bit page + an ordered-dither halftone block
    const bayer = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
    for (let y = 900; y < 1250; y++) for (let x = 300; x < 1000; x++) g0.data[y * size + x] = (x * 3 + y * 2) % 16 < 3 + ((x + y) % 7) * 1 ? 0 : 255 - bayer[(y % 4) * 4 + (x % 4)] * 0;
    for (let i = 0; i < g0.data.length; i++) g0.data[i] = g0.data[i] < 128 ? 0 : 255;
    const rowBytes = Math.ceil(size / 8);
    const bits = new Uint8Array(rowBytes * size);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (g0.data[y * size + x] >= 128) bits[y * rowBytes + (x >> 3)] |= 0x80 >> (x & 7);
    const doc = await PDFDocument.create();
    const stream = doc.context.flateStream(bits, { Type: 'XObject', Subtype: 'Image', Width: size, Height: size, ColorSpace: 'DeviceGray', BitsPerComponent: 1 });
    const ref = doc.context.register(stream);
    const page = doc.addPage([312, 312]);
    page.node.set(PDFName.of('Resources'), doc.context.obj({ XObject: { Im0: ref } }));
    page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream('q 312 0 0 312 0 0 cm /Im0 Do Q')));
    const r = await cleanPdf(nodePlatform, await doc.save(), { encodeJpeg: jpeg });
    expect(r.pages[0].action).toBe('rerastered-bilevel');
    expect(r.pages[0].figures).toBeGreaterThan(0);
    const out = await PDFDocument.load(r.bytes);
    const kinds: string[] = [];
    for (const [, o] of out.context.enumerateIndirectObjects()) {
      if (o instanceof PDFRawStream && o.dict.get(PDFName.of('Subtype'))?.toString() === '/Image') kinds.push(o.dict.get(PDFName.of('BitsPerComponent'))!.toString());
    }
    expect(kinds).toContain('1');
    expect(kinds).toContain('8');
  }, 60_000);
});

describe('impulse noise and rotation', () => {
  it('removes isolated salt-and-pepper pixels but keeps one-pixel lines and counts the noise', () => {
    const g = createGray(200, 100, 150);
    for (let x = 20; x < 180; x++) g.data[50 * 200 + x] = 0; // a 1 px line
    const before = g.data.slice();
    expect(impulseNoiseFraction(g)).toBe(0);
    g.data[10 * 200 + 10] = 0;
    g.data[30 * 200 + 100] = 0;
    for (let y = 40; y < 60; y++) for (let x = 20; x < 40; x++) if (!(y === 50)) g.data[y * 200 + x] = 90; // gray block
    g.data[45 * 200 + 30] = 255; // white pepper in the block
    expect(impulseNoiseFraction(g)).toBeGreaterThan(0);
    removeImpulseNoise(g);
    expect(g.data[10 * 200 + 10]).toBe(255);
    expect(g.data[30 * 200 + 100]).toBe(255);
    expect(g.data[45 * 200 + 30]).toBe(90);
    for (let x = 60; x < 178; x++) expect(g.data[50 * 200 + x]).toBe(before[50 * 200 + x]);
  });

  it('rotates level with cubic sampling and reads back the JPEG component count', () => {
    const g = createGray(300, 300, 150);
    for (let y = 100; y < 104; y++) for (let x = 50; x < 250; x++) g.data[y * 300 + x] = 0;
    const r = rotateGray(rotateGray(g, 2, 255, true), -2, 255, true);
    let ink = 0;
    for (const v of r.data) if (v < 128) ink++;
    expect(ink).toBeGreaterThan(600);
    expect(jpegComponents(new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 10, 0, 10, 1, 1, 0x11, 0]))).toBe(1);
  });
});

describe('estimateSkew with big non-text blobs', () => {
  it('ignores a dark scan edge and a solid box when measuring text lines', () => {
    const src = makeTextCanvas(FIXTURE_LINES.concat(FIXTURE_LINES, FIXTURE_LINES), 1300, 1300, 44);
    const out = createCanvas(1300, 1300);
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, 1300, 1300);
    ctx.translate(650, 650);
    ctx.rotate((-2 * Math.PI) / 180);
    ctx.drawImage(src, -650, -650);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#222';
    ctx.fillRect(0, 0, 150, 1300); // dark spine along the left edge
    ctx.save();
    ctx.translate(900, 1000);
    ctx.rotate((-9 * Math.PI) / 180);
    ctx.fillRect(0, 0, 260, 150); // a tilted solid box
    ctx.restore();
    const g = canvasToGray(nodePlatform, out as never, 150);
    const e = estimateSkew(g);
    expect(Math.abs(e.angle - 2)).toBeLessThan(0.3);
  });
});

describe('estimateSkew with local ink on a dark cover', () => {
  it('measures the text of a mid-gray board that is itself rotated on a white surround, and the splat is smooth in the angle', () => {
    const src = makeTextCanvas(FIXTURE_LINES.concat(FIXTURE_LINES), 1100, 1100, 44);
    const board = createCanvas(1100, 1100);
    const bctx = board.getContext('2d');
    bctx.fillStyle = '#8c8c8c'; // a photographed cover: paper is mid-gray, print is only a little darker
    bctx.fillRect(0, 0, 1100, 1100);
    bctx.globalCompositeOperation = 'multiply';
    bctx.globalAlpha = 0.75;
    bctx.drawImage(src, 0, 0);
    const out = createCanvas(1300, 1300);
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, 1300, 1300);
    ctx.translate(650, 650);
    ctx.rotate((-3 * Math.PI) / 180); // the whole board is rotated: its outline is the longest straight line on the page
    ctx.drawImage(board, -550, -550);
    const g = canvasToGray(nodePlatform, out as never, 150);
    const local = estimateSkew(g, 6, { ink: 'local' });
    expect(Math.abs(local.angle - 3)).toBeLessThan(0.15);
    expect(local.confidence).toBeGreaterThan(1.3);
  });
});
