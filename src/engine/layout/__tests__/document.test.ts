// @vitest-environment node
import { PDFDocument, StandardFonts, setTextRenderingMode, TextRenderingMode } from 'pdf-lib';
import { createCanvas } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';
import { makeScanPdf, makeTextPdf } from '../../doc/testFixtures';
import type { PageImage } from '../../doc/model';
import { nodePlatform } from '../../platform/node';
import { splitColumnsFromImage } from '../columns';
import { guessKind, layoutPages, PDFJS_OPS, pageHasHiddenText } from '../document';
import { detectRules, findFrames, findInkRegions } from '../rules';

async function scanWithHiddenText(): Promise<Uint8Array> {
  const canvas = createCanvas(900, 300);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, 900, 300);
  ctx.fillStyle = '#000';
  ctx.font = '40px sans-serif';
  ctx.fillText('Pictured words', 40, 120);
  const doc = await PDFDocument.create();
  const img = await doc.embedPng(canvas.toBuffer('image/png'));
  const page = doc.addPage([300, 100]);
  page.drawImage(img, { x: 0, y: 0, width: 300, height: 100 });
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.pushOperators(setTextRenderingMode(TextRenderingMode.Invisible));
  page.drawText('hidden layer words here', { x: 10, y: 40, size: 12, font });
  return doc.save();
}

function imageOf(width: number, height: number, draw: (ctx: import('@napi-rs/canvas').SKRSContext2D) => void, dpi = 100): PageImage {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#000';
  draw(ctx);
  return nodePlatform.canvasToImage(canvas as never, dpi);
}

describe('pdf.js operator codes', () => {
  it('match the installed library', async () => {
    const { OPS } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    expect(PDFJS_OPS.setTextRenderingMode).toBe(OPS.setTextRenderingMode);
    expect(PDFJS_OPS.paintImageXObject).toBe(OPS.paintImageXObject);
    expect(PDFJS_OPS.paintInlineImageXObject).toBe(OPS.paintInlineImageXObject);
    expect(PDFJS_OPS.paintImageMaskXObject).toBe(OPS.paintImageMaskXObject);
    expect(PDFJS_OPS.paintImageXObjectRepeat).toBe(OPS.paintImageXObjectRepeat);
  });
});

describe('hidden text layer detection', () => {
  it('flags a scan that carries an invisible text layer, and only that', async () => {
    const hidden = await nodePlatform.loadPdf(await scanWithHiddenText());
    expect(await pageHasHiddenText(await hidden.getPage(1))).toBe(true);
    const plain = await nodePlatform.loadPdf(await makeScanPdf());
    expect(await pageHasHiddenText(await plain.getPage(1))).toBe(false);
    const born = await nodePlatform.loadPdf(await makeTextPdf());
    expect(await pageHasHiddenText(await born.getPage(1))).toBe(false);
  });

  it('ignores the hidden layer when reading words for layout (no OCR needed for the check: ocr off keeps it)', async () => {
    const doc = await nodePlatform.loadPdf(await scanWithHiddenText());
    const kept = await layoutPages(doc, nodePlatform, { ocr: 'off', imageEvidence: false });
    expect(kept[0].analysis.words.length).toBeGreaterThan(0);
    expect(kept[0].hiddenTextIgnored).toBe(false);
  });
});

describe('born-digital pages', () => {
  it('lays out a text-layer page without OCR', async () => {
    const doc = await nodePlatform.loadPdf(await makeTextPdf(['Alpha beta gamma delta', 'epsilon zeta eta theta', 'iota kappa lambda mu']));
    const pages = await layoutPages(doc, nodePlatform, { imageEvidence: true });
    expect(pages).toHaveLength(1);
    expect(pages[0].fromOcr).toBe(false);
    expect(pages[0].layout.blocks.length).toBeGreaterThan(0);
    expect(guessKind(pages)).toBe('book');
    const text = pages[0].layout.blocks.flatMap(b => b.lines.map(l => l.text)).join(' ');
    expect(text).toContain('Alpha beta gamma delta');
  });
});

describe('page image evidence', () => {
  it('finds long thin rules and closed frames, not text', () => {
    const img = imageOf(600, 400, ctx => {
      ctx.fillRect(40, 50, 500, 2); // horizontal rule
      ctx.fillRect(100, 100, 3, 200); // vertical rule
      // a frame
      ctx.fillRect(200, 150, 200, 2); ctx.fillRect(200, 300, 200, 2); ctx.fillRect(200, 150, 2, 150); ctx.fillRect(398, 150, 2, 152);
    });
    const rules = detectRules(img);
    expect(rules.filter(r => r.orientation === 'h').length).toBeGreaterThanOrEqual(3);
    expect(rules.filter(r => r.orientation === 'v').length).toBeGreaterThanOrEqual(3);
    const frames = findFrames(rules, 432, 288);
    expect(frames.length).toBe(1);
    expect(frames[0].box.x).toBeCloseTo((200 * 72) / 100, 0);
  });

  it('finds a picture-like ink area but not a text line', () => {
    const img = imageOf(600, 400, ctx => {
      ctx.fillRect(100, 100, 200, 150); // solid picture
      ctx.fillRect(350, 40, 200, 4); // thin line
    });
    const regions = findInkRegions(img, []);
    expect(regions).toHaveLength(1);
    expect(regions[0].w).toBeGreaterThan(100);
  });
});

describe('column splitter from the image', () => {
  it('finds three columns even with vertical rules in the gutters', () => {
    const img = imageOf(600, 800, ctx => {
      for (const x0 of [40, 230, 420]) {
        for (let y = 100; y < 700; y += 14) ctx.fillRect(x0, y, 140, 7); // text-like bars
      }
      ctx.fillRect(200, 90, 2, 620); // rule in gutter 1
      ctx.fillRect(390, 90, 2, 620); // rule in gutter 2
    });
    const cols = splitColumnsFromImage(img);
    expect(cols).toHaveLength(3);
    expect(cols[1].x).toBeGreaterThan(cols[0].x + cols[0].w - 1);
  });
});

describe('dropTextRules', () => {
  it('drops a long thin run that lies through the middle of words and keeps a real rule between lines', async () => {
    const { dropTextRules } = await import('../rules');
    const w = (x: number, y: number, h = 6) => ({ text: 'word', box: { x, y, w: 20, h }, confidence: 90, baseline: y + h, source: 'ocr' as const });
    const words = [w(10, 10), w(32, 10), w(54, 10), w(76, 10)];
    const textRun = { orientation: 'h' as const, box: { x: 10, y: 12.5, w: 86, h: 0.7 } };
    const realRule = { orientation: 'h' as const, box: { x: 10, y: 30, w: 86, h: 0.7 } };
    const tiny = { orientation: 'h' as const, box: { x: 10, y: 40, w: 12, h: 0.7 } };
    const kept = dropTextRules([textRun, realRule, tiny], words);
    expect(kept).toEqual([realRule]);
  });
});
