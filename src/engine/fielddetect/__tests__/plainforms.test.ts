import { describe, expect, it } from 'vitest';
import { detectFields } from '../detect';
import { analyseScan, estimateTilt, findMarks, joinBrokenRules, levelGray, rgbaToGray, makeFrame } from '../rasterstruct';
import { separateBoxes } from '../page';
import type { PageVectors, Rect, Rule } from '../vector';
import type { Word } from '../../doc/model';

const word = (text: string, x: number, y: number, w: number, hh = 9): Word => ({ text, box: { x, y, w, h: hh }, confidence: 1, source: 'textLayer' } as unknown as Word);
const h = (at: number, from: number, to: number, width = 0.6): Rule => ({ dir: 'h', at, from, to, width });
const v = (at: number, from: number, to: number): Rule => ({ dir: 'v', at, from, to, width: 0.6 });
const frame = (x: number, y: number, w: number, hh: number): { rules: Rule[]; rect: Rect } => ({
  rules: [h(y, x, x + w), h(y + hh, x, x + w), v(x, y, y + hh), v(x + w, y, y + hh)],
  rect: { x, y, w, h: hh, stroked: true, lineWidth: 0.6, inXObject: false },
});
const page = (rules: Rule[], rects: Rect[] = []): PageVectors => ({ width: 612, height: 792, rules, rects, whites: [], images: 0 });
const run = (vec: PageVectors, words: Word[], opts = {}) => detectFields(vec, words, 1, { notFormGuard: false, ...opts });

describe('plain forms (vector)', () => {
  it('a prompt followed by two writing lines is one field per line, in one group', () => {
    const vec = page([h(310, 70, 293), h(330, 70, 293)]);
    const words = ['Please', 'share', 'any', 'additional', 'information'].map((t, k) => word(t, 70 + k * 40, 281, 36));
    const f = run(vec, words);
    expect(f).toHaveLength(2);
    expect(f[0].group).toBeDefined();
    expect(f[1].group).toBe(f[0].group);
    expect(f.map(x => x.line)).toEqual([1, 2]);
    expect(run(vec, words, { eachAnswerLine: false })).toHaveLength(1);
  });

  it('labelled lines that stack are separate fields, not one writing area', () => {
    const rules = [h(200, 120, 400), h(226, 120, 400), h(252, 120, 400)];
    const words = [word('Name:', 70, 191, 40), word('Phone:', 70, 217, 40), word('City:', 70, 243, 40)];
    expect(run(page(rules), words).filter(f => f.kind === 'text')).toHaveLength(3);
  });

  it('an empty frame is one field; a frame divided by lines is still one', () => {
    const a = frame(50, 100, 500, 90);
    const b = frame(50, 300, 500, 100);
    const rows = [h(333, 50, 550), h(366, 50, 550)];
    const vec = page([...a.rules, ...b.rules, ...rows], [a.rect, b.rect]);
    const f = run(vec, [word('Comments', 50, 85, 60)]);
    expect(f).toHaveLength(2);
    expect(f.map(x => Math.round(x.box.h)).sort()).toEqual([88, 98]);
  });

  it('a rule with a signature caption gets a signature-sized box; a footer rule gets none', () => {
    const rules = [h(600, 50, 300), h(760, 50, 562)];
    const words = [word('Applicant', 50, 603, 40, 7), word('signature', 94, 603, 40, 7), word('Rev.', 50, 764, 20, 7), word('Page', 520, 764, 20, 7)];
    const f = run(page(rules), words);
    expect(f).toHaveLength(1);
    expect(f[0].box.h).toBeGreaterThan(28);
  });

  it('three boxes divided by slashes are one date field', () => {
    const boxes = [frame(100, 100, 22, 14), frame(136, 100, 22, 14), frame(172, 100, 40, 14)];
    const vec = page(boxes.flatMap(b => b.rules), boxes.map(b => b.rect));
    const words = [word('Date:', 60, 102, 30), word('/', 126, 102, 4), word('/', 162, 102, 4)];
    const f = run(vec, words);
    expect(f).toHaveLength(1);
    expect(f[0].box.w).toBeGreaterThan(100);
  });

  it('plainForms off keeps the old behaviour (no stacks)', () => {
    const vec = page([h(310, 70, 293), h(330, 70, 293)]);
    const words = ['Please', 'share', 'any', 'additional', 'information'].map((t, i) => word(t, 70 + i * 40, 281, 36));
    expect(run(vec, words, { plainForms: false }).some(f => f.multiline && f.box.h > 30)).toBe(false);
  });

  it('separateBoxes trims overlapping neighbours', () => {
    const mk = (y: number) => ({ kind: 'text', page: 1, box: { x: 50, y, w: 300, h: 20 }, name: '', label: '', source: 'cell', confidence: 1 } as never);
    const a = mk(100), b = mk(112);
    separateBoxes([a, b]);
    expect((a as { box: { y: number; h: number } }).box.y + (a as { box: { h: number } }).box.h).toBeLessThanOrEqual((b as { box: { y: number } }).box.y);
  });
});

/** A synthetic scan: white page, grey bed optional, ruled lines and a ring, tilted by `deg`. */
function scanImage(deg: number, bed: boolean) {
  const W = 600, H = 800;
  const data = new Uint8Array(W * H).fill(bed ? 140 : 255);
  const paper = { x0: 20, y0: 20, x1: W - 20, y1: H - 20 };
  const a = (deg * Math.PI) / 180, s = Math.sin(a), c = Math.cos(a);
  const put = (x: number, y: number, v: number) => {
    // rotate about the centre
    const dx = x - W / 2, dy = y - H / 2;
    const X = Math.round(c * dx - s * dy + W / 2), Y = Math.round(s * dx + c * dy + H / 2);
    if (X >= 0 && Y >= 0 && X < W && Y < H) data[Y * W + X] = v;
  };
  for (let y = paper.y0; y < paper.y1; y++) for (let x = paper.x0; x < paper.x1; x++) put(x, y, 245);
  const line = (x0: number, x1: number, y: number) => { for (let x = x0; x <= x1; x++) for (let t = 0; t < 2; t++) put(x, y + t, 30); };
  line(80, 520, 200); line(80, 520, 260); line(80, 520, 320);
  // a ring 26 px across
  for (let k = 0; k < 720; k++) { const th = (k * Math.PI) / 360; for (const r of [12, 13]) put(Math.round(150 + r * Math.cos(th)), Math.round(500 + r * Math.sin(th)), 30); }
  return { W, H, data };
}

describe('scan structure', () => {
  it('finds the tilt of a scan on a grey bed and levels the lines', () => {
    const img = scanImage(1.4, true);
    const r = analyseScan({ width: img.W, height: img.H, data: img.data }, 150 / 72);
    expect(r.structure.tiltDeg).toBeGreaterThan(1.2);
    expect(r.structure.tiltDeg).toBeLessThan(1.6);
    const hs = r.structure.rules.filter(x => x.dir === 'h' && x.to - x.from > 150);
    expect(hs.length).toBeGreaterThanOrEqual(3);
    // The three lines come out level: nothing remains of the bed edge as a line.
    expect(hs.every(x => x.from > 20 && x.to < 280)).toBe(true);
  });

  it('leaves a level page alone and finds the ring', () => {
    const img = scanImage(0, false);
    const r = analyseScan({ width: img.W, height: img.H, data: img.data }, 150 / 72);
    expect(r.structure.tiltDeg).toBe(0);
    expect(r.structure.rings.length).toBe(1);
  });

  it('maps a levelled point back to where the scan stored it', () => {
    const f = makeFrame(0.02, 600, 800, 150 / 72);
    const [x, y] = f.toPage(100, 100);
    const [bx, by] = f.toLevel(x, y);
    expect(Math.abs(bx - 100)).toBeLessThan(1e-6);
    expect(Math.abs(by - 100)).toBeLessThan(1e-6);
  });

  it('joins a line broken into pieces a few points apart, but not separate lines', () => {
    const joined = joinBrokenRules([h(100, 50, 100), h(100.3, 102, 150), h(100, 170, 220)]);
    expect(joined).toHaveLength(2);
  });

  it('estimateTilt and levelGray agree on a synthetic page', () => {
    const img = scanImage(-0.9, false);
    const dark = new Uint8Array(img.W * img.H);
    for (let i = 0; i < dark.length; i++) dark[i] = img.data[i] < 100 ? 1 : 0;
    const t = (estimateTilt(dark, img.W, img.H) * 180) / Math.PI;
    expect(t).toBeLessThan(-0.7);
    expect(t).toBeGreaterThan(-1.1);
    expect(levelGray(rgbaToGray(new Uint8Array(img.W * img.H * 4), img.W, img.H), 0).width).toBe(img.W);
    expect(findMarks(dark, img.W, img.H, 150 / 72).slashes).toEqual([]);
  });
});
