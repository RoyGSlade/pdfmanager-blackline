// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { Block, Line, Word } from '../../doc/model';
import { groupWordsIntoLines } from '../../doc/model';
import { buildReflow, continuesParagraph, dropMarkAfterHyphen, mergeParagraphText, parseMarker, splitParagraphs } from '../build';
import { renderHtml, renderMarkdown, renderText, buildManifest } from '../render';
import { detectRunningParts, headKey, isPageNumberText, type ReflowPage } from '../running';

/** A line of text at a position, as a Line. */
function line(text: string, x: number, y: number, h = 8, width?: number): Line {
  const toks = text.split(' ');
  const w = width ?? text.length * h * 0.5;
  const each = w / toks.length;
  const words: Word[] = toks.map((t, i) => ({ text: t, box: { x: x + i * each, y, w: each - 1, h }, confidence: 100, baseline: y + h * 0.8, source: 'textLayer' }));
  return groupWordsIntoLines(words)[0];
}

function block(type: Block['type'], lines: Line[], index: number): Block {
  const x0 = Math.min(...lines.map(l => l.box.x));
  const y0 = Math.min(...lines.map(l => l.box.y));
  const x1 = Math.max(...lines.map(l => l.box.x + l.box.w));
  const y1 = Math.max(...lines.map(l => l.box.y + l.box.h));
  return { type, box: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, lines, readingIndex: index };
}

function bookPage(n: number, bodyLines: string[], head = 'THE FRENCH REVOLUTION'): ReflowPage {
  const blocks: Block[] = [];
  blocks.push(block('header', [line(n % 2 ? `${head} ${n}` : `${n} CHAPTER SUMMARY`, 200, 20)], 0));
  const lines = bodyLines.map((t, i) => line(t, 60, 100 + i * 11, 8, 480));
  blocks.push(block('body', lines, 1));
  blocks.push(block('pageNumber', [line(String(n), 290, 770)], 2));
  return { pageNumber: n, width: 600, height: 800, blocks };
}

describe('running heads and page numbers', () => {
  const pages = [1, 2, 3, 4, 5, 6].map(n => bookPage(n, [`Text of page ${n} goes on and on across the`, 'line and then stops here.']));
  it('finds repeated heads by fuzzy text and drops bare numbers', () => {
    const r = detectRunningParts(pages);
    // every page loses its head and its number
    for (const d of r.drop) expect(d.size).toBeGreaterThanOrEqual(2);
    expect(r.clusters.length).toBeGreaterThanOrEqual(1);
  });
  it('recognises page numbers', () => {
    for (const t of ['12', '- 12 -', 'xiv', 'Page 4']) expect(isPageNumberText(t), t).toBe(true);
    for (const t of ['Chapter 12', 'the end', '1943 saw']) expect(isPageNumberText(t), t).toBe(false);
    expect(headKey('THE HISTORY 47')).toBe(headKey('THE HISTORY 48'));
  });
});

describe('paragraphs', () => {
  it('splits on indent and on a short line that ends a sentence', () => {
    const lines = [line('It was a long time ago when', 60, 100, 8, 480), line('the town was built on the hill.', 60, 111, 8, 200), line('Second paragraph starts here and', 75, 122, 8, 465), line('keeps going until the end.', 60, 133, 8, 480)];
    expect(splitParagraphs(lines, false)).toHaveLength(2);
  });

  it('still starts a paragraph on an indent after a short line that ends a sentence', () => {
    const lines = [
      line('The first paragraph runs across the full measure of the', 60, 100, 8, 400),
      line('column and ends here.', 60, 111, 8, 150),
      line('The second one opens with an indent and goes on across', 80, 122, 8, 380),
    ];
    expect(splitParagraphs(lines, false)).toHaveLength(2);
  });
  it('decides whether a column or page break splits a sentence', () => {
    expect(continuesParagraph('and they walked on, but', 'the rain began', false)).toBe(true);
    expect(continuesParagraph('and that was the end.', 'The next day', true)).toBe(false);
    expect(continuesParagraph('they con-', 'tinued', false)).toBe(true);
  });
});

describe('book reflow', () => {
  const pages = [1, 2, 3, 4, 5].map(n => bookPage(n, n === 1 ? ['The army marched out at dawn and by noon had', 'crossed the river near the old mill.'] : n === 2 ? ['The army marched out at dawn and by noon had', 'crossed the river near the old mill and the town beyond it was in sight of the first company which had be-'] : [`Page ${n} paragraph text goes on here.`, 'And ends there.']));
  it('removes heads and numbers and joins a paragraph across a page break', () => {
    const doc = buildReflow(pages, { kind: 'book' });
    const text = renderText(doc);
    expect(text).not.toMatch(/FRENCH REVOLUTION/);
    expect(text).not.toMatch(/^\s*\d+\s*$/m);
    expect(doc.stats.runningLinesDropped).toBeGreaterThanOrEqual(5);
  });
  it('joins hyphen-split words between pages with the dictionary', () => {
    const p1 = bookPage(1, ['They went on and on until the sun was set and the com-']);
    const p2 = bookPage(2, ['pany had halted for the night.']);
    const doc = buildReflow([p1, p2, bookPage(3, ['x y z.']), bookPage(4, ['x y z.'])], { kind: 'book' });
    expect(renderText(doc)).toContain('the company had halted');
  });
});

describe('manual steps and call-outs', () => {
  const steps = ['1. Remove the cover.', 'a. Loosen the four screws.', 'b. Lift the cover straight up.', '(1) Hold it level.', '2. Disconnect the lead.', 'WARNING: Power must be off before this step.', '3. Remove the plug.'];
  const lines = steps.map((t, i) => line(t, 60, 100 + i * 14, 8, 300));
  const page: ReflowPage = { pageNumber: 4, width: 600, height: 800, blocks: [block('body', lines, 0)] };
  const doc = buildReflow([page], { kind: 'manual' });
  it('keeps the order and nests the sub-steps', () => {
    const items = doc.elements.filter(e => e.kind === 'step').map(e => (e.kind === 'step' ? `${e.item.depth}:${e.item.marker}` : ''));
    expect(items).toEqual(['0:1.', '1:a.', '1:b.', '2:(1)', '0:2.', '0:3.']);
    expect(doc.stats.stepSequenceIssues).toEqual([]);
  });
  it('keeps the warning as a call-out', () => {
    expect(doc.elements.some(e => e.kind === 'callout' && e.label === 'WARNING')).toBe(true);
    const md = renderMarkdown(doc);
    expect(md).toContain('> **WARNING:** Power must be off');
    expect(md).toMatch(/^1\. Remove the cover\./m);
    expect(md).toMatch(/^ {3}- a\. Loosen/m);
  });
  it('reports a jump in numbering', () => {
    const l2 = ['1. First.', '2. Second.', '4. Fourth.'].map((t, i) => line(t, 60, 100 + i * 14, 8, 300));
    const d = buildReflow([{ pageNumber: 1, width: 600, height: 800, blocks: [block('body', l2, 0)] }], { kind: 'manual' });
    expect(d.stats.stepSequenceIssues[0]).toContain('4.');
  });
  it('reads OCR slips in step numbers when the sequence fits', () => {
    expect(parseMarker('l0. Turn the valve.', 10)?.marker).toBe('10.');
    expect(parseMarker('Turn the valve.', 3)).toBeNull();
  });
});

describe('outputs', () => {
  const page: ReflowPage = {
    pageNumber: 1, width: 600, height: 800,
    blocks: [
      block('headline', [line('A HEADLINE HERE', 60, 60, 20, 300)], 0),
      block('body', [line('Body text goes here and goes on.', 60, 100, 8, 480)], 1),
      block('ad', [line('BUY SOAP TODAY', 60, 300, 8, 100)], 2),
    ],
  };
  const doc = buildReflow([page], { kind: 'newspaper' });
  it('renders Markdown, HTML and text', () => {
    expect(renderMarkdown(doc)).toMatch(/^## A HEADLINE HERE\n\nBody text goes here and goes on\.\n\n#### Advertisements/);
    expect(renderHtml(doc)).toContain('<h2>A HEADLINE HERE</h2>');
    expect(renderText(doc)).toContain('A HEADLINE HERE\n\nBody text');
  });
  it('writes the block manifest with box, type and order', () => {
    const m = buildManifest('x.pdf', 1, [{ pageNumber: 1, width: 600, height: 800, bodyHeight: 8, blocks: page.blocks }]);
    expect(m.schema).toBe('pdfmanager.blocks/1');
    expect(m.pages[0].blocks.map(b => b.type)).toEqual(['headline', 'body', 'ad']);
    expect(m.pages[0].blocks[1].bbox.slice(0, 2)).toEqual([60, 100]);
    expect(m.pages[0].blocks[1].bbox[2]).toBeGreaterThan(500);
    expect(JSON.parse(JSON.stringify(m))).toEqual(m);
  });
});

describe('step letters misread by OCR', () => {
  it('reads "e." as c when the sequence is a, b, then c', () => {
    const lines = ['a. First part of the drill.', 'b. Second part of the drill.', 'e. Third part of the drill.', 'd. Fourth part of the drill.'].map((t, i) => line(t, 60, 100 + i * 14, 8, 300));
    const doc = buildReflow([{ pageNumber: 1, width: 600, height: 800, blocks: [block('body', lines, 0)] }], { kind: 'manual' });
    expect(doc.elements.filter(e => e.kind === 'step').map(e => (e.kind === 'step' ? e.item.marker : ''))).toEqual(['a.', 'b.', 'c.', 'd.']);
    expect(doc.stats.stepSequenceIssues).toEqual([]);
  });
});

describe('fix round: reflow and speech', () => {
  it('joins a word whose line-end hyphen OCR read as a full stop', () => {
    expect(continuesParagraph('She had but meagre schooling: the worst orthog.', 'raphy. Her dear she spelled', true)).toBe(true);
  });

  it('does not split verse when an indented line follows a line that stops mid-sentence', () => {
    const lines = [
      line('Her fingers then were taper, and her skin was white as', 60, 100, 8, 400),
      line('milk,', 100, 111, 8, 30),
      line('Her brown hair, what a mass it was! and soft and fine', 60, 122, 8, 400),
      line('as silk;', 100, 133, 8, 40),
    ];
    expect(splitParagraphs(lines, false)).toHaveLength(1);
  });

  it('still starts a paragraph on an indent after a short line that ends a sentence', () => {
    const lines = [
      line('The first paragraph runs across the full measure of the', 60, 100, 8, 400),
      line('column and ends here.', 60, 111, 8, 150),
      line('The second one opens with an indent and goes on across', 80, 122, 8, 380),
    ];
    expect(splitParagraphs(lines, false)).toHaveLength(2);
  });

  it('closes a one-sided dash space and keeps a spaced dash', async () => {
    const { tidySpacing } = await import('../build');
    expect(tidySpacing('hair\u2014 what a mass')).toBe('hair\u2014what a mass');
    expect(tidySpacing('simulated \u2014 Residual gas')).toBe('simulated \u2014 Residual gas');
  });
});

describe('stray mark after a line-end hyphen', () => {
  it('drops the mark so the word can be joined', () => {
    expect(dropMarkAfterHyphen('purpose of con-~')).toBe('purpose of con-');
    expect(dropMarkAfterHyphen('a well-known thing')).toBe('a well-known thing');
    const stats = { joined: 0, kept: 0 };
    expect(mergeParagraphText('for the purpose of con-~', 'fusion. By aid', stats)).toBe('for the purpose of confusion. By aid');
    expect(stats.joined).toBe(1);
  });
});
