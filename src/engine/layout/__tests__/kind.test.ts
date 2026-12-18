import { describe, expect, it } from 'vitest';
import { guessKind, guessKindDetailed, type LaidOutPage } from '../document';
import type { Block, Box, Line, RegionType, Word } from '../../doc/model';

// Generated pages only: a page is a list of blocks, a block is a column of text lines.
function line(text: string, x: number, y: number, h = 10): Line {
  const w = Math.max(10, text.length * h * 0.5);
  const box: Box = { x, y, w, h };
  const words: Word[] = text.split(' ').map((t, i) => ({ text: t, box: { x: x + i * 20, y, w: 18, h }, confidence: 95, baseline: y + h, source: 'textLayer' }));
  return { words, box, text, baseline: y + h };
}
function column(texts: string[], x: number, y: number, w: number, h = 10, type: RegionType = 'body'): Block {
  const lines = texts.map((t, i) => ({ ...line(t, x, y + i * (h + 3), h), box: { x, y: y + i * (h + 3), w, h } }));
  return { type, box: { x, y, w, h: texts.length * (h + 3) }, lines, readingIndex: 0 };
}
function page(blocks: Block[], width = 612, height = 792, extra: { rules?: number; frames?: number } = {}): LaidOutPage {
  const words = blocks.flatMap(b => b.lines.flatMap(l => l.words));
  return {
    analysis: { pageNumber: 1, width, height, rotation: 0, hasTextLayer: true, words, blocks },
    layout: { blocks, bodyHeight: 10, droppedWords: 0 },
    fromOcr: false,
    hiddenTextIgnored: false,
    evidence: { rules: new Array(extra.rules ?? 0).fill({}), frames: new Array(extra.frames ?? 0).fill({}) },
  } as unknown as LaidOutPage;
}
const prose = (n: number, seed = 0) => Array.from({ length: n }, (_, i) => `the quick brown fox number ${i + seed} jumps over the lazy dog again and again today`);
const times = <T>(n: number, f: (i: number) => T) => Array.from({ length: n }, (_, i) => f(i));

describe('guessKind', () => {
  it('reads plain prose in one column as a book', () => {
    const pages = times(3, () => page([column(prose(40), 72, 72, 468)]));
    const g = guessKindDetailed(pages);
    expect(g.kind).toBe('book');
    expect(g.confidence).toBeGreaterThan(0.5);
    expect(g.reason.length).toBeGreaterThan(10);
  });

  it('reads a portrait two-column page with abstract, section heads and captions as a paper', () => {
    const left = ['Abstract', ...prose(30), 'Figure 2. Pressure on the wing', ...prose(10, 50)];
    const right = ['1. Introduction', ...prose(30, 100), 'Table 1. Test conditions', ...prose(10, 200)];
    const pages = times(3, () => page([column(left, 54, 90, 240), column(right, 318, 90, 240)]));
    const g = guessKindDetailed(pages);
    expect(g.kind).toBe('paper');
    expect(g.label).toBe('paper');
    expect(guessKind(pages)).toBe('paper');
  });

  it('does not call two columns of plain prose a paper without any paper structure', () => {
    const pages = times(3, () => page([column(prose(40), 54, 90, 240), column(prose(40, 100), 318, 90, 240)]));
    expect(guessKind(pages)).toBe('book');
  });

  it('reads landscape pages with large type and few short lines as slides, mapped to paper', () => {
    const slide = () => page([column(['Results overview', 'Drag falls by ten percent', 'Lift holds steady', 'Noise is lower', 'Next steps and plan'], 60, 60, 600, 28)], 960, 540);
    const g = guessKindDetailed(times(4, slide));
    expect(g.label).toBe('slides');
    expect(g.kind).toBe('paper');
  });

  it('reads a numbered-step page with warnings as a manual', () => {
    const steps = [
      'WARNING: disconnect the battery before you start.',
      '1. Remove the four screws that hold the cover plate.',
      '2. Lift the cover plate away from the housing.',
      '3. Disconnect the wiring harness from the sensor.',
      'CAUTION: do not bend the sensor lead.',
      '4. Install the new sensor and tighten the screws.',
      'Remove the old gasket and clean the surface.',
      'Insert the new gasket into the groove.',
      'Part No Qty Description',
      'Check the seal for damage before you close the cover.',
    ];
    const pages = times(3, () => page([column(steps, 72, 72, 468)]));
    const g = guessKindDetailed(pages);
    expect(g.kind).toBe('manual');
    expect(g.reason).toMatch(/step|warning|parts/i);
  });

  it('reads a manual with imperative headings, warnings and a parts table but no step numbers', () => {
    const body = [
      'Remove the cover', 'WARNING: hot surface.', 'Loosen the clamp and pull the hose off the pipe.',
      'Install the filter', 'NOTE: keep the arrow facing the engine.', 'Insert the filter into the housing.',
      'Parts list', 'Part No Qty Item', 'Tighten the nut by hand.', 'Check the level and fill as needed.', 'Clean the housing with a dry cloth.',
    ];
    const pages = times(3, () => page([column(body, 72, 72, 468)]));
    expect(guessKind(pages)).toBe('manual');
  });

  it('reads dense short entries with page-number runs in alphabetical order as an index, mapped to paper', () => {
    const names = ['Abbott, John', 'Adams, Ruth', 'Allen, Peter', 'Baker, Anne', 'Barnes, Carl', 'Bell, Mary', 'Brown, Tom', 'Carter, Ann', 'Clark, Lee', 'Cole, Jane', 'Cook, Ned', 'Davis, Roy', 'Dean, Sue', 'Doyle, Pat', 'Evans, Kim', 'Fox, Jo', 'Gray, Al', 'Hall, Bea', 'Hill, Cy', 'Hunt, Di'];
    const rows = names.map((n, i) => `${n} ${10 + i}, ${40 + i}, ${90 + i}`);
    const pages = times(3, () => page([column(rows, 54, 80, 240), column(rows.map(r => r.replace(/^(.)/, '$1')), 318, 80, 240)]));
    const g = guessKindDetailed(pages);
    expect(g.label).toBe('index');
    expect(g.kind).toBe('paper');
  });

  it('reads label-and-field pages with leaders and ruled boxes as a form, mapped to paper', () => {
    const rows = times(40, i => (i % 3 === 0 ? `${i + 1}a Wages from the employer . . . . . . . . ${i + 1}a` : i % 3 === 1 ? 'Name ________________ Date ________' : 'Check the box if this applies'));
    const pages = times(3, () => page([column(rows, 54, 60, 500), column(rows, 54, 400, 500)], 612, 792, { rules: 50, frames: 20 }));
    const g = guessKindDetailed(pages);
    expect(g.label).toBe('form');
    expect(g.kind).toBe('paper');
  });

  it('keeps newspapers newspapers: very wide pages with narrow columns', () => {
    const colsOf = (n: number) => times(n, i => column(prose(40, i), 20 + i * 150, 100, 130));
    expect(guessKind(times(2, () => page(colsOf(6), 1500, 2200)))).toBe('newspaper');
  });
});
