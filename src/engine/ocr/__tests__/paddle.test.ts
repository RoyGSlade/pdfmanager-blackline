// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { parseCharacterDict } from '../../platform/paddleNode';
import { ctcDecode, detectBoxes, hitsToWords, inkBounds, recognizeImage, sortReadingOrder, type Net, type RgbaImage } from '../paddle/core';

/** White image with black rectangles. */
function image(w: number, h: number, rects: Array<[number, number, number, number]>): RgbaImage {
  const data = new Uint8ClampedArray(w * h * 4).fill(255);
  for (const [x0, y0, x1, y1] of rects) {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) data.set([0, 0, 0, 255], (y * w + x) * 4);
  }
  return { width: w, height: h, data };
}

describe('paddle: dictionary', () => {
  it('reads single-quoted, double-quoted and plain list items', () => {
    const yml = "PostProcess:\n  name: CTCLabelDecode\n  character_dict:\n  - '0'\n  - A\n  - ''''\n  - '\"'\n  - \"\\\\\"\n  - $\nOther: 1\n";
    expect(parseCharacterDict(yml)).toEqual(['0', 'A', "'", '"', '\\', '$']);
  });
  it('fails clearly without a dictionary', () => {
    expect(() => parseCharacterDict('a: 1')).toThrow(/character_dict/);
  });
});

describe('paddle: CTC decoding and word boxes', () => {
  // classes: 0 blank, 1 'a', 2 'b', 3 (space, after the 2-char dict)
  const dict = ['a', 'b'];
  function probs(seq: number[], classes = 4): Float32Array {
    const d = new Float32Array(seq.length * classes);
    seq.forEach((c, t) => (d[t * classes + c] = 0.9));
    return d;
  }
  it('collapses repeats, drops blanks, maps the last class to a space', () => {
    const hits = ctcDecode(probs([1, 1, 0, 1, 3, 2, 2, 0]), 8, 4, dict);
    expect(hits.map(h => h.ch).join('')).toBe('aa b');
    expect(hits[0].tEnd).toBe(1);
  });
  it('splits words at spaces and gives each a confidence and ordered, non-overlapping extents', () => {
    const hits = ctcDecode(probs([1, 0, 2, 3, 2, 0, 1, 0]), 8, 4, dict);
    const words = hitsToWords(hits, 8, 80, 20);
    expect(words.map(w => w.text)).toEqual(['ab', 'ba']);
    expect(words[0].confidence).toBeCloseTo(90, 5);
    expect(words[0].x1).toBeLessThanOrEqual(words[1].x0);
    expect(words[0].x0).toBeGreaterThanOrEqual(0);
    expect(words[1].x1).toBeLessThanOrEqual(80);
  });
  it('splits at a wide gap when the model emitted no space', () => {
    const hits = ctcDecode(probs([1, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 2]), 23, 4, dict);
    expect(hitsToWords(hits, 23, 230, 20).map(w => w.text)).toEqual(['ab', 'ab']);
  });
});

describe('paddle: boxes', () => {
  it('finds the ink box and ignores a blank image', () => {
    const img = image(50, 40, [[10, 12, 30, 20]]);
    expect(inkBounds(img, { x0: 0, y0: 0, x1: 50, y1: 40 })).toEqual({ x0: 10, y0: 12, x1: 30, y1: 20 });
    expect(inkBounds(image(20, 20, []), { x0: 0, y0: 0, x1: 20, y1: 20 })).toBeNull();
  });
  it('treats light text on a dark ground as ink too', () => {
    const img = image(50, 40, []);
    img.data.fill(0);
    for (let i = 3; i < img.data.length; i += 4) img.data[i] = 255;
    for (let y = 10; y < 14; y++) for (let x = 5; x < 25; x++) img.data.set([255, 255, 255, 255], (y * 50 + x) * 4);
    expect(inkBounds(img, { x0: 0, y0: 0, x1: 50, y1: 40 })).toEqual({ x0: 5, y0: 10, x1: 25, y1: 14 });
  });
  it('orders boxes by row, then left to right', () => {
    const b = sortReadingOrder([{ x0: 60, y0: 1, x1: 90, y1: 11 }, { x0: 0, y0: 30, x1: 30, y1: 40 }, { x0: 0, y0: 0, x1: 30, y1: 10 }]);
    expect(b.map(r => [r.x0, r.y0])).toEqual([[0, 0], [60, 1], [0, 30]]);
  });
  it('detects boxes from a probability map and grows them (unclip)', async () => {
    const img = image(64, 64, []);
    const det: Net = {
      async run(_i, dims) {
        const h = dims[2], w = dims[3];
        const p = new Float32Array(h * w);
        for (let y = 20; y < 28; y++) for (let x = 8; x < 40; x++) p[y * w + x] = 0.9;
        for (let y = 50; y < 52; y++) for (let x = 2; x < 4; x++) p[y * w + x] = 0.9; // 2x2: too small
        return { data: p, dims: [1, 1, h, w] };
      },
    };
    const boxes = await detectBoxes(det, img);
    expect(boxes).toHaveLength(1);
    expect(boxes[0].x0).toBeLessThan(8);
    expect(boxes[0].x1).toBeGreaterThan(40);
    expect(boxes[0].y0).toBeLessThan(20);
    expect(boxes[0].y1).toBeGreaterThan(28);
  });
});

describe('paddle: whole image with fake nets', () => {
  it('reads a single line without detection and returns Tesseract-shaped lines', async () => {
    const img = image(120, 60, [[20, 20, 24, 36], [40, 20, 44, 36], [60, 20, 64, 36], [96, 20, 100, 36]]);
    let detCalled = false;
    const models = {
      det: { async run() { detCalled = true; return { data: new Float32Array(0), dims: [1, 1, 0, 0] }; } } as Net,
      rec: {
        async run(_i: Float32Array, dims: [number, number, number, number]) {
          const steps = dims[3] / 4;
          const classes = 4;
          const d = new Float32Array(steps * classes);
          for (let t = 0; t < steps; t++) d[t * classes] = 1; // blank everywhere
          d[2 * classes] = 0; d[2 * classes + 1] = 0.95; // 'a' at step 2
          d[4 * classes] = 0; d[4 * classes + 2] = 0.85; // 'b' at step 4
          return { data: d, dims: [1, steps, classes] };
        },
      } as Net,
      dict: ['a', 'b'],
    };
    const lines = await recognizeImage(models, img, { singleLine: true });
    expect(detCalled).toBe(false);
    expect(lines).toHaveLength(1);
    expect(lines[0].words).toHaveLength(1);
    const w = lines[0].words[0];
    expect(w.text).toBe('ab');
    expect(w.confidence).toBeCloseTo(90, 5);
    expect(w.x0).toBeGreaterThanOrEqual(20);
    expect(w.x1).toBeLessThanOrEqual(100);
    expect(w.y0).toBeGreaterThanOrEqual(20);
    expect(w.y1).toBeLessThanOrEqual(36);
  });
});
