// @vitest-environment node
import { afterAll, describe, expect, it } from 'vitest';
import { createCanvas } from '@napi-rs/canvas';
import { createOcrService } from '../../ocr/service';
import { nodePlatform } from '../../platform/node';
import { canvasToGray, cropGray } from '../gray';
import { rotateGray } from '../ops';
import { ocrGrayEnhanced } from '../ocr';
import { xyCutSplitter } from '../columns';

const service = createOcrService(nodePlatform, { maxWorkers: 2 });
afterAll(() => service.close());

const LEFT = ['Alpha bravo charlie delta', 'echo foxtrot golf hotel', 'india juliet kilo lima', 'mike november oscar papa', 'quebec romeo sierra tango'];
const RIGHT = ['One two three four five', 'six seven eight nine ten', 'eleven twelve thirteen fourteen', 'fifteen sixteen seventeen', 'eighteen nineteen twenty'];

function twoColumnPage(codes = false) {
  const w = 1700, h = 700;
  const c = createCanvas(w, h);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#000';
  ctx.font = '40px sans-serif';
  LEFT.forEach((t, i) => ctx.fillText(t, 60, 100 + i * 70));
  const right = codes ? ['Part CAT11098984033 and', 'manual FM 17-71 lists', 'figure 103 on page 12', ...RIGHT.slice(3)] : RIGHT;
  right.forEach((t, i) => ctx.fillText(t, 960, 100 + i * 70));
  ctx.fillRect(w / 2 - 2, 40, 3, 560); // column rule
  return canvasToGray(nodePlatform, c as never, 300);
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

describe('column splitter', () => {
  it('finds two columns in reading order', () => {
    const rects = xyCutSplitter({ minColumnHeightIn: 0.5, minRowGapIn: 0.5 }).split(twoColumnPage());
    expect(rects.length).toBe(2);
    expect(rects[0].x).toBeLessThan(rects[1].x);
    expect(rects[0].x + rects[0].w).toBeLessThan(rects[1].x + 20);
  });
});

describe('ocrGrayEnhanced', () => {
  it('reads each column as a block, left column first, without merging lines', async () => {
    const r = await ocrGrayEnhanced(service, nodePlatform, twoColumnPage(), { columns: xyCutSplitter({ minColumnHeightIn: 0.5, minRowGapIn: 0.5 }) });
    expect(r.blocks.length).toBe(2);
    const t = norm(r.text);
    expect(t.indexOf('alpha')).toBeGreaterThanOrEqual(0);
    expect(t.indexOf('alpha')).toBeLessThan(t.indexOf('quebec'));
    expect(t.indexOf('tango')).toBeLessThan(t.indexOf('eleven'));
    expect(norm(r.blocks[0].text)).toContain('echo foxtrot golf hotel');
    expect(norm(r.blocks[1].text)).toContain('six seven eight nine ten');
  }, 60_000);

  it('reads a skewed page and maps boxes back to the original frame', async () => {
    const page = twoColumnPage();
    const skewed = rotateGray(page, 2);
    const r = await ocrGrayEnhanced(service, nodePlatform, skewed, { columns: false });
    expect(Math.abs(r.skewDeg - 2)).toBeLessThan(0.4);
    const w = r.words.find(x => norm(x.text) === 'alpha');
    expect(w).toBeDefined();
    // "Alpha" starts at x=60px, baseline y=100px in the unrotated page; after rotating there and back it should sit in the skewed page near there (+- 40 px of 300 dpi = ~10 pt).
    const sk = skewed;
    expect(sk.width).toBe(1700);
    const cx = (w!.box.x + w!.box.w / 2) * 300 / 72;
    expect(cx).toBeGreaterThan(60);
    expect(cx).toBeLessThan(300);
  }, 60_000);

  it('keeps identifiers intact', async () => {
    const r = await ocrGrayEnhanced(service, nodePlatform, twoColumnPage(true), { columns: xyCutSplitter({ minColumnHeightIn: 0.5, minRowGapIn: 0.5 }) });
    expect(r.text).toContain('CAT11098984033');
    expect(r.text).toMatch(/17-71/);
  }, 60_000);

  it('crop helper keeps pixels', () => {
    expect(cropGray(twoColumnPage(), { x: 10, y: 10, w: 20, h: 20 }).data.length).toBe(400);
  });
});
