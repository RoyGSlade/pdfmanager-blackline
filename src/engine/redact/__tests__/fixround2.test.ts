// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { createCanvas } from '@napi-rs/canvas';
import { PDFDocument } from 'pdf-lib';
import type { Word } from '../../doc/model';
import { nodePlatform } from '../../platform/node';
import { compileTargets } from '../patterns';
import { approxFind, fuzzyBudget, fuzzyOcrMatches } from '../matching';
import { inkBox } from '../pixelocr';
import { redactPdf } from '../redact';

const word = (text: string, x: number): Word => ({ text, box: { x, y: 10, w: 40, h: 10 }, confidence: 80, baseline: 20, source: 'ocr' });

describe('fix round 2: pixel-read redaction', () => {
  it('finds a keyword read with a few wrong letters, and nothing unrelated', () => {
    expect(approxFind('adjustmentofartilleryfire', 'adiugtmentofarttllenyfe', fuzzyBudget(25)).length).toBe(1);
    expect(approxFind('militiaaffairs', 'completelydifferenttext', fuzzyBudget(14))).toEqual([]);
    expect(fuzzyBudget(4)).toBe(0);
  });
  it('covers the misread words of a keyword (and only keywords)', () => {
    const targets = compileTargets({ keywords: ['Special Warfare'], regex: ['\\d{3}-\\d{2}-\\d{4}'] });
    const words = [word('The', 0), word('SPEGIAL', 50), word('WARFARF', 100), word('school', 150)];
    const m = fuzzyOcrMatches(words, targets);
    expect(m.length).toBe(1);
    expect(m[0].words.map(w => w.text)).toEqual(['SPEGIAL', 'WARFARF']);
  });
  it('locates the ink on a mostly blank canvas', () => {
    const c = createCanvas(1000, 1000);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 1000, 1000);
    ctx.fillStyle = '#000'; ctx.fillRect(400, 500, 200, 100);
    const box = inkBox(c as never)!;
    expect(box.x).toBeLessThanOrEqual(400); expect(box.x + box.w).toBeGreaterThanOrEqual(600);
    expect(box.y).toBeLessThanOrEqual(500); expect(box.y + box.h).toBeGreaterThanOrEqual(600);
    expect(box.w).toBeLessThan(300);
  });
  it('removes small words on a big scanned page (read after cropping to the content)', async () => {
    const W = 1700, H = 2200;
    const canvas = createCanvas(W, H);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#000'; ctx.font = 'bold 34px sans-serif';
    ctx.fillText('CONFIDENTIAL OPERATIONS HANDBOOK', 560, 900);
    ctx.fillText('Fort Bragg Section Seven', 560, 980);
    const doc = await PDFDocument.create();
    const img = await doc.embedPng(canvas.toBuffer('image/png'));
    const page = doc.addPage([612, 792]);
    page.drawImage(img, { x: 0, y: 0, width: 612, height: 792 });
    const bytes = await doc.save({ useObjectStreams: false });
    const result = await redactPdf(bytes, { keywords: ['OPERATIONS HANDBOOK'] }, { platform: nodePlatform });
    expect(result.report.totalHits).toBeGreaterThan(0);
    expect(result.bytes).toBeDefined();
    expect(result.report.verification.ok).toBe(true);
  }, 120_000);
});
