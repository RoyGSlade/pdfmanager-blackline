// @vitest-environment node
import { afterAll, describe, expect, it } from 'vitest';
import { analyzeDocument } from '../../doc/analyze';
import { FIXTURE_LINES, makeScanPdf, makeTextCanvas, makeTextPdf } from '../../doc/testFixtures';
import { nodePlatform } from '../../platform/node';
import { createOcrService, defaultWorkerCount, linesToWords, PSM } from '../service';
import { extractTextLayerWords } from '../textLayer';

const service = createOcrService(nodePlatform, { maxWorkers: 2 });
afterAll(() => service.close());

const norm = (s: string) => s.toLowerCase().replace(/[^a-z ]/g, '');

describe('worker pool sizing', () => {
  it('defaults to min(cores - 1, 4), never below 1', () => {
    expect(defaultWorkerCount(1)).toBe(1);
    expect(defaultWorkerCount(2)).toBe(1);
    expect(defaultWorkerCount(4)).toBe(3);
    expect(defaultWorkerCount(16)).toBe(4);
    expect(createOcrService(nodePlatform, { cores: 8 }).maxWorkers).toBe(4);
    expect(createOcrService(nodePlatform, { cores: 8, maxWorkers: 2 }).maxWorkers).toBe(2);
  });
});

describe('linesToWords', () => {
  it('converts pixels to points and interpolates the baseline', () => {
    const words = linesToWords([{ words: [{ text: 'hi', x0: 300, y0: 300, x1: 600, y1: 450, confidence: 88 }], baseline: { x0: 0, y0: 440, x1: 1000, y1: 460 } }], 300);
    expect(words[0].box).toEqual({ x: 72, y: 72, w: 72, h: 36 });
    expect(words[0].baseline).toBeCloseTo((449 * 72) / 300, 2);
    expect(words[0].source).toBe('ocr');
    expect(words[0].confidence).toBe(88);
  });
  it('falls back to the box bottom without a baseline', () => {
    const words = linesToWords([{ words: [{ text: 'hi', x0: 0, y0: 0, x1: 100, y1: 150, confidence: 90 }] }], 300);
    expect(words[0].baseline).toBeCloseTo(36);
  });
});

describe('OCR service on a rendered image', () => {
  it('reads the text with point boxes, confidence and baselines', async () => {
    const canvas = makeTextCanvas();
    const words = await service.recognizeCanvas(canvas as never, 300, { psm: PSM.AUTO });
    const text = norm(words.map(w => w.text).join(' '));
    for (const line of FIXTURE_LINES) {
      const hits = norm(line).split(' ').filter(t => text.includes(t)).length;
      expect(hits / norm(line).split(' ').length).toBeGreaterThan(0.8);
    }
    const quick = words.find(w => norm(w.text) === 'quick')!;
    expect(quick).toBeDefined();
    expect(quick.confidence).toBeGreaterThan(60);
    // Line 1 baseline was drawn at y=90 px => 21.6 pt; the word box sits above it.
    expect(quick.baseline).toBeGreaterThan(18);
    expect(quick.baseline).toBeLessThan(25);
    expect(quick.box.y).toBeLessThan(quick.baseline);
    expect(quick.box.y + quick.box.h).toBeGreaterThan(quick.baseline - 2);
    // x: "The quick" starts at 40 px => about 9.6 pt from the left.
    const the = words.find(w => norm(w.text) === 'the')!;
    expect(the.box.x).toBeGreaterThan(8);
    expect(the.box.x).toBeLessThan(14);
  }, 60_000);

  it('reads only a crop but keeps full-page coordinates', async () => {
    const canvas = makeTextCanvas();
    // Second line only: baseline y = 200 px, so crop 130..230 px = 31.2..55.2 pt.
    const words = await service.recognizeCanvas(canvas as never, 300, { psm: PSM.SINGLE_LINE, crop: { x: 0, y: 31, w: 312, h: 25 } });
    const text = norm(words.map(w => w.text).join(' '));
    expect(text).toContain('pack');
    expect(text).not.toContain('quick');
    expect(Math.min(...words.map(w => w.box.y))).toBeGreaterThan(28);
  }, 60_000);

  it('returns nothing for a crop outside the page', async () => {
    const canvas = makeTextCanvas();
    expect(await service.recognizeCanvas(canvas as never, 300, { crop: { x: 5000, y: 5000, w: 10, h: 10 } })).toEqual([]);
  });
});

describe('text layer extractor', () => {
  it('returns words with boxes in points, top-left origin', async () => {
    const doc = await nodePlatform.loadPdf(await makeTextPdf());
    const words = await extractTextLayerWords(await doc.getPage(1));
    expect(words.map(w => w.text).slice(0, 4)).toEqual(['The', 'quick', 'brown', 'fox']);
    const the = words[0];
    // drawText at x=20, baseline y=250 from the bottom of a 300 pt page => 50 pt from the top.
    expect(the.box.x).toBeCloseTo(20, 0);
    expect(the.baseline).toBeCloseTo(50, 0);
    expect(the.box.y).toBeLessThan(50);
    expect(the.box.y + the.box.h).toBeGreaterThan(50);
    expect(the.source).toBe('textLayer');
    expect(the.confidence).toBe(100);
    // Lines are 40 pt apart.
    const pack = words.find(w => w.text === 'Pack')!;
    expect(pack.baseline - the.baseline).toBeCloseTo(40, 0);
    // Words in one line do not overlap and run left to right.
    expect(words[1].box.x).toBeGreaterThan(the.box.x + the.box.w - 1);
    await doc.loadingTask.destroy();
  });

  it('applies page rotation', async () => {
    const doc = await nodePlatform.loadPdf(await makeTextPdf(FIXTURE_LINES, 90));
    const page = await doc.getPage(1);
    const words = await extractTextLayerWords(page);
    const vp = page.getViewport({ scale: 1 });
    expect([vp.width, vp.height]).toEqual([300, 400]);
    for (const w of words) {
      expect(w.box.x).toBeGreaterThanOrEqual(-1);
      expect(w.box.x + w.box.w).toBeLessThanOrEqual(301);
      expect(w.box.y + w.box.h).toBeLessThanOrEqual(401);
    }
    await doc.loadingTask.destroy();
  });
});

describe('analyzeDocument', () => {
  it('uses the text layer and skips OCR for a born-digital page in auto mode', async () => {
    const doc = await nodePlatform.loadPdf(await makeTextPdf());
    const result = await analyzeDocument(doc, { ocr: 'auto', ocrService: service });
    const page = result.pages[0];
    expect(result.units).toBe('pt-top-left');
    expect(page.hasTextLayer).toBe(true);
    expect(page.words.every(w => w.source === 'textLayer')).toBe(true);
    expect(page.ocrDpi).toBeUndefined();
    expect([page.width, page.height, page.rotation]).toEqual([400, 300, 0]);
    await doc.loadingTask.destroy();
  });

  it('OCRs a scan in auto mode and finds no text layer', async () => {
    const doc = await nodePlatform.loadPdf(await makeScanPdf());
    const result = await analyzeDocument(doc, { ocr: 'auto', ocrService: service });
    const page = result.pages[0];
    expect(page.hasTextLayer).toBe(false);
    expect(page.words.length).toBeGreaterThan(15);
    expect(page.words.every(w => w.source === 'ocr')).toBe(true);
    expect(page.ocrDpi).toBe(300);
    expect(page.ocrMeanConfidence).toBeGreaterThan(60);
    await doc.loadingTask.destroy();
  }, 60_000);

  it('does not OCR when off, and force adds OCR words next to text-layer words', async () => {
    const doc = await nodePlatform.loadPdf(await makeScanPdf());
    const off = await analyzeDocument(doc, { ocr: 'off' });
    expect(off.pages[0].words).toEqual([]);
    await doc.loadingTask.destroy();
    const born = await nodePlatform.loadPdf(await makeTextPdf());
    const forced = await analyzeDocument(born, { ocr: 'force', ocrService: service, dpi: 200 });
    const sources = new Set(forced.pages[0].words.map(w => w.source));
    expect(sources).toEqual(new Set(['textLayer', 'ocr']));
    expect(forced.pages[0].ocrDpi).toBe(200);
    await born.loadingTask.destroy();
  }, 60_000);
});
