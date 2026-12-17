// @vitest-environment node
import { createCanvas } from '@napi-rs/canvas';
import { afterAll, describe, expect, it } from 'vitest';
import type { Word } from '../../doc/model';
import { canvasToGray, createGray, type GrayImage } from '../../imaging/gray';
import type { OcrBlock } from '../../imaging/ocr';
import { nodePlatform } from '../../platform/node';
import { findDisplayLines, mergeDisplayBlocks, readDisplayBlocks, readingScore, type DisplayBlock } from '../display';
import { buildVocabulary, correctWithVocabulary, correctWordText } from '../lexicon';
import { ocrGrayFull } from '../pipeline';
import { createOcrService, type OcrService } from '../service';
import { sparseSweep } from '../sweep';

const service = createOcrService(nodePlatform, { maxWorkers: 2 });
afterAll(() => service.close());

function word(text: string, x: number, y: number, w = 30, h = 10, confidence = 90): Word {
  return { text, box: { x, y, w, h }, confidence, baseline: y + h * 0.8, source: 'ocr' };
}
const block = (words: Word[], box = { x: 0, y: 0, w: 200, h: 200 }): OcrBlock => ({ box, words, text: words.map(w => w.text).join(' '), psm: 4, scale: 1 });

/** Page with rows of small "body" boxes and one line of tall boxes (a headline). Ink 0, paper 255. */
function syntheticPage(): GrayImage {
  const g = createGray(1200, 800, 200);
  const rect = (x: number, y: number, w: number, h: number) => { for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) g.data[yy * g.width + xx] = 0; };
  for (let row = 0; row < 14; row++) for (let i = 0; i < 40; i++) rect(40 + i * 26, 400 + row * 24, 14, 10);
  for (let i = 0; i < 8; i++) rect(100 + i * 70, 100, 50, 90);
  return g;
}

describe('findDisplayLines', () => {
  it('finds a line of glyphs much taller than the body and ignores the body rows', () => {
    const lines = findDisplayLines(syntheticPage());
    expect(lines).toHaveLength(1);
    expect(lines[0].rect.y).toBe(100);
    expect(lines[0].rect.h).toBe(90);
    expect(lines[0].rect.w).toBeGreaterThan(500);
  });

  it('returns nothing on a page of uniform type', () => {
    const g = createGray(1200, 400, 200);
    for (let row = 0; row < 10; row++) for (let i = 0; i < 40; i++) for (let y = 0; y < 10; y++) for (let x = 0; x < 14; x++) g.data[(30 + row * 24 + y) * g.width + 40 + i * 26 + x] = 0;
    expect(findDisplayLines(g)).toEqual([]);
  });
});

describe('mergeDisplayBlocks', () => {
  it('replaces column words inside the headline line and keeps the rest, in one block', () => {
    const host = block([word('junk', 10, 40), word('x', 50, 42), word('body', 10, 100), word('text', 50, 100)]);
    const d: DisplayBlock = {
      ...block([word('HEADLINE', 5, 38, 80, 16)], { x: 0, y: 30, w: 120, h: 30 }),
      region: { x: 0, y: 30, w: 120, h: 30 },
      lineRegions: [{ x: 0, y: 30, w: 120, h: 30 }],
    };
    const out = mergeDisplayBlocks([host], [d]);
    expect(out).toHaveLength(1);
    expect(out[0].words.map(w => w.text).sort()).toEqual(['HEADLINE', 'body', 'text']);
    expect(out[0].text.split('\n')[0]).toBe('HEADLINE');
  });

  it('does not touch column words that lie beside, not inside, the headline line', () => {
    const host = block([word('keep', 150, 40), word('body', 10, 100)]);
    const d: DisplayBlock = { ...block([word('TITLE', 5, 38, 80, 16)], { x: 0, y: 30, w: 120, h: 30 }), region: { x: 0, y: 30, w: 120, h: 30 }, lineRegions: [{ x: 0, y: 30, w: 120, h: 30 }] };
    const out = mergeDisplayBlocks([host], [d]);
    expect(out[0].words.map(w => w.text)).toContain('keep');
  });
});

describe('document vocabulary', () => {
  const text = 'thanksgiving thanksgiving thanksgiving the the the the football football football football game game'.split(' ');
  const words = text.map((t, i) => word(t, i * 40, 10, 38, 10, 92));
  const vocab = buildVocabulary(words);

  it('fixes a one-letter misread of a frequent word of the same document and keeps case', () => {
    expect(correctWordText('thankseiving', 60, vocab)).toBe('thanksgiving');
    expect(correctWordText('Footbali', 60, vocab)).toBe('Football');
    expect(correctWordText('FOOTBALI,', 60, vocab)).toBe('FOOTBALL,');
  });

  it('leaves trusted words, short words, codes and unrelated words alone', () => {
    expect(correctWordText('football', 40, vocab)).toBe('football');
    expect(correctWordText('gam', 40, vocab)).toBe('gam');
    expect(correctWordText('N74-31702', 40, vocab)).toBe('N74-31702');
    expect(correctWordText('zebra', 40, vocab)).toBe('zebra');
  });

  it('does not rewrite a rare word toward a word seen fewer than three times', () => {
    expect(correctWordText('gamy', 60, vocab)).toBe('gamy');
  });

  it('keeps boxes and confidences', () => {
    const out = correctWithVocabulary([word('thankseiving', 5, 5, 99, 11, 55)], vocab);
    expect(out[0].box).toEqual({ x: 5, y: 5, w: 99, h: 11 });
    expect(out[0].confidence).toBe(55);
  });
});

describe('readingScore', () => {
  it('prefers words the document uses over unknown ones of equal confidence', () => {
    const vocab = buildVocabulary(['money', 'money', 'asked', 'asked'].map((t, i) => word(t, i * 40, 0)));
    expect(readingScore([word('MONEY', 0, 0), word('ASKED', 40, 0)], vocab)).toBeGreaterThan(readingScore([word('HONEY', 0, 0), word('ASKEO', 40, 0)], vocab));
  });
});

describe('sparseSweep', () => {
  it('does nothing on a blank page or when the column pass already found text', async () => {
    const blank = createGray(300, 300, 200);
    expect(await sparseSweep(service, nodePlatform, blank, [])).toBeUndefined();
    const busy = Array.from({ length: 50 }, (_, i) => word('w' + i, i, 0));
    const ink = createGray(300, 300, 200, 0);
    expect(await sparseSweep(service, nodePlatform, ink, busy)).toBeUndefined();
  });

  it('reads a small label the column pass missed', async () => {
    const canvas = createCanvas(900, 700);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, 900, 700);
    ctx.fillStyle = '#000';
    ctx.font = 'bold 22px sans-serif';
    ctx.fillText('RESEARCH LIBRARIES', 55, 80);
    const gray = canvasToGray(nodePlatform, canvas as never, 300);
    const block = await sparseSweep(service, nodePlatform, gray, [], { minConfidence: 60 });
    const text = (block?.text ?? '').toLowerCase();
    expect(text).toContain('research');
  }, 60_000);
});

describe('ocrGrayFull', () => {
  it('reads a large headline above small body text', async () => {
    const canvas = createCanvas(1500, 900);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, 1500, 900);
    ctx.fillStyle = '#000';
    ctx.font = 'bold 150px sans-serif';
    ctx.fillText('BIG NEWS TODAY', 40, 190);
    ctx.font = '26px serif';
    const body = 'the quick brown fox jumps over the lazy dog while the town council meets again';
    for (let i = 0; i < 12; i++) ctx.fillText(body, 40, 300 + i * 40);
    const gray = canvasToGray(nodePlatform, canvas as never, 300);
    const res = await ocrGrayFull(service, nodePlatform, gray, {});
    const text = res.text.toLowerCase();
    expect(text).toContain('big news today');
    expect(text).toContain('lazy dog');
  }, 120_000);
});

describe('readDisplayBlocks staged reads', () => {
  const identity = (x: number, y: number): [number, number] => [x, y];
  const stub = (texts: string[]) => {
    let n = 0;
    const svc = { maxWorkers: 1, recognizeCanvas: async () => [word(texts[n++ % texts.length], 10, 10, 200, 30, 80)], ocrPage: async () => { throw new Error('unused'); }, close: async () => {} } as unknown as OcrService;
    return { svc, calls: () => n };
  };
  // the column pass read this line well (confidence 95): its reading carries 3.5 votes
  const body = [word('HEADLINE', 40, 38, 190, 28, 95)]; // inside the headline line (points)

  it('stops reading sizes once disagreeing reads cannot out-vote the trusted column reading, and reads every size when asked', async () => {
    const a = stub(['ONE', 'TWO', 'THREE', 'FOUR']);
    const staged = await readDisplayBlocks(a.svc, nodePlatform, syntheticPage(), identity, {}, body);
    expect(a.calls()).toBeLessThan(4);
    expect(staged).toEqual([]); // the column reading wins: nothing to replace
    const b = stub(['ONE', 'TWO', 'THREE', 'FOUR']);
    const full = await readDisplayBlocks(b.svc, nodePlatform, syntheticPage(), identity, { staged: false }, body);
    expect(b.calls()).toBe(4);
    expect(full).toEqual(staged);
  });

  it('keeps a reading the sizes agree on, with no more reads than it takes to settle the vote', async () => {
    const c = stub(['NEW TEXT']);
    const out = await readDisplayBlocks(c.svc, nodePlatform, syntheticPage(), identity, {}, body);
    expect(c.calls()).toBeGreaterThanOrEqual(3); // 4 agreeing reads are needed to beat a trusted column reading's 3.5 votes
    expect(c.calls()).toBeLessThanOrEqual(4);
    expect(out[0].text).toBe('NEW TEXT');
  });
});
