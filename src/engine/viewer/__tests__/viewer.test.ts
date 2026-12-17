// @vitest-environment node
import { JSDOM, VirtualConsole } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { lineWords, makePage } from '../../outline/__tests__/fixtures';
import { renderIndexViewer } from '../html';
import { buildIndexModel, type IndexModel } from '../model';

function load(html: string) {
  const errors: string[] = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => errors.push(String(e)));
  vc.on('error', e => errors.push(String(e)));
  vc.on('warn', e => errors.push(String(e)));
  const dom = new JSDOM(html, { runScripts: 'dangerously', virtualConsole: vc });
  return { dom, errors, doc: dom.window.document };
}

const model: IndexModel = {
  title: 'Sample <index> & "more"',
  pageCount: 3,
  pdfName: 'sample file.pdf',
  entries: [
    { text: 'Apples, red and green', page: 1, kind: 'term', refs: [{ label: '2', page: 2 }, { label: '99', page: null }] },
    { text: 'Bananas', page: 2, kind: 'line' },
    { text: 'CHAPTER I', page: 3, kind: 'heading', level: 1 },
    { text: 'Script </script><b>tag</b>', page: 3, kind: 'line' },
  ],
  pages: [
    { page: 1, text: 'Apples, red and green 2, 99' },
    { page: 2, printed: '7', text: 'Bananas' },
    { page: 3, text: 'CHAPTER I\nScript </script><b>tag</b>' },
  ],
};

describe('index viewer', () => {
  const html = renderIndexViewer(model);

  it('is self-contained: no network references', () => {
    expect(html).not.toMatch(/https?:\/\//);
    expect(html).not.toMatch(/<script[^>]+src=/i);
    expect(html).not.toMatch(/<link[^>]+href="(?!data:)/i);
    expect(renderIndexViewer(model)).toBe(html);
  });

  it('runs with no errors, lists every entry, and filters instantly', () => {
    const { doc, errors } = load(html);
    expect(errors).toEqual([]);
    expect(doc.querySelectorAll('#results li')).toHaveLength(4);
    const q = doc.getElementById('q') as HTMLInputElement;
    q.value = 'banan';
    q.dispatchEvent(new q.ownerDocument.defaultView!.Event('input'));
    expect(doc.querySelectorAll('#results li')).toHaveLength(1);
    expect(doc.getElementById('count')!.textContent).toContain('1 of 4');
    q.value = 'apples green';
    q.dispatchEvent(new q.ownerDocument.defaultView!.Event('input'));
    expect(doc.querySelectorAll('#results li')).toHaveLength(1);
    q.value = 'nomatchatall';
    q.dispatchEvent(new q.ownerDocument.defaultView!.Event('input'));
    expect(doc.querySelectorAll('#results li.empty')).toHaveLength(1);
  });

  it('every page link and reference link points at an anchor that exists', () => {
    const { doc } = load(html);
    const ids = new Set([...doc.querySelectorAll('section.page')].map(s => s.id));
    expect(ids).toEqual(new Set(['p1', 'p2', 'p3']));
    const hrefs = [...doc.querySelectorAll('a.pg, a.ref')].map(a => a.getAttribute('href')!);
    expect(hrefs.length).toBeGreaterThanOrEqual(5);
    for (const h of hrefs) expect(ids.has(h.slice(1)), h).toBe(true);
    // the unresolved reference (page 99) is plain text, not a link
    expect(hrefs).not.toContain('#p99');
    expect(doc.querySelector('a.pdf')!.getAttribute('href')).toBe('sample%20file.pdf#page=1');
  });

  it('escapes hostile text in the data and the page text', () => {
    const { doc } = load(html);
    expect(doc.querySelectorAll('b').length).toBe(0);
    expect(doc.querySelector('#p3 pre')!.textContent).toContain('</script><b>tag</b>');
  });
});

describe('index model', () => {
  it('reads headings, index lines with page references, and plain lines from pages', () => {
    const pages = [
      makePage(1, [...lineWords('Adams, John, 12, 14', 72, 100), ...lineWords('Some other line of text', 72, 120)]),
      makePage(2, lineWords('Brown, Mary, 3', 72, 100)),
    ];
    const m = buildIndexModel(pages, [{ title: 'INDEX', level: 1, page: 1, children: [] }], ['11', '12'], { title: 't', pageCount: 2 });
    const adams = m.entries.find(e => e.text.startsWith('Adams'))!;
    expect(adams.kind).toBe('term');
    expect(adams.refs!.map(r => [r.label, r.page])).toEqual([['12', 2], ['14', null]]);
    expect(m.entries.find(e => e.text === 'INDEX')?.kind).toBe('heading');
    expect(m.entries.some(e => e.kind === 'line' && e.text.includes('Some other line'))).toBe(true);
    expect(m.pages.map(p => p.page)).toEqual([1, 2]);
  });
});
