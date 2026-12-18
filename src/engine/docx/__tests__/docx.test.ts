// @vitest-environment node
import { unzipSync, strFromU8 } from 'fflate';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import type { FlowDoc } from '../flow';
import { flowToMarkdown } from '../markdown';
import { writeDocx, xmlEscape } from '../writer';

// 1x1 transparent PNG
const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'));
const image = (name: string) => ({ png: PNG, widthPx: 1, heightPx: 1, widthPt: 120, heightPt: 60, name });

const flow: FlowDoc = {
  footnotes: [{ id: 1, runs: [{ text: 'A footnote & more <tag>' }] }],
  blocks: [
    { kind: 'heading', level: 1, runs: [{ text: 'Chapter I' }], page: 1 },
    { kind: 'heading', level: 2, runs: [{ text: 'A section' }], page: 1 },
    { kind: 'paragraph', page: 1, runs: [{ text: 'Plain ' }, { text: 'bold', bold: true }, { text: ' and ' }, { text: 'italic', italic: true }, { text: ' x' }, { text: '2', sup: true }, { text: 'i', sub: true }, { text: '', noteId: 1 }, { text: ' α ≤ β \u0001 end' }] },
    { kind: 'quote', page: 1, runs: [{ text: 'A quoted passage.' }] },
    { kind: 'table', page: 1, rows: [['a', 'b'], ['1', '2']] },
    { kind: 'image', alt: 'Figure on page 1', page: 1, box: { x: 0, y: 0, w: 1, h: 1 }, image: image('figure-1.png') },
    { kind: 'caption', label: 'Figure', page: 1, runs: [{ text: 'Figure 1. A thing' }] },
    { kind: 'equation', number: 1, page: 1, box: { x: 0, y: 0, w: 1, h: 1 }, runs: [{ text: 'E = mc' }, { text: '2', sup: true }], latex: 'E = mc^{2}' },
    { kind: 'equation', number: 2, page: 1, box: { x: 0, y: 0, w: 1, h: 1 }, image: image('equation-2.png') },
  ],
};

describe('DOCX writer', () => {
  const bytes = writeDocx(flow, { title: 'Test' });
  const files = unzipSync(bytes);

  it('has the parts Word needs', () => {
    for (const name of ['[Content_Types].xml', '_rels/.rels', 'word/document.xml', 'word/styles.xml', 'word/footnotes.xml', 'word/settings.xml', 'word/_rels/document.xml.rels']) {
      expect(files[name], name).toBeTruthy();
    }
    expect(Object.keys(files).filter(f => f.startsWith('word/media/'))).toHaveLength(2);
  });

  it('every XML part is well-formed', () => {
    for (const [name, data] of Object.entries(files)) {
      if (!name.endsWith('.xml') && !name.endsWith('.rels')) continue;
      const dom = new JSDOM(strFromU8(data), { contentType: 'application/xml' });
      expect(dom.window.document.querySelector('parsererror'), name).toBeNull();
    }
  });

  it('keeps headings, emphasis, scripts, footnote, table, picture and equation placeholder', () => {
    const doc = strFromU8(files['word/document.xml']);
    expect(doc).toContain('<w:pStyle w:val="Heading1"/>');
    expect(doc).toContain('<w:pStyle w:val="Heading2"/>');
    expect(doc).toContain('<w:b/>');
    expect(doc).toContain('<w:i/>');
    expect(doc).toContain('w:val="superscript"');
    expect(doc).toContain('w:val="subscript"');
    expect(doc).toContain('<w:footnoteReference w:id="1"/>');
    expect(doc).toContain('<w:pStyle w:val="Quote"/>');
    expect(doc).toContain('<w:tbl>');
    expect(doc).toContain('<w:drawing>');
    expect(doc).toContain('α ≤ β');
    expect(doc).toContain('[Equation 2]');
    expect(doc).not.toContain('\u0001');
    expect(strFromU8(files['word/footnotes.xml'])).toContain('A footnote &amp; more &lt;tag&gt;');
  });

  it('sets an equation between a centre tab and a right tab, with its number in a run of its own', () => {
    const doc = strFromU8(files['word/document.xml']);
    const para = doc.split('<w:p>').find(p => p.includes('E = mc')) ?? '';
    expect(para).toContain('<w:tab w:val="center" w:pos="4680"/><w:tab w:val="right" w:pos="9360"/>');
    expect(para.match(/<w:r><w:tab\/><\/w:r>/g)).toHaveLength(2);
    expect(para).toContain('<w:t xml:space="preserve">(1)</w:t>');
  });

  it('is byte-identical on a second run', () => {
    const again = writeDocx(flow, { title: 'Test' });
    expect(Buffer.from(again).equals(Buffer.from(bytes))).toBe(true);
  });

  it('escapes XML', () => {
    expect(xmlEscape('a<b>&"c\u0000')).toBe('a&lt;b&gt;&amp;&quot;c');
  });
});

describe('Markdown writer', () => {
  it('writes headings, emphasis, scripts, footnotes, tables, pictures and LaTeX equations', () => {
    const md = flowToMarkdown(flow, { imageDir: 'imgs' });
    expect(md).toContain('# Chapter I');
    expect(md).toContain('## A section');
    expect(md).toContain('**bold**');
    expect(md).toContain('*italic*');
    expect(md).toContain('<sup>2</sup>');
    expect(md).toContain('<sub>i</sub>');
    expect(md).toContain('[^1]');
    expect(md).toContain('[^1]: A footnote');
    expect(md).toContain('> A quoted passage.');
    expect(md).toContain('| a | b |');
    expect(md).toContain('![Figure on page 1](imgs/figure-1.png)');
    expect(md).toContain('$$E = mc^{2} \\tag{1}$$');
    expect(md).toContain('*[Equation 2]*');
    expect(md).toContain('![Equation 2](imgs/equation-2.png)');
  });
});
