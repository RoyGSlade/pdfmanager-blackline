// @vitest-environment node
// Round 6: the default `clean` decides from the page itself (measured skew, speckle, oversize); no hidden switch.
import { describe, expect, it } from 'vitest';
import { PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { createCanvas } from '@napi-rs/canvas';
import { FIXTURE_LINES, makeTextCanvas, makeTextPdf } from '../../doc/testFixtures';
import { nodePlatform } from '../../platform/node';
import { cleanPdf } from '../clean';

const jpeg = async (c: unknown, q: number) => new Uint8Array((c as { toBuffer(t: string, q: number): Buffer }).toBuffer('image/jpeg', q));

/** A text page, rotated `deg`, with `speckle` share of random black/white pixels, as one embedded image. */
async function scan(opts: { deg?: number; speckle?: number; format: 'png' | 'jpg'; quality?: number; grain?: number }): Promise<Uint8Array> {
  const size = 1300;
  const src = makeTextCanvas(FIXTURE_LINES.concat(FIXTURE_LINES, FIXTURE_LINES), size, size, 44);
  const out = createCanvas(size, size);
  const c = out.getContext('2d');
  c.fillStyle = '#fff';
  c.fillRect(0, 0, size, size);
  c.translate(size / 2, size / 2);
  c.rotate((-(opts.deg ?? 0) * Math.PI) / 180);
  c.drawImage(src, -size / 2, -size / 2);
  c.setTransform(1, 0, 0, 1, 0, 0);
  let seed = 4242;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const d = c.getImageData(0, 0, size, size);
  if (opts.grain) for (let i = 0; i < size * size; i++) { const v = d.data[i * 4]; const n = Math.round((rnd() - 0.5) * opts.grain); const w = Math.max(0, Math.min(255, v + n)); d.data[i * 4] = d.data[i * 4 + 1] = d.data[i * 4 + 2] = w; }
  for (let i = 0; i < size * size * (opts.speckle ?? 0); i++) { const p = Math.floor(rnd() * size * size) * 4; const v = rnd() < 0.5 ? 0 : 255; d.data[p] = d.data[p + 1] = d.data[p + 2] = v; }
  c.putImageData(d, 0, 0);
  const doc = await PDFDocument.create();
  const img = opts.format === 'png' ? await doc.embedPng(out.toBuffer('image/png')) : await doc.embedJpg(out.toBuffer('image/jpeg', opts.quality ?? 92));
  const page = doc.addPage([312, 312]);
  page.drawImage(img, { x: 0, y: 0, width: 312, height: 312 });
  return doc.save();
}

/** The scan with a 1-bit image stream (what a fax or bilevel scanner writes). */
async function bilevelScan(deg: number, speckle: number): Promise<Uint8Array> {
  const size = 1300;
  const text = makeTextCanvas(FIXTURE_LINES.concat(FIXTURE_LINES, FIXTURE_LINES), size, size, 44);
  const c = createCanvas(size, size);
  const x = c.getContext('2d');
  x.fillStyle = '#fff';
  x.fillRect(0, 0, size, size);
  x.translate(size / 2, size / 2);
  x.rotate((-deg * Math.PI) / 180);
  x.drawImage(text, -size / 2, -size / 2);
  x.setTransform(1, 0, 0, 1, 0, 0);
  const d = x.getImageData(0, 0, size, size);
  let seed = 99;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const rowBytes = Math.ceil(size / 8);
  const bits = new Uint8Array(rowBytes * size);
  const white = (i: number) => d.data[i * 4] >= 128;
  const flip = new Set<number>();
  for (let i = 0; i < size * size * speckle; i++) flip.add(Math.floor(rnd() * size * size));
  for (let i = 0; i < size * size; i++) {
    let w = white(i);
    if (flip.has(i)) w = !w;
    if (w) bits[(Math.floor(i / size)) * rowBytes + ((i % size) >> 3)] |= 0x80 >> ((i % size) & 7);
  }
  const doc = await PDFDocument.create();
  const ref = doc.context.register(doc.context.flateStream(bits, { Type: 'XObject', Subtype: 'Image', Width: size, Height: size, ColorSpace: 'DeviceGray', BitsPerComponent: 1 }));
  const page = doc.addPage([312, 312]);
  page.node.set(PDFName.of('Resources'), doc.context.obj({ XObject: { Im0: ref } }));
  page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream('q 312 0 0 312 0 0 cm /Im0 Do Q')));
  return doc.save();
}

const imageBytes = (b: Uint8Array) => PDFDocument.load(b).then(d => {
  const out: Buffer[] = [];
  for (const [, o] of d.context.enumerateIndirectObjects()) if (o instanceof PDFRawStream && o.dict.get(PDFName.of('Subtype'))?.toString() === '/Image') out.push(Buffer.from(o.contents));
  return out;
});

describe('cleanPdf in auto mode (no force)', () => {
  it('straightens a skewed scan', async () => {
    const r = await cleanPdf(nodePlatform, await bilevelScan(2, 0), { encodeJpeg: jpeg });
    expect(r.pages[0].action).toBe('rerastered-bilevel');
    expect(r.pages[0].reasons).toContain('skew');
  }, 60_000);

  it('straightens a scan tilted 0.7 degrees, which the old 1 degree rule left alone', async () => {
    const r = await cleanPdf(nodePlatform, await bilevelScan(0.7, 0), { encodeJpeg: jpeg });
    expect(r.pages[0].action).toBe('rerastered-bilevel');
    expect(r.pages[0].reasons).toContain('skew');
  }, 60_000);

  it('removes speckle from a level scan', async () => {
    const r = await cleanPdf(nodePlatform, await bilevelScan(0, 0.004), { encodeJpeg: jpeg });
    expect(r.pages[0].action).toBe('rerastered-bilevel');
    expect(r.pages[0].reasons).toContain('speckle');
  }, 60_000);

  it('leaves a clean, level scan byte for byte', async () => {
    const pdf = await bilevelScan(0, 0);
    const r = await cleanPdf(nodePlatform, pdf, { encodeJpeg: jpeg });
    expect(r.pages[0].action).toBe('untouched-level');
    const [a, b] = [await imageBytes(pdf), await imageBytes(r.bytes)];
    expect(b.length).toBe(1);
    expect(b[0].equals(a[0])).toBe(true);
  }, 60_000);

  it('leaves a clean, level, already compact gray JPEG scan alone', async () => {
    const pdf = await scan({ format: 'jpg', quality: 55 });
    const r = await cleanPdf(nodePlatform, pdf, { encodeJpeg: jpeg });
    expect(r.pages[0].action).toBe('untouched-level');
  }, 60_000);

  it('re-encodes an oversized level gray JPEG scan when that saves at least a quarter', async () => {
    const pdf = await scan({ format: 'jpg', quality: 100, grain: 6 });
    const r = await cleanPdf(nodePlatform, pdf, { encodeJpeg: jpeg });
    expect(r.pages[0].action).toBe('rerastered-gray');
    expect(r.pages[0].reasons).toContain('oversized');
    expect(r.bytesOut).toBeLessThan(r.bytesIn * 0.8);
  }, 60_000);

  it('passes a vector page through untouched', async () => {
    const pdf = await makeTextPdf();
    const r = await cleanPdf(nodePlatform, pdf, { encodeJpeg: jpeg });
    expect(r.pages[0].action).toBe('untouched-vector');
  });
});
