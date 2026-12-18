// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { PDFArray, PDFDocument, PDFName, PDFRawStream, PDFStream } from 'pdf-lib';
import { nodePlatform } from '../../platform/node';
import { createOcrService } from '../../ocr/service';
import { redactPdf } from '../redact';

const SSN = '123-45-6789';

/** A one-page PDF that is a single full-page JPEG of text (no text layer at all). */
async function makeJpegScan(text = `Social security number ${SSN}`, extra?: (doc: PDFDocument, page: ReturnType<PDFDocument['addPage']>) => void): Promise<Uint8Array> {
  const canvas = createCanvas(1700, 600);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, 1700, 600);
  ctx.fillStyle = '#000';
  ctx.font = '70px sans-serif';
  ctx.fillText(text, 80, 160);
  ctx.fillText('Nothing else on this page', 80, 420);
  const doc = await PDFDocument.create();
  const jpg = await doc.embedJpg(canvas.toBuffer('image/jpeg'));
  const page = doc.addPage([1700 * 72 / 200, 600 * 72 / 200]);
  page.drawImage(jpg, { x: 0, y: 0, width: page.getWidth(), height: page.getHeight() });
  extra?.(doc, page);
  return doc.save({ useObjectStreams: false });
}

const filterNames = (s: PDFStream): string[] => {
  const f = s.dict.lookup(PDFName.of('Filter'));
  return f instanceof PDFArray ? f.asArray().map(x => String(x)) : f ? [String(f)] : [];
};

async function imageStreams(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const out: PDFRawStream[] = [];
  for (const [, o] of doc.context.enumerateIndirectObjects()) {
    if (o instanceof PDFRawStream && o.dict.lookup(PDFName.of('Subtype')) === PDFName.of('Image')) out.push(o);
  }
  return out;
}

/** OCR of every DCT image stream in the file, decoded by the test itself. */
async function ocrDctImages(bytes: Uint8Array): Promise<string[]> {
  const service = createOcrService(nodePlatform, { maxWorkers: 1 });
  const texts: string[] = [];
  try {
    for (const s of await imageStreams(bytes)) {
      if (!filterNames(s).includes('/DCTDecode')) continue;
      const img = await loadImage(Buffer.from(s.getContents()));
      const c = nodePlatform.createCanvas(img.width, img.height);
      (c.getContext('2d') as { drawImage(i: unknown, x: number, y: number): void }).drawImage(img, 0, 0);
      texts.push((await service.recognizeCanvas(c, 200, { psm: 11 })).map(w => w.text).join(' '));
    }
  } finally { await service.close(); }
  return texts;
}

describe('review round 1: R1 scanned JPEG page', () => {
  it('leaves no copy of the original scan in the output, and says so in its own check', async () => {
    const original = await makeJpegScan();
    expect((await ocrDctImages(original)).join(' ')).toMatch(/6789/); // the fixture really holds the SSN
    const { bytes, rejected, report } = await redactPdf(original, { pii: ['ssn'] }, { platform: nodePlatform, verifyOcr: 'matches' });
    expect(report.totalHits).toBeGreaterThan(0);
    const out = bytes ?? rejected!;
    const images = await imageStreams(out);
    expect(images.length).toBe(1);
    expect(images.some(s => filterNames(s).includes('/DCTDecode'))).toBe(false);
    expect((await ocrDctImages(out)).join(' ')).not.toMatch(/6789/);
    expect(report.verification.ok).toBe(true);
    expect(report.verification.checks.embeddedImages).toMatch(/clean/);
    expect(bytes).toBeDefined();
  }, 180000);
});

// ---------------------------------------------------------------------------------------------------------------
import { StandardFonts } from 'pdf-lib';
import { displayBoxToUser, rectsOverlap, type UserRect } from '../geometry';
import { parseContent } from '../tokenizer';
import { readPage, textView } from '../textmap';
import { inlineImagesInFile } from '../images';

const latin1 = new TextDecoder('latin1');

/** A US-letter document from raw content streams (one per page), with Helvetica as /F1. */
async function rawDoc(pages: string[], setup?: (doc: PDFDocument, pageIndex: number, page: ReturnType<PDFDocument['addPage']>) => void): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  pages.forEach((content, i) => {
    const page = doc.addPage([612, 792]);
    page.node.newFontDictionary('F1', font.ref);
    setup?.(doc, i, page);
    page.node.addContentStream(doc.context.register(doc.context.flateStream(content)));
  });
  return doc.save({ useObjectStreams: false });
}

async function pageText(bytes: Uint8Array, i: number) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const pt = await readPage(doc, i);
  return { pt, text: textView(pt.glyphs, false).text, doc };
}

describe('review round 1: R2 vector drawing under a box', () => {
  it('removes a path-drawn signature that sits under a --box redaction', async () => {
    const original = await rawDoc(['q 0 0 0 RG 3 w 100 700 m 130 740 160 660 200 710 c S Q q 0.9 g 400 100 50 20 re f Q BT /F1 12 Tf 72 600 Td (kept text) Tj ET']);
    const box = { page: 1, x: 90, y: 50, w: 120, h: 90 }; // display coords: user y 652..742
    const user = displayBoxToUser((await PDFDocument.load(original)).getPages()[0], box);
    const before = await readPage(await PDFDocument.load(original), 0);
    expect(before.paths.filter(p => rectsOverlap(p.box, user)).length).toBe(1);
    const { bytes, report } = await redactPdf(original, { boxes: [box] }, { platform: nodePlatform, verifyOcr: 'off' });
    expect(bytes).toBeDefined();
    expect(report.pages[0].rasterised).toBe(true);
    const { pt, text } = await pageText(bytes!, 0);
    // no path operation whose box meets the redaction survives (the black box itself is the one fill that does, and it is paint on a render)
    const ops = pt.page.ops.map(o => o.op);
    expect(ops).not.toContain('c');
    expect(ops).not.toContain('S');
    // the only fill left over the box is the black cover itself
    expect(pt.paths.filter(p => rectsOverlap(p.box, user)).length).toBe(1);
    expect(latin1.decode(pt.page.bytes)).not.toContain('700 m');
    expect(latin1.decode(pt.page.bytes)).toContain('400 100 50 20 re'); // a fill elsewhere on the page is left alone
    expect(ops).toContain('Do');
    expect(text).toContain('kept text');
    // the page's one picture is the render
    expect((await imageStreams(bytes!)).length).toBe(1);
  }, 120000);
});

describe('review round 1: R3 TJ gap and padded box', () => {
  it('leaves no gap equal to the removed advance, and pads the box past the glyphs', async () => {
    const original = await rawDoc(['BT /F1 12 Tf 72 700 Td [(Pay ) 0 (123-45-6789) 0 ( now)] TJ ET']);
    const advance = 9 * 556 + 2 * 333; // Helvetica widths of the SSN, in 1/1000 em
    const orig = await pageText(original, 0);
    const g = orig.pt.glyphs.find(x => x.text === '1')!;
    const { bytes } = await redactPdf(original, { pii: ['ssn'] }, { platform: nodePlatform, verifyOcr: 'off' });
    expect(bytes).toBeDefined();
    const out = await pageText(bytes!, 0);
    const nums: number[] = [];
    for (const op of out.pt.page.ops) if (op.op === 'TJ') for (const a of op.operands) if (a.t === 'arr') for (const it of a.items) if (it.t === 'num') nums.push(it.v);
    expect(nums.length).toBeGreaterThan(0);
    for (const n of nums) expect(Math.abs(Math.abs(n) - advance)).toBeGreaterThan(1);
    expect(Math.min(...nums)).toBeLessThan(-advance); // one displacement, past the end of the removed run
    expect(out.text).not.toContain('6789');
    // the black box reaches beyond the glyph boxes on every side
    const re = out.pt.page.ops.filter(o => o.op === 're').map(o => o.operands.map(a => (a.t === 'num' ? a.v : 0)));
    expect(re.length).toBe(1);
    const [x, y, w, h] = re[0];
    const last = orig.pt.glyphs.find(x2 => x2.text === '9')!;
    expect(x).toBeLessThanOrEqual(g.box[0] - 1);
    expect(x + w).toBeGreaterThanOrEqual(last.box[2] + 1);
    expect(y).toBeLessThanOrEqual(g.box[1] - 1);
    expect(y + h).toBeGreaterThanOrEqual(g.box[3] + 1);
  }, 60000);
});

describe('review round 1: shared and reused objects', () => {
  it('does not touch a page that shares a form XObject with a redacted page', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const form = doc.context.register(doc.context.flateStream('BT /F1 14 Tf 0 0 Td (Account 123-45-6789) Tj ET', {
      Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 300, 20], Resources: { Font: { F1: font.ref } },
    } as never));
    for (const y of [700, 650]) {
      const page = doc.addPage([612, 792]);
      page.node.set(PDFName.of('Resources'), doc.context.obj({ XObject: { Fm0: form } }));
      page.node.addContentStream(doc.context.register(doc.context.flateStream(`q 1 0 0 1 72 ${y} cm /Fm0 Do Q`)));
    }
    const original = await doc.save({ useObjectStreams: false });
    const { bytes, report } = await redactPdf(original, { boxes: [{ page: 1, x: 60, y: 70, w: 250, h: 30 }] }, { platform: nodePlatform, verifyOcr: 'off' });
    expect(report.verification.ok).toBe(true);
    expect((await pageText(bytes!, 0)).text).not.toContain('6789');
    expect((await pageText(bytes!, 1)).text).toContain('123-45-6789');
    const p2before = await readPage(await PDFDocument.load(original), 1);
    const p2after = (await pageText(bytes!, 1)).pt;
    expect(latin1.decode(p2after.page.bytes)).toBe(latin1.decode(p2before.page.bytes));
  }, 60000);

  it('fails closed (writes nothing) when an image that sat under a box is still painted on another page', async () => {
    const canvas = createCanvas(1700, 600);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 1700, 600); ctx.fillStyle = '#000'; ctx.font = '70px sans-serif';
    ctx.fillText(`Social security number ${SSN}`, 80, 160);
    const doc = await PDFDocument.create();
    const jpg = await doc.embedJpg(canvas.toBuffer('image/jpeg'));
    const p1 = doc.addPage([612, 216]);
    p1.drawImage(jpg, { x: 0, y: 0, width: 612, height: 216 });
    const p2 = doc.addPage([612, 792]);
    p2.drawImage(jpg, { x: 20, y: 20, width: 30, height: 6 }); // a speck: too small to be read or matched
    const original = await doc.save({ useObjectStreams: false });
    const { bytes, rejected, report } = await redactPdf(original, { pii: ['ssn'] }, { platform: nodePlatform, verifyOcr: 'matches' });
    expect(report.pages[0].rasterised).toBe(true);
    expect(bytes).toBeUndefined();
    expect(rejected).toBeDefined();
    expect(report.verification.ok).toBe(false);
    expect(report.verification.leaks.some(l => l.where === 'image')).toBe(true);
    expect(report.verification.checks.embeddedImages).toMatch(/leak|reachable/);
  }, 180000);

  it('fails the proof when an image cannot be decoded for checking and the page had a pixel redaction', async () => {
    const canvas = createCanvas(1700, 600);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 1700, 600); ctx.fillStyle = '#000'; ctx.font = '70px sans-serif';
    ctx.fillText(`Social security number ${SSN}`, 80, 160);
    const doc = await PDFDocument.create();
    const jpg = await doc.embedJpg(canvas.toBuffer('image/jpeg'));
    doc.addPage([612, 216]).drawImage(jpg, { x: 0, y: 0, width: 612, height: 216 });
    const bad = doc.context.register(doc.context.stream(new Uint8Array(400).fill(7), {
      Type: 'XObject', Subtype: 'Image', Width: 200, Height: 100, ColorSpace: 'DeviceRGB', BitsPerComponent: 8, Filter: 'DCTDecode',
    } as never));
    const p2 = doc.addPage([612, 792]);
    p2.node.set(PDFName.of('Resources'), doc.context.obj({ XObject: { Bad: bad } }));
    p2.node.addContentStream(doc.context.register(doc.context.flateStream('q 200 0 0 100 50 50 cm /Bad Do Q')));
    const original = await doc.save({ useObjectStreams: false });
    const { bytes, report } = await redactPdf(original, { pii: ['ssn'] }, { platform: nodePlatform, verifyOcr: 'matches' });
    expect(bytes).toBeUndefined();
    expect(report.verification.leaks.some(l => l.where === 'image' && l.target === 'undecodable')).toBe(true);
    expect(report.verification.checks.embeddedImages).toMatch(/could not be decoded/);
    // without a pixel redaction the same file is not blocked by it
    const plain = await redactPdf(original, { boxes: [{ page: 2, x: 400, y: 600, w: 20, h: 20 }] }, { platform: nodePlatform, verifyOcr: 'off' });
    expect(plain.report.verification.leaks).toEqual([]);
  }, 180000);

  it('removes an inline image under a redaction and reports no embedded image left', async () => {
    const canvas = createCanvas(800, 90);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 800, 90); ctx.fillStyle = '#000'; ctx.font = '60px sans-serif';
    ctx.fillText(`SSN ${SSN}`, 10, 65);
    const rgba = ctx.getImageData(0, 0, 800, 90).data;
    let hex = '';
    for (let i = 0; i < rgba.length; i += 4) hex += rgba[i].toString(16).padStart(2, '0');
    const original = await rawDoc([`q 400 0 0 45 100 600 cm BI /W 800 /H 90 /BPC 8 /CS /G /F /AHx ID ${hex}> EI Q BT /F1 12 Tf 72 500 Td (other text) Tj ET`]);
    const pre = await pageText(original, 0);
    expect(inlineImagesInFile(pre.doc, [pre.pt.page.bytes]).images.length).toBe(1); // the fixture does hold an inline image
    const { bytes, report } = await redactPdf(original, { boxes: [{ page: 1, x: 90, y: 140, w: 420, h: 60 }] }, { platform: nodePlatform, verifyOcr: 'matches' });
    expect(report.pages[0].rasterised).toBe(true);
    expect(bytes).toBeDefined();
    const out = await pageText(bytes!, 0);
    expect(out.text).toContain('other text');
    expect(out.pt.page.ops.some(o => o.op === 'BI')).toBe(false);
    expect(parseContent(out.pt.page.bytes).some(o => o.op === 'BI')).toBe(false);
    expect(report.verification.checks.embeddedImages).toMatch(/clean/);
    expect((await imageStreams(bytes!)).length).toBe(1);
  }, 180000);
});
