// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { PDFDocument, PDFName, PDFRawStream, StandardFonts, degrees } from 'pdf-lib';
import { makeScanPdf } from '../../doc/testFixtures';
import type { Word } from '../../doc/model';
import { extractTextLayerWords } from '../../ocr/textLayer';
import { nodePlatform } from '../../platform/node';
import { renderPageToCanvas } from '../../platform/render';
import { makeSearchable, stripTextObjects } from '../index';

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);

function word(text: string, x: number, y: number, w: number, h = 12): Word {
  return { text, box: { x, y, w, h }, confidence: 90, baseline: y + h * 0.8, source: 'ocr' };
}

describe('stripTextObjects', () => {
  it('removes invisible text objects and keeps visible ones', () => {
    const src = 'q 100 0 0 100 0 0 cm /Im1 Do Q\nBT 3 Tr /F1 12 Tf 10 10 Td (hidden words) Tj ET\nBT 0 Tr /F1 12 Tf 10 50 Td (shown) Tj ET\nBT /F1 12 Tf (also hidden after q) Tj ET';
    const r = stripTextObjects(enc(src));
    const out = dec(r.bytes);
    expect(out).not.toContain('hidden words');
    expect(out).toContain('(shown) Tj');
    expect(out).toContain('/Im1 Do');
    expect(r.removedHidden).toBe(1);
    expect(r.visibleText).toBe(2);
  });
  it('does not mistake strings, comments or inline image data for operators', () => {
    const src = 'BT 3 Tr (ET BT inside string \\) still) Tj ET % BT comment\nBI /W 1 /H 1 /BPC 8 /CS /G ID BT ET EI\nBT 0 Tr (keep) Tj ET';
    const r = stripTextObjects(enc(src));
    const out = dec(r.bytes);
    expect(r.removedHidden).toBe(1);
    expect(out).toContain('(keep) Tj');
    expect(out).toContain('ID BT ET EI');
  });
  it('tracks render mode through q/Q and reports unbalanced saves', () => {
    const r = stripTextObjects(enc('q 3 Tr BT (a) Tj ET Q BT (b) Tj ET q q'));
    expect(r.removedHidden).toBe(1);
    expect(r.visibleText).toBe(1);
    expect(r.graphicsDepth).toBe(2);
  });
});

describe('makeSearchable', () => {
  it('adds an invisible, positioned layer without touching the image or the visible page', async () => {
    const input = await makeScanPdf();
    const words = [word('Searchable', 40, 20, 80), word('invisible', 130, 20, 60), word('layer', 40, 50, 40)];
    const { bytes, stats } = await makeSearchable(input, [{ pageNumber: 1, words }]);
    expect(stats.wordsWritten).toBe(3);
    // Same image bytes
    const a = await PDFDocument.load(input);
    const b = await PDFDocument.load(bytes);
    const imgBytes = (d: PDFDocument) => {
      for (const [, o] of d.context.enumerateIndirectObjects()) {
        if (o instanceof PDFRawStream && o.dict.get(PDFName.of('Subtype'))?.toString() === '/Image') return o.contents;
      }
      return undefined;
    };
    expect(imgBytes(b)).toBeDefined();
    expect(Buffer.from(imgBytes(b)!).equals(Buffer.from(imgBytes(a)!))).toBe(true);
    // Text layer extractable at the right place
    const doc = await nodePlatform.loadPdf(bytes);
    const page = await doc.getPage(1);
    const got = await extractTextLayerWords(page);
    expect(got.map(w => w.text).join(' ')).toBe('Searchable invisible layer');
    const s = got.find(w => w.text === 'Searchable')!;
    expect(Math.abs(s.box.x - 40)).toBeLessThan(1.5);
    expect(Math.abs(s.box.w - 80)).toBeLessThan(4);
    // Visible pixels identical
    const before = await nodePlatform.loadPdf(input);
    const c1 = await renderPageToCanvas(nodePlatform, await before.getPage(1), 72);
    const c2 = await renderPageToCanvas(nodePlatform, page, 72);
    const d1 = nodePlatform.canvasToImage(c1, 72).getData();
    const d2 = nodePlatform.canvasToImage(c2, 72).getData();
    expect(Buffer.from(d1).equals(Buffer.from(d2))).toBe(true);
    await doc.loadingTask.destroy();
    await before.loadingTask.destroy();
  });

  it('replaces an earlier hidden layer', async () => {
    const d = await PDFDocument.create();
    const p = d.addPage([300, 200]);
    const ff = await d.embedFont(StandardFonts.Helvetica);
    p.node.newFontDictionary('F9', ff.ref);
    p.node.set(PDFName.of('Contents'), d.context.register(d.context.stream('BT 3 Tr /F9 14 Tf 20 100 Td (OLDLAYER) Tj ET')));
    const input = await d.save();
    const out = await makeSearchable(input, [{ pageNumber: 1, words: [word('NEWLAYER', 20, 30, 70)] }]);
    expect(out.stats.hiddenLayersRemoved).toBe(1);
    const doc = await nodePlatform.loadPdf(out.bytes);
    const got = (await extractTextLayerWords(await doc.getPage(1))).map(w => w.text);
    expect(got).toEqual(['NEWLAYER']);
    await doc.loadingTask.destroy();
  });

  it('places text correctly on rotated pages and leaves unlisted pages alone', async () => {
    const d = await PDFDocument.create();
    const p1 = d.addPage([300, 200]);
    p1.setRotation(degrees(90));
    d.addPage([300, 200]);
    const input = await d.save();
    const out = await makeSearchable(input, [{ pageNumber: 1, words: [word('Rotated', 30, 40, 60)] }]);
    expect(out.stats.pagesWritten).toBe(1);
    const doc = await nodePlatform.loadPdf(out.bytes);
    const w = (await extractTextLayerWords(await doc.getPage(1)))[0];
    expect(w.text).toBe('Rotated');
    expect(Math.abs(w.box.x - 30)).toBeLessThan(2);
    expect(Math.abs(w.box.w - 60)).toBeLessThan(4);
    expect((await extractTextLayerWords(await doc.getPage(2))).length).toBe(0);
    await doc.loadingTask.destroy();
  });
});
