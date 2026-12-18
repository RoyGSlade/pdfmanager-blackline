import { describe, expect, it } from 'vitest';
import type { TocEntry } from '../../outline/types';
import { checkCoverage, planSections, slugify } from '../sections';

const e = (title: string, page: number, level = 1, y = 100, children: TocEntry[] = []): TocEntry => ({ title, level, page, y, children });

describe('section planning', () => {
  it('covers every page once: front matter, chapters, last chapter to the end', () => {
    const toc = [e('Chapter I', 5, 1, 100, [e('Sec', 7, 2)]), e('Chapter II', 12), e('Chapter III', 20)];
    const s = planSections(toc, 30);
    expect(s.map(x => [x.title, x.startPage, x.endPage])).toEqual([
      ['Front matter', 1, 4], ['Chapter I', 5, 11], ['Chapter II', 12, 19], ['Chapter III', 20, 30],
    ]);
    expect(s[1].contains).toEqual(['Sec']);
    const c = checkCoverage(s, 30);
    expect(c).toMatchObject({ ok: true, orphanPages: [], overlappingPages: [], sumOfSectionPages: 30 });
  });

  it('never leaves a page out and never overlaps, even with two headings on one page', () => {
    const s = planSections([e('A', 1), e('B', 1, 1, 400), e('C', 3)], 5);
    expect(s.map(x => [x.startPage, x.endPage])).toEqual([[1, 2], [3, 5]]);
    expect(checkCoverage(s, 5).ok).toBe(true);
  });

  it('is one whole-document section when there are no headings', () => {
    const s = planSections([], 9);
    expect(s).toHaveLength(1);
    expect([s[0].startPage, s[0].endPage]).toEqual([1, 9]);
  });

  it('uses level 2 when level 1 gives fewer than three sections', () => {
    const toc = [e('Only', 1, 1, 100, [e('a', 1, 2), e('b', 4, 2), e('c', 8, 2)])];
    const s = planSections(toc, 10);
    expect(s.length).toBeGreaterThanOrEqual(3);
    expect(checkCoverage(s, 10).ok).toBe(true);
  });

  it('goes a level deeper when one section would hold over half the pages', () => {
    const toc = [e('Part I', 3, 1, 100, [e('Ch 1', 5, 2), e('Ch 2', 30, 2), e('Ch 3', 60, 2)]), e('Part II', 90), e('Part III', 95)];
    const s = planSections(toc, 100);
    expect(s.map(x => x.title)).toEqual(['Front matter', 'Part I', 'Ch 1', 'Ch 2', 'Ch 3', 'Part II', 'Part III']);
    expect(checkCoverage(s, 100).ok).toBe(true);
  });

  it('flags a bad plan', () => {
    const bad = checkCoverage([{ index: 1, title: 'x', level: 1, startPage: 1, endPage: 3, pageCount: 3, contains: [] }], 5);
    expect(bad.ok).toBe(false);
    expect(bad.orphanPages).toEqual([4, 5]);
  });

  it('makes safe stable file names', () => {
    expect(slugify('CHAPTER I. The "Beginning"!')).toBe('chapter-i-the-beginning');
    expect(slugify('???')).toBe('section');
  });
});
