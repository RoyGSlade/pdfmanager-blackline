// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { makeTextCanvas } from '../../doc/testFixtures';
import { nodePlatform } from '../../platform/node';
import { canvasToGray, cropGray, createGray, resizeGray } from '../gray';
import { connectedComponents, despeckle, normalizeBackground, rotateGray, sauvola, speckleLimit, suppressBleed } from '../ops';
import { estimateSkew } from '../skew';

const LINES = Array.from({ length: 9 }, (_, i) => `Line ${i + 1} of the testing text with some words to read`);
function textPage() {
  const canvas = makeTextCanvas(LINES, 1500, 1100, 36);
  return canvasToGray(nodePlatform, canvas as never, 200);
}

describe('rotate and skew', () => {
  it('estimates a known skew within 0.15 degrees and levels it below 0.5', () => {
    const page = textPage();
    for (const deg of [-3, -1.2, 0.6, 2.5, 4]) {
      const skewed = rotateGray(page, deg);
      const est = estimateSkew(skewed);
      expect(Math.abs(est.angle - deg)).toBeLessThan(0.15);
      const leveled = rotateGray(skewed, -est.angle);
      expect(Math.abs(estimateSkew(leveled).angle)).toBeLessThan(0.5);
    }
  });
  it('reports about zero for a level page', () => {
    expect(Math.abs(estimateSkew(textPage()).angle)).toBeLessThan(0.15);
  });
  it('returns zero for a blank page', () => {
    expect(estimateSkew(createGray(500, 500, 200)).angle).toBe(0);
  });
});

describe('background and speckle', () => {
  it('turns a gray, stained paper white while keeping ink dark', () => {
    const page = textPage();
    const stained = createGray(page.width, page.height, 200);
    for (let y = 0; y < page.height; y++) for (let x = 0; x < page.width; x++) {
      const cast = 150 + Math.round((x / page.width) * 60); // paper 150..210
      stained.data[y * page.width + x] = Math.round((page.data[y * page.width + x] / 255) * cast);
    }
    const norm = normalizeBackground(stained);
    let paper = 0, count = 0;
    for (let i = 0; i < norm.data.length; i += 97) { if (stained.data[i] > 140) { paper += norm.data[i]; count++; } }
    expect(paper / count).toBeGreaterThan(240);
    const ink = connectedComponents(norm, 100).length;
    expect(ink).toBeGreaterThan(200);
  });
  it('removes specks but keeps letter dots', () => {
    const page = textPage();
    const before = connectedComponents(page).length;
    const noisy = createGray(page.width, page.height, 200);
    noisy.data.set(page.data);
    for (let i = 0; i < 400; i++) { const x = (i * 7919) % (page.width - 3); const y = (i * 104729) % (page.height - 3); noisy.data[y * page.width + x] = 0; if (i % 3 === 0) noisy.data[y * page.width + x + 1] = 0; }
    const noisyCount = connectedComponents(noisy).length;
    const cleaned = despeckle(noisy, speckleLimit(200));
    const after = connectedComponents(cleaned).length;
    expect(after).toBeLessThan(noisyCount - 150);
    expect(Math.abs(after - before)).toBeLessThan(before * 0.08);
  });
  it('sauvola makes a bilevel image and bleed suppression whitens faint marks', () => {
    const page = textPage();
    const bin = sauvola(page);
    expect(new Set(bin.data).size).toBeLessThanOrEqual(2);
    const faint = createGray(100, 100, 200);
    faint.data.fill(255);
    for (let i = 0; i < 100; i++) faint.data[50 * 100 + i] = 190; // bleed-through
    for (let i = 0; i < 100; i++) faint.data[20 * 100 + i] = 0; // real ink
    const out = suppressBleed(faint);
    expect(out.data[50 * 100 + 10]).toBeGreaterThan(235);
    expect(out.data[20 * 100 + 10]).toBeLessThan(20);
  });
});

describe('resize and crop', () => {
  it('upscales by 2 and downsizes back close to the original', () => {
    const page = cropGray(textPage(), { x: 0, y: 0, w: 400, h: 300 });
    const up = resizeGray(page, 2);
    expect(up.width).toBe(800);
    expect(up.dpi).toBe(400);
    const back = resizeGray(up, 0.5);
    let diff = 0;
    for (let i = 0; i < page.data.length; i++) diff += Math.abs(page.data[i] - back.data[i]);
    expect(diff / page.data.length).toBeLessThan(12);
  });
});
