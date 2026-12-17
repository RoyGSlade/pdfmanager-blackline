// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { makeScanPdf } from '../../doc/testFixtures';
import type { OcrService } from '../../ocr/service';
import { nodePlatform } from '../../platform/node';
import { PIXEL_PASSES, readPixels } from '../pixelocr';

describe('readPixels', () => {
  it('adds the passes of each extra size to the same list and skips a size that is almost the main one', async () => {
    const doc = await nodePlatform.loadPdf(await makeScanPdf());
    const page = await doc.getPage(1);
    const seen: number[] = [];
    const service = { maxWorkers: 1, recognizeCanvas: async (_c: unknown, dpi: number) => { seen.push(Math.round(dpi)); return []; }, ocrPage: async () => { throw new Error('unused'); }, close: async () => {} } as unknown as OcrService;
    const [passes] = await readPixels(nodePlatform, service, page, [undefined], 200, [100, 190]);
    expect(passes).toHaveLength(PIXEL_PASSES.length * 2); // 200 and 100; 190 is within 15 % of 200
    expect(seen.slice(0, PIXEL_PASSES.length).every(d => d === 200)).toBe(true);
    expect(seen.slice(PIXEL_PASSES.length).every(d => d === 100)).toBe(true);
    const [one] = await readPixels(nodePlatform, service, page, [undefined], 200);
    expect(one).toHaveLength(PIXEL_PASSES.length);
    await doc.loadingTask.destroy();
  });
});
