import { describe, expect, it } from 'vitest';
import { assessExistingText, hasUsableText, keepReport, MIN_USABLE_WORDS } from '../keepText';

const words = (...t: string[]) => t.map(text => ({ text }));
const sentence = 'the quick brown fox jumps over the lazy dog while archive readers wait'.split(' ');

describe('usable existing text (one general rule)', () => {
  it('accepts a page of ordinary words', () => {
    const v = assessExistingText(words(...sentence));
    expect(v.usable).toBe(true);
    expect(v.words).toBe(sentence.length);
  });
  it('rejects a page with no text and one with too few words', () => {
    expect(hasUsableText([])).toBe(false);
    expect(hasUsableText(words(...sentence.slice(0, MIN_USABLE_WORDS - 1)))).toBe(false);
    expect(hasUsableText(words(...sentence.slice(0, MIN_USABLE_WORDS)))).toBe(true);
  });
  it('rejects a layer of single characters', () => {
    expect(assessExistingText(words(...'t h e q u i c k b r o w n f o x'.split(' '))).reason).toMatch(/single/);
  });
  it('keeps a noisy layer with many fragments but real words, and rejects a layer of symbols', () => {
    const noisy = [...sentence, ...'H A W A I I A N G A Z E T T E'.split(' ')];
    expect(hasUsableText(words(...noisy))).toBe(true);
    expect(assessExistingText(words(...Array.from({ length: 20 }, () => 'ab-*~~~~~'))).reason).toMatch(/symbols/);
  });
  it('rejects a layer that is mostly unreadable characters', () => {
    const junk = Array.from({ length: 20 }, () => 'abcdef\uFFFD');
    const v = assessExistingText(words(...junk));
    expect(v.usable).toBe(false);
    expect(v.reason).toMatch(/unreadable/);
  });
  it('counts non-Latin letters and digits as text', () => {
    expect(hasUsableText(words(...Array.from({ length: 12 }, (_, i) => `слово${i}`)))).toBe(true);
    expect(hasUsableText(words(...Array.from({ length: 12 }, (_, i) => `${1900 + i}`)))).toBe(true);
  });
});

describe('what a run says about text layers', () => {
  it('lists kept pages, re-read pages and replaced layers', () => {
    const r = keepReport([
      { pageNumber: 1, source: 'textLayer', kept: true, hadLayer: true },
      { pageNumber: 2, source: 'textLayer', kept: true, hadLayer: true },
      { pageNumber: 3, source: 'ocr', hadLayer: false },
      { pageNumber: 4, source: 'ocr', hadLayer: true },
    ], true);
    expect(r.kept).toEqual([1, 2]);
    expect(r.reread).toEqual([3, 4]);
    expect(r.replaced).toEqual([4]);
    expect(r.sentence).toContain('kept the text already in the PDF on 2 page(s) (1-2)');
    expect(r.sentence).toContain('REPLACED the existing text layer on 1 page(s) (4)');
  });
  it('says nothing was replaced when the searchable step is not run', () => {
    const r = keepReport([{ pageNumber: 1, source: 'ocr', hadLayer: true }], false);
    expect(r.replaced).toEqual([]);
    expect(r.sentence).not.toContain('REPLACED');
  });
});
