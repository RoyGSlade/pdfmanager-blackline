import { describe, expect, it } from 'vitest';
import {
  boxContains, fromPixelBox, groupWordsIntoLines, intersectionArea, iou, meanConfidence,
  toPixelBox, unionBox, wordPixelBox, wordsToText, type Word,
} from '../model';

const word = (text: string, x: number, y: number, w = 20, h = 10, baseline = y + h): Word =>
  ({ text, box: { x, y, w, h }, confidence: 90, baseline, source: 'ocr' });

describe('document model geometry (points, origin top-left, y down)', () => {
  it('converts point boxes to pixels at a dpi and back', () => {
    const box = { x: 72, y: 36, w: 144, h: 18 };
    expect(toPixelBox(box, 300)).toEqual({ x: 300, y: 150, w: 600, h: 75 });
    expect(fromPixelBox({ x: 300, y: 150, w: 600, h: 75 }, 300)).toEqual(box);
    expect(toPixelBox(box, 72)).toEqual(box);
  });

  it('rounds pixel boxes outward so they still cover the point box', () => {
    const px = toPixelBox({ x: 10.2, y: 10.2, w: 10.2, h: 10.2 }, 100);
    const back = fromPixelBox(px, 100);
    expect(back.x).toBeLessThanOrEqual(10.2);
    expect(back.x + back.w).toBeGreaterThanOrEqual(20.4);
  });

  it('gives a word pixel box', () => {
    expect(wordPixelBox(word('a', 72, 72, 72, 36), 144)).toEqual({ x: 144, y: 144, w: 144, h: 72 });
  });

  it('computes union, intersection, IoU and containment', () => {
    const a = { x: 0, y: 0, w: 10, h: 10 };
    const b = { x: 5, y: 5, w: 10, h: 10 };
    expect(unionBox([a, b])).toEqual({ x: 0, y: 0, w: 15, h: 15 });
    expect(unionBox([])).toEqual({ x: 0, y: 0, w: 0, h: 0 });
    expect(intersectionArea(a, b)).toBe(25);
    expect(intersectionArea(a, { x: 20, y: 20, w: 1, h: 1 })).toBe(0);
    expect(iou(a, a)).toBe(1);
    expect(iou(a, b)).toBeCloseTo(25 / 175);
    expect(boxContains(a, 10, 10)).toBe(true);
    expect(boxContains(a, 11, 5)).toBe(false);
  });

  it('groups words into lines top to bottom, left to right', () => {
    const words = [word('world', 40, 12), word('Hello', 10, 10), word('Second', 10, 50), word('line', 40, 51)];
    const lines = groupWordsIntoLines(words);
    expect(lines.map(l => l.text)).toEqual(['Hello world', 'Second line']);
    expect(lines[0].box).toEqual({ x: 10, y: 10, w: 50, h: 12 });
    expect(wordsToText(words)).toBe('Hello world\nSecond line');
  });

  it('computes mean confidence', () => {
    expect(meanConfidence([])).toBe(0);
    expect(meanConfidence([word('a', 0, 0), { ...word('b', 0, 0), confidence: 70 }])).toBe(80);
  });
});
