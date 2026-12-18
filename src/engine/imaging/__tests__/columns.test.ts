import { describe, expect, it } from 'vitest';
import { createGray, type GrayImage } from '../gray';
import { xyCutSplitter } from '../columns';
import { eraseRules, shearGray } from '../ops';
import { estimateShear } from '../skew';

const DPI = 200;

/** Newspaper-like page: `cols` columns of dashed "text lines", gutters between them. `drift` slides each row sideways. */
function newsPage(cols: number, opts: { drift?: number; rule?: boolean; headlineRows?: number } = {}): GrayImage {
  const w = 1600;
  const h = 2000;
  const g = createGray(w, h, DPI, 255);
  const colW = Math.floor((w - 200) / cols);
  const gut = 24;
  const cy = h / 2;
  const put = (x: number, y: number) => { if (x >= 0 && x < w && y >= 0 && y < h) g.data[y * w + x] = 0; };
  for (let y = 100; y < h - 100; y++) {
    const shift = Math.round((opts.drift ?? 0) * (y - cy));
    const inLine = y % 18 < 9; // 9 px ink band, 9 px gap: text lines
    for (let c = 0; c < cols; c++) {
      const x0 = 100 + c * colW;
      if (inLine) {
        // words of 40 px with 8 px spaces
        for (let x = x0; x < x0 + colW - gut; x++) if ((x - x0) % 48 < 40) put(x + shift, y);
      }
      if (opts.rule && c > 0 && (y * 7) % 23 !== 0) put(x0 - gut / 2 + shift + ((y >> 6) & 1), y); // thin broken, wobbling rule
    }
  }
  // wide headline lines crossing every gutter
  for (let r = 0; r < (opts.headlineRows ?? 0); r++) {
    const y0 = 300 + r * 600;
    for (let y = y0; y < y0 + 40; y++) for (let x = 100; x < w - 100; x++) if (x % 70 < 60) put(x + Math.round((opts.drift ?? 0) * (y - cy)), y);
  }
  return g;
}

const columnsFound = (rects: Array<{ x: number; w: number; h: number }>, minH: number) => rects.filter(r => r.h >= minH).length;

describe('column finder on scanned-newspaper problems', () => {
  it('splits clean columns', () => {
    const rects = xyCutSplitter().split(newsPage(4));
    expect(columnsFound(rects, 1500)).toBe(4);
  });

  it('is not fooled by a thin broken wobbling gutter rule', () => {
    const rects = xyCutSplitter().split(newsPage(4, { rule: true }));
    expect(columnsFound(rects, 1500)).toBe(4);
  });

  it('eraseRules follows a rule with gaps and sideways wobble', () => {
    const g = createGray(200, 600, DPI, 255);
    for (let y = 0; y < 600; y++) if (y % 40 !== 0) g.data[y * 200 + 100 + ((y >> 7) & 1)] = 0;
    eraseRules(g, 240, 128, { gap: 3, wobble: 1 });
    expect(g.data.filter(v => v === 0).length).toBe(0);
  });

  it('estimates sideways column drift and straightens it so columns split', () => {
    const drifted = newsPage(4, { drift: 0.012 });
    const sh = estimateShear(drifted);
    expect(Math.abs(sh.slope - 0.012)).toBeLessThan(0.003);
    expect(sh.confidence).toBeGreaterThan(1.15);
    const rects = xyCutSplitter().split(shearGray(drifted, sh.slope));
    expect(columnsFound(rects, 1500)).toBe(4);
  });

  it('reports no shear on a straight page', () => {
    const sh = estimateShear(newsPage(4));
    expect(Math.abs(sh.slope)).toBeLessThan(0.002);
  });

  it('keeps columns apart when headlines cross the gutters at several heights', () => {
    const rects = xyCutSplitter().split(newsPage(4, { headlineRows: 3, rule: true }));
    // every gutter is crossed by ink, yet the body between headlines must not be read as one wide block
    expect(rects.filter(r => r.w > 1000 && r.h > 300).length).toBe(0);
  });
});

describe('chunkTall (round 4 default of 3 inches per read)', () => {
  it('cuts a 7 inch column into 3 reads at the emptiest rows (4 or more at 1.5 inches), and leaves a 3.5 inch one whole', async () => {
    const { chunkTall } = await import('../ocr');
    const { createGray } = await import('../gray');
    const g = createGray(300, 1400, 200, 255); // 7 in tall at 200 dpi
    for (let y = 0; y < 1400; y += 20) for (let x = 20; x < 280; x++) for (let k = 0; k < 8; k++) g.data[(y + k) * 300 + x] = 0;
    expect(chunkTall(g, { x: 0, y: 0, w: 300, h: 1400 }, 3).length).toBe(3);
    expect(chunkTall(g, { x: 0, y: 0, w: 300, h: 1400 }, 1.5).length).toBeGreaterThanOrEqual(4);
    expect(chunkTall(g, { x: 0, y: 0, w: 300, h: 700 }, 3)).toHaveLength(1);
  });
});
