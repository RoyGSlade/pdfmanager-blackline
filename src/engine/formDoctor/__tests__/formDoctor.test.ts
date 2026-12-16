import { describe, expect, it } from 'vitest';
import { PDFCheckBox, PDFDict, PDFDocument, PDFName, PDFRadioGroup, PDFTextField, rgb } from 'pdf-lib';
import { cleanText, findRules, labelToName, phrases, splitRun, wordsToRuns, type PageLayout, type TextRun } from '../layout';
import { measureText } from '../measure';
import { repairForm } from '../formRepair';
import { fixMisreads, rebuildPdf } from '../pageRebuild';

const run = (text: string, x: number, y: number, size = 10): TextRun =>
  ({ text, x, y, size, width: measureText(text, size) });

describe('layout helpers', () => {
  it('splits a run into text, tick boxes and blanks, letting blanks take the slack', () => {
    const line: TextRun = { text: 'Telephone: home.______ business,______', x: 100, y: 400, size: 10, width: 330 };
    const pieces = splitRun(line, text => measureText(text, 10));
    expect(pieces.map(piece => piece.kind)).toEqual(['text', 'blank', 'text', 'blank']);
    const [home, , business] = pieces;
    expect(home).toMatchObject({ kind: 'text', text: 'Telephone: home.', x: 100 });
    // The label keeps its natural width; the blank after it absorbs the stretch.
    expect(home.width).toBeCloseTo(measureText('Telephone: home.', 10), 5);
    expect(business.x).toBeGreaterThan(200);

    const choice = splitRun(run('Do you own a car? [ ] yes [ ] no', 50, 300), text => measureText(text, 10));
    expect(choice.filter(piece => piece.kind === 'box')).toHaveLength(2);
    expect(choice.filter(piece => piece.kind === 'text').map(piece => piece.kind === 'text' && piece.text))
      .toEqual(['Do you own a car?', 'yes', 'no']);
  });

  it('drops scan specks and fixes common misreads', () => {
    expect(cleanText(' . ')).toBe('');
    expect(cleanText('·  Address ')).toBe('Address');
    expect(cleanText('?')).toBe('?');
    expect(fixMisreads('rel!gion co11ege h0spital 2011')).toBe('religion college hospital 2011');
  });

  it('turns labels into names and ignores stray letters', () => {
    expect(labelToName('Telephone: home.')).toBe('Telephone: home');
    expect(labelToName('L Name of employer')).toBe('Name of employer');
    expect(labelToName('state \'--')).toBe('state');
    expect(labelToName('1.')).toBe('');
  });

  it('finds real lines but not rows of touching letters', () => {
    const width = 400;
    const height = 120;
    const data = new Uint8ClampedArray(width * height * 4).fill(255);
    const ink = (x: number, y: number) => { data.set([0, 0, 0, 255], (y * width + x) * 4); };
    // A clean blank line at y = 30.
    for (let x = 20; x < 300; x += 1) { ink(x, 30); ink(x, 31); }
    // A "word": a dark row with strokes crossing it every few pixels.
    for (let x = 20; x < 300; x += 1) ink(x, 80);
    for (let x = 20; x < 300; x += 3) for (let y = 72; y < 90; y += 1) ink(x, y);
    const rules = findRules({ width, height, data }, 1, height);
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatchObject({ x1: 20, x2: 300 });
    expect(rules[0].y1).toBeCloseTo(height - 31, 0);
  });

  it('places OCR words on their baseline and joins them into phrases', () => {
    const [word] = wordsToRuns([{ text: 'Hello', x0: 100, y0: 50, x1: 160, y1: 72, confidence: 90, baseline: 72 }], 2, 400);
    expect(word.x).toBe(50);
    expect(word.y).toBe(400 - 36);
    const joined = phrases([run('Name', 10, 100), run('of', 37, 100), run('employer', 50, 100), run('phone', 300, 100)]);
    expect(joined.map(item => item.text)).toEqual(['Name of employer', 'phone']);
  });
});

async function scannedForm() {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  // A stand-in for the scan: a grey image covering the page.
  const png = await doc.embedPng(Uint8Array.from(atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='), c => c.charCodeAt(0)));
  page.drawImage(png, { x: 0, y: 0, width: 612, height: 792 });
  const form = doc.getForm();
  // One field shown in two places: typing in one fills both.
  const date = form.createTextField('Date');
  date.addToPage(page, { x: 100, y: 700, width: 120, height: 14 });
  date.addToPage(page, { x: 100, y: 200, width: 120, height: 14 });
  form.createCheckBox('Car YES').addToPage(page, { x: 300, y: 600, width: 10, height: 10 });
  form.createCheckBox('Car NO').addToPage(page, { x: 350, y: 600, width: 10, height: 10 });
  form.createTextField('Text7').addToPage(page, { x: 500, y: 600, width: 10, height: 12 });
  form.createTextField('Text9').addToPage(page, { x: 150, y: 500, width: 300, height: 14 });
  const layout: PageLayout = {
    width: 612,
    height: 792,
    text: [
      run('Date:', 70, 703),
      run('Do you own a car?', 180, 601),
      run('yes', 313, 601),
      run('no', 363, 601),
      run('Pets [ ] cat', 180, 301),
      run('Full name:', 90, 503),
      run('Signature date', 100, 188),
      run('Address:', 70, 403),
    ],
    rules: [
      { x1: 120, x2: 400, y1: 400, y2: 400, thickness: 0.8 },
      { x1: 100, x2: 220, y1: 199, y2: 199, thickness: 0.8 },
    ],
  };
  return { bytes: await doc.save(), layout };
}

describe('repairForm', () => {
  it('fixes linked boxes, yes/no pairs, tiny boxes, names and missing boxes', async () => {
    const { bytes, layout } = await scannedForm();
    const { bytes: fixed, report } = await repairForm(bytes, [layout]);
    expect(report).toMatchObject({ splitShared: 1, yesNoGroups: 1, tinyToCheckbox: 1 });
    expect(report.added).toBeGreaterThanOrEqual(1);

    const form = (await PDFDocument.load(fixed)).getForm();
    const fields = form.getFields();
    for (const field of fields) expect(field.acroField.getWidgets()).toHaveLength(field instanceof PDFRadioGroup ? 2 : 1);

    const car = fields.find(field => field instanceof PDFRadioGroup)!;
    expect(car.getName()).toBe('Do you own a car');
    expect((car as PDFRadioGroup).getOptions()).toEqual(['Yes', 'No']);

    expect(fields.find(field => field.getName() === 'Full name')).toBeInstanceOf(PDFTextField);
    expect(fields.find(field => field.getName() === 'Address')).toBeInstanceOf(PDFTextField);
    // The tiny text box, plus a new tick box for the printed "[ ]".
    expect(fields.filter(field => field instanceof PDFCheckBox).map(field => field.getName())).toContain('cat');
    expect(fields.filter(field => field instanceof PDFCheckBox)).toHaveLength(2);

    // The two date boxes now hold separate answers.
    // ...and are named after their own labels: one beside, one printed underneath.
    const dates = ['Date', 'Signature date'].map(name => form.getTextField(name));
    dates[0].setText('12/16/2026');
    expect(dates[1].getText() ?? '').toBe('');
  });

  it('leaves a form with nothing wrong alone except tab order', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 300]);
    doc.getForm().createTextField('Name').addToPage(page, { x: 20, y: 200, width: 200, height: 14 });
    const { report } = await repairForm(await doc.save(), []);
    expect(report).toMatchObject({ splitShared: 0, yesNoGroups: 0, tinyToCheckbox: 0, renamed: 0, added: 0 });
  });
});

describe('rebuildPdf', () => {
  it('replaces the scan with drawn text and lines and keeps the form', async () => {
    const { bytes, layout } = await scannedForm();
    const { bytes: rebuilt, report } = await rebuildPdf(bytes, [layout]);
    expect(report.pagesRebuilt).toBe(1);
    const doc = await PDFDocument.load(rebuilt);
    const page = doc.getPage(0);
    const xobjects = page.node.Resources()?.lookup(PDFName.of('XObject'));
    expect(xobjects instanceof PDFDict ? xobjects.keys().length : 0).toBe(0);
    const fonts = page.node.Resources()?.lookup(PDFName.of('Font'));
    expect(fonts instanceof PDFDict && fonts.keys().length).toBeGreaterThan(0);
    // No image objects survive in the file.
    const images = doc.context.enumerateIndirectObjects()
      .filter(([, object]) => object instanceof PDFDict === false && 'dict' in object &&
        (object as unknown as { dict: PDFDict }).dict.get(PDFName.of('Subtype')) === PDFName.of('Image'));
    expect(images).toHaveLength(0);
    expect(doc.getForm().getFields().length).toBeGreaterThan(4);
  });

  it('keeps pages it could not read', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([200, 200]).drawRectangle({ x: 10, y: 10, width: 50, height: 50, color: rgb(0, 0, 0) });
    const { report } = await rebuildPdf(await doc.save(), [undefined]);
    expect(report).toMatchObject({ pagesRebuilt: 0, pagesKept: 1 });
  });
});
