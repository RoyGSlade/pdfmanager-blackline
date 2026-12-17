// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { Word } from '../../doc/model';
import { layoutPage } from '../page';
import { makeColumn } from './fixtures';

const w = (text: string, x: number, y: number, width: number, h: number): Word => ({ text, box: { x, y, w: width, h }, confidence: 100, baseline: y + h * 0.8, source: 'textLayer' });

/** A bulleted list of 4 items; the first is one short line, the rest wrap wider than it. Bullet marks hang 18 pt left of the text. */
function bulletList(x0: number, y0: number): Word[] {
  const out: Word[] = [];
  const items = [
    ['Short first item.'],
    ['A longer second item that runs a good way across the whole column and keeps going well past the middle of the page until it nearly meets the margin', 'wraps once.'],
    ['A third item that also runs a good way across the whole column and goes on', 'wrapping.'],
  ];
  let y = y0;
  for (const lines of items) {
    lines.forEach((line, i) => {
      if (i === 0) out.push(w('•', x0, y, 6, 12));
      let x = x0 + 24;
      for (const word of line.split(' ')) { const ww = word.length * 6; out.push(w(word, x, y, ww, 12)); x += ww + 4; }
      y += 16;
    });
  }
  return out;
}

describe('bulleted lists on slides', () => {
  it('keeps a bullet mark with its line and a short first item with the items after it', () => {
    const words = bulletList(40, 200);
    const { blocks } = layoutPage({ pageNumber: 1, width: 960, height: 540, words }, { kind: 'auto' });
    const body = blocks.filter(b => b.type === 'body');
    expect(body.length).toBe(1);
    expect(body[0].lines.length).toBe(5);
    expect(body[0].lines[0].words[0].text).toBe('•');
  });

  it('reads a heading set to the right above the first line before that line', () => {
    const words = [...bulletList(40, 200), w('Experiment', 700, 182, 100, 14)];
    const { blocks } = layoutPage({ pageNumber: 1, width: 960, height: 540, words }, { kind: 'auto' });
    const order = blocks.map(b => b.lines.map(l => l.text).join(' '));
    const iHead = order.findIndex(t => t.startsWith('Experiment'));
    const iList = order.findIndex(t => t.includes('Short first item'));
    expect(iHead).toBeGreaterThanOrEqual(0);
    expect(iHead).toBeLessThan(iList);
    expect(order[iHead]).toBe('Experiment');
  });
});

describe('slide titles', () => {
  it('keeps a title set in larger type over a picture banner as text, not a running head', () => {
    const body = makeColumn({ x: 40, y: 150, width: 400, lines: 12, h: 12 });
    const title = [w('Case', 30, 20, 70, 28), w('description', 108, 20, 150, 28)];
    const banner = { x: 0, y: 0, w: 960, h: 70 };
    const { blocks } = layoutPage({ pageNumber: 1, width: 960, height: 540, words: [...title, ...body] }, { inkRegions: [banner] });
    const text = blocks.filter(b => b.type !== 'figure' && b.type !== 'header' && b.type !== 'footer' && b.type !== 'pageNumber').map(b => b.lines.map(l => l.text).join(' ')).join(' ');
    expect(text).toContain('Case description');
    expect(blocks.some(b => b.type === 'header' && b.lines.some(l => l.text.includes('Case')))).toBe(false);
  });

  it('still takes a small running head for a header', () => {
    const body = makeColumn({ x: 40, y: 150, width: 400, lines: 12, h: 12 });
    const head = [w('Journal', 40, 20, 60, 12), w('of', 106, 20, 14, 12), w('Things', 126, 20, 60, 12)];
    const { blocks } = layoutPage({ pageNumber: 2, width: 960, height: 540, words: [...head, ...body] }, { kind: 'auto' });
    expect(blocks.some(b => b.type === 'header')).toBe(true);
  });
});

describe('bullets are structural, not a kind', () => {
  it('does not let a lone bullet mark join across a gutter', () => {
    const left = makeColumn({ x: 40, y: 100, width: 200, lines: 10, h: 10 });
    const right = makeColumn({ x: 330, y: 100, width: 200, lines: 10, h: 10, offset: 5 });
    const stray = w('\u2022', 262, 130, 4, 10);
    const { blocks } = layoutPage({ pageNumber: 1, width: 600, height: 800, words: [...left, ...right, stray] }, { kind: 'newspaper' });
    const withStray = blocks.find(b => b.lines.some(l => l.words.some(x => x.text === '\u2022')));
    // the stray mark is never the lead of a line that holds right-column words
    for (const l of withStray?.lines ?? []) if (l.words.some(x => x.text === '\u2022')) expect(l.words.some(x => x.box.x >= 330)).toBe(false);
  });
});
