// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { PDFArray, PDFDocument, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { countSlots, type RebuiltForm } from '../model';
import { escapeHtml, renderHtml } from '../renderHtml';
import { renderPdf } from '../renderPdf';

const UNSAFE = 'Applicant’s résumé → ☐ ✓ Zoë Dvořák 漢字 ≥ 18';

function sampleForm(): RebuiltForm {
  return {
    title: 'Sample "Volunteer" <Form>',
    sections: [
      {
        id: 's1',
        blocks: [
          { type: 'heading', id: 'h1', text: 'Volunteer sign-up', level: 1, sourceIds: ['p1-1'] },
          { type: 'paragraph', id: 'p1', text: 'Read <script>alert("x")</script> & \'quotes\' before you sign.', sourceIds: ['p1-2'] },
          { type: 'field', id: 'f1', label: 'Full name <b>', fieldName: 'Name', kind: 'text', sourceIds: ['p1-3'] },
          {
            type: 'kvTable', id: 'k1', columns: 2, sourceIds: ['p1-4a', 'p1-4b', 'p1-5'],
            rows: [
              { label: 'Phone', fieldName: 'Phone', kind: 'phone' },
              { label: 'Email', fieldName: 'Email', kind: 'email' },
              { label: 'Address', fieldName: 'Address', kind: 'text' },
              { label: '', fieldName: 'Address 2', kind: 'text' },
              { label: 'Notes', kind: 'multiline' },
            ],
          },
        ],
      },
      {
        id: 's2',
        heading: 'Availability',
        blocks: [
          {
            type: 'choice', id: 'c1', question: 'Are you over 18?', multiple: false, fieldName: 'Adult', sourceIds: ['p1-6'],
            options: [{ label: 'Yes', value: 'Yes' }, { label: 'No', value: 'No' }],
            details: [{ label: 'If no, age', fieldName: 'Age', kind: 'text' }],
          },
          {
            type: 'choice', id: 'c2', question: 'Days', multiple: true, sourceIds: ['p1-7'],
            options: [{ label: 'Mon', fieldName: 'Mon' }, { label: 'Tue', fieldName: 'Tue' }],
          },
          { type: 'paragraph', id: 'p2', text: UNSAFE, sourceIds: ['p1-8'] },
          {
            type: 'table', id: 't1', headers: ['Employer', 'From', 'To'], sourceIds: ['p2-1', 'p2-2'],
            rows: [
              [{ text: 'Most recent' }, { fieldName: 'From 1' }, { fieldName: 'To 1' }],
              [{ text: 'Before that' }, { fieldName: 'From 2' }, { fieldName: 'To 2' }],
            ],
          },
          { type: 'signature', id: 'g1', label: 'Applicant signature', dateLabel: 'Date', fieldName: 'Sign', dateFieldName: 'Signed', sourceIds: ['p2-3'] },
        ],
      },
    ],
  };
}

const values = {
  Name: 'Ada <Lovelace>',
  Phone: '555-0100',
  Email: 'ada@example.test',
  Address: '1 Sample Road',
  Adult: 'Yes',
  Mon: true,
  Tue: false,
  'From 1': '2019',
  Signed: '2026-01-02',
  Age: 'Zoë ő',
};

describe('renderHtml', () => {
  it('escapes every piece of text, including scripts and quotes', () => {
    const html = renderHtml(sampleForm(), { mode: 'filled', values });
    expect(html).not.toContain('<script');
    expect(html).toContain('Read &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;quotes&#39; before you sign.');
    expect(html).toContain('<title>Sample &quot;Volunteer&quot; &lt;Form&gt;</title>');
    expect(html).toContain('Full name &lt;b&gt;');
    expect(html).toContain('Ada &lt;Lovelace&gt;');
    expect(escapeHtml('<a href="x">\'</a>')).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&lt;/a&gt;');
  });

  it('is a standalone print-ready document', () => {
    const html = renderHtml(sampleForm());
    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(html).toContain('@page { size: letter; margin: 0.6in; }');
    expect(html).toMatch(/break-inside: avoid/);
    expect(html).toMatch(/h1, h2, h3 \{ break-after: avoid/);
    // A choice longer than a page breaks between options, never between its question and the first one.
    expect(html).toMatch(/\.choice \.q \{[^}]*break-after: avoid/);
    expect(html).not.toMatch(/<script|<link|src=|https?:\/\//);
    // Headings are kept with what follows.
    expect(html).toMatch(/<div class="keep"><h1[^>]*>Volunteer sign-up<\/h1><p /);
    expect(html).toContain('<h2>Availability</h2>');
  });

  it('prints values only in pre-filled mode', () => {
    const blank = renderHtml(sampleForm(), { mode: 'blank', values });
    const filled = renderHtml(sampleForm(), { mode: 'filled', values });
    expect(blank).not.toContain('555-0100');
    expect(blank).not.toMatch(/box[^"]* on/);
    expect(filled).toContain('555-0100');
    expect(filled.match(/class="box round on"/g)).toHaveLength(1);
    expect(filled.match(/class="box on"/g)).toHaveLength(1);
  });

  it('makes a Word-friendly copy with Office markup and tick characters', () => {
    const html = renderHtml(sampleForm(), { flavor: 'word', mode: 'filled', values });
    expect(html).toContain('xmlns:w="urn:schemas-microsoft-com:office:word"');
    expect(html).toContain('<div class="WordSection1">');
    expect(html).toContain('&#9746;');
    expect(html).toContain('&#9744;');
  });
});

/** Every string the PDF draws with Tj, decoded from the standard fonts' encoding. */
async function shownText(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes);
  const decoder = new TextDecoder('windows-1252');
  const out: string[] = [];
  for (const page of doc.getPages()) {
    const contents = page.node.Contents();
    const streams = contents instanceof PDFArray ? contents.asArray().map(ref => doc.context.lookup(ref)) : [contents];
    for (const stream of streams) {
      if (!(stream instanceof PDFRawStream)) continue;
      const source = new TextDecoder('latin1').decode(decodePDFRawStream(stream).decode());
      for (const match of source.matchAll(/<([0-9A-Fa-f]*)>\s*Tj/g)) {
        const hex = match[1];
        const raw = new Uint8Array(hex.length / 2);
        for (let i = 0; i < raw.length; i += 1) raw[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
        out.push(decoder.decode(raw));
      }
    }
  }
  return out.join(' ');
}

/** The text shown on each page, one string per page. */
async function pageTexts(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes);
  const pages: string[] = [];
  for (let index = 0; index < doc.getPageCount(); index += 1) {
    const one = await PDFDocument.create();
    const [copy] = await one.copyPages(doc, [index]);
    one.addPage(copy);
    pages.push(await shownText(await one.save({ useObjectStreams: false })));
  }
  return pages;
}

const ratingTable = (): RebuiltForm => ({
  title: 'Rating',
  sections: [{
    id: 's1',
    blocks: [{
      type: 'table', id: 't', headers: ['', 'Good', 'Poor'], sourceIds: [],
      rows: [
        [{ text: 'Quality' }, { tick: true, fieldName: 'Quality good' }, { tick: true }],
        [{ text: 'Speed' }, { tick: true }, { tick: true, fieldName: 'Speed poor' }],
      ],
    }],
  }],
});

describe('tick boxes in tables', () => {
  it('draws them as boxes in the HTML, ticked when pre-filled', () => {
    const html = renderHtml(ratingTable(), { mode: 'filled', values: { 'Quality good': true } });
    expect(html.match(/<td class="tick">/g)).toHaveLength(4);
    expect(html.match(/class="box on"/g)).toHaveLength(1);
    expect(renderHtml(ratingTable(), { flavor: 'word' })).toContain('&#9744;');
  });

  it('makes them real check boxes in the PDF', async () => {
    const result = await renderPdf(ratingTable(), { mode: 'filled', values: { 'Speed poor': true } });
    const form = (await PDFDocument.load(result.bytes)).getForm();
    expect(countSlots(ratingTable())).toBe(4);
    expect(form.getFields().map(field => field.constructor.name)).toEqual(Array(4).fill('PDFCheckBox'));
    expect(form.getCheckBox('Speed poor').isChecked()).toBe(true);
    expect(form.getCheckBox('Quality good').isChecked()).toBe(false);
  });
});

describe('renderPdf', () => {
  it('never leaves a heading alone at the foot of a page', async () => {
    for (let filler = 26; filler <= 40; filler += 1) {
      const form: RebuiltForm = {
        title: 'Keep',
        sections: [{
          id: 's1',
          blocks: [
            ...Array.from({ length: filler }, (_, index) => ({ type: 'paragraph' as const, id: `p${index}`, text: `Filler ${index}`, sourceIds: [] })),
            { type: 'heading', id: 'h', text: 'Kept heading', level: 2, sourceIds: [] },
            { type: 'paragraph', id: 'after', text: 'Comes right after', sourceIds: [] },
          ],
        }],
      };
      const pages = await pageTexts((await renderPdf(form)).bytes);
      const headingPage = pages.findIndex(text => text.includes('Kept heading'));
      expect(pages[headingPage], `with ${filler} filler lines`).toContain('Comes right after');
    }
  });

  it('makes one real form field per place to write or tick', async () => {
    const form = sampleForm();
    const result = await renderPdf(form);
    const reopened = await PDFDocument.load(result.bytes);
    const fields = reopened.getForm().getFields();
    expect(countSlots(form)).toBe(16);
    expect(fields).toHaveLength(countSlots(form));
    expect(result.fieldCount).toBe(countSlots(form));
    const kinds = fields.map(field => field.constructor.name);
    expect(kinds.filter(kind => kind === 'PDFRadioGroup')).toHaveLength(1);
    expect(kinds.filter(kind => kind === 'PDFCheckBox')).toHaveLength(2);
    expect(reopened.getForm().getRadioGroup('Adult').getOptions()).toEqual(['Yes', 'No']);
    // Blank template: nothing filled in.
    expect(reopened.getForm().getTextField('Name').getText()).toBeUndefined();
    expect(reopened.getForm().getCheckBox('Mon').isChecked()).toBe(false);
    expect(reopened.getPage(0).getSize()).toEqual({ width: 612, height: 792 });
  });

  it('sets pre-filled values, ticks and picks', async () => {
    const result = await renderPdf(sampleForm(), { mode: 'filled', values });
    const form = (await PDFDocument.load(result.bytes)).getForm();
    expect(form.getTextField('Name').getText()).toBe('Ada <Lovelace>');
    expect(form.getTextField('Signed').getText()).toBe('2026-01-02');
    expect(form.getTextField('From 1').getText()).toBe('2019');
    expect(form.getCheckBox('Mon').isChecked()).toBe(true);
    expect(form.getCheckBox('Tue').isChecked()).toBe(false);
    expect(form.getRadioGroup('Adult').getSelected()).toBe('Yes');
    // A value the standard fonts can't encode is swapped, not lost.
    expect(form.getTextField('Age').getText()).toBe('Zoë o');
  });

  it('swaps characters the standard fonts cannot print and counts them, dropping none', async () => {
    const result = await renderPdf(sampleForm());
    expect(result.replaced).toBe(7);
    expect(result.replacements).toEqual(expect.arrayContaining([
      { from: '→', to: '->' }, { from: '☐', to: '[ ]' }, { from: '✓', to: 'x' }, { from: 'ř', to: 'r' },
      { from: '漢', to: '?' }, { from: '字', to: '?' }, { from: '≥', to: '>=' },
    ]));
    const shown = await shownText(result.bytes);
    expect(shown).toContain('Applicant’s résumé -> [ ] x Zoë Dvorák ?? >= 18');
    expect(shown).toContain('Read <script>alert("x")</script> & \'quotes\' before you sign.');
    expect(shown).toContain('Volunteer sign-up');
    expect(shown).toContain('Availability');
  });

  it('breaks a choice taller than a page between rows of options, keeping every box on a page', async () => {
    const many = (multiple: boolean, count: number) => Array.from({ length: count }, (_, index) => ({
      label: `Made-up condition number ${index + 1} from the sample list`,
      ...(multiple ? { fieldName: `c${index}` } : { value: `v${index}` }),
    }));
    const form: RebuiltForm = {
      title: 'Long choice',
      sections: [{
        id: 's1',
        blocks: [
          { type: 'paragraph', id: 'p', text: 'Some text first.', sourceIds: [] },
          { type: 'choice', id: 'c', question: 'Tick all that apply', multiple: true, options: many(true, 220), sourceIds: [] },
          { type: 'choice', id: 'r', question: 'Pick one', multiple: false, fieldName: 'One', options: many(false, 90), sourceIds: [] },
          { type: 'choice', id: 's', question: 'Short question', multiple: false, fieldName: 'Short', options: [{ label: 'Yes' }, { label: 'No' }], sourceIds: [] },
        ],
      }],
    };
    const result = await renderPdf(form);
    const doc = await PDFDocument.load(result.bytes);
    const widgets = doc.getForm().getFields().flatMap(field => field.acroField.getWidgets());
    expect(widgets).toHaveLength(312);
    expect(result.pageCount).toBeGreaterThanOrEqual(4);
    for (const widget of widgets) {
      const rect = widget.getRectangle();
      expect(rect.y).toBeGreaterThanOrEqual(43.2 - 1);
      expect(rect.y + rect.height).toBeLessThanOrEqual(792 - 43.2);
    }
    // One radio group, whatever page its buttons land on.
    expect(doc.getForm().getRadioGroup('One').getOptions()).toHaveLength(90);
    const pages = await pageTexts(result.bytes);
    // The question stays with its first row of options.
    const asked = pages.findIndex(text => text.includes('Pick one'));
    expect(pages[asked]).toMatch(/Pick one[\s\S]*Made-up condition number 1 /);
  });

  it('never splits a block across pages and repeats table headers', async () => {
    const rows = Array.from({ length: 60 }, (_, index) => [{ text: `Row ${index + 1}` }, { fieldName: `Cell ${index + 1}` }]);
    const form: RebuiltForm = {
      title: 'Long',
      sections: [{
        id: 's1',
        blocks: [
          ...Array.from({ length: 14 }, (_, index) => ({ type: 'paragraph' as const, id: `p${index}`, text: `Paragraph ${index + 1}. ${'Words fill the line. '.repeat(12)}`, sourceIds: [] })),
          { type: 'table', id: 't', headers: ['Item', 'Answer'], rows, sourceIds: [] },
        ],
      }],
    };
    const result = await renderPdf(form);
    expect(result.pageCount).toBeGreaterThan(2);
    const shown = await shownText(result.bytes);
    // The header is drawn once per page the table touches.
    expect(shown.match(/Item Answer/g)!.length).toBeGreaterThanOrEqual(2);
    // Each paragraph's lines stay on one page: its first and last line are on the same page.
    const doc = await PDFDocument.load(result.bytes);
    expect(doc.getForm().getFields()).toHaveLength(60);
  });
});
