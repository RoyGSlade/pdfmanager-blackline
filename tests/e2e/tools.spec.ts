import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { unzipSync } from 'fflate';
import { PDFArray, PDFDocument, PDFRawStream, StandardFonts, decodePDFRawStream, rgb } from 'pdf-lib';
import { FIXTURE_LINES, makeScanPdf, makeTextPdf } from '../../src/engine/doc/testFixtures';
import { makeFlatForm } from '../../src/engine/fielddetect/__tests__/fixtures';

// One test per tool of the Tools hub, on small generated PDFs. Everything runs in the browser.

async function chapters(count = 6): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const body = await doc.embedFont(StandardFonts.Helvetica);
  const titles = ['The Beginning', 'The River Crossing', 'A Winter Camp', 'The Long Road', 'Harvest Time', 'Going Home'];
  for (let i = 0; i < count; i++) {
    const page = doc.addPage([612, 792]);
    page.drawText(`CHAPTER ${['I', 'II', 'III', 'IV', 'V', 'VI'][i]}`, { x: 200, y: 700, size: 26, font: bold });
    page.drawText(titles[i], { x: 190, y: 665, size: 18, font: bold });
    for (let l = 0; l < 22; l++) page.drawText(`The travellers rested by the water and talked about the road ahead, line ${l + 1}.`, { x: 72, y: 600 - l * 18, size: 11, font: body });
  }
  return Buffer.from(await doc.save());
}

async function tableDoc(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  page.drawText('Table 1. Rainfall by month', { x: 72, y: 720, size: 12, font });
  const rows = [['Month', 'North', 'South', 'East'], ['January', '12.5', '8.1', '10.2'], ['February', '9.4', '7.7', '8.8'], ['March', '15.0', '11.3', '13.9'], ['April', '18.2', '14.6', '16.4'], ['May', '21.7', '17.9', '19.0'], ['June', '25.3', '20.2', '22.8']];
  rows.forEach((r, i) => r.forEach((c, j) => page.drawText(c, { x: 72 + j * 110, y: 690 - i * 22, size: 11, font })));
  return Buffer.from(await doc.save());
}

async function secrets(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  page.drawText('Employee record', { x: 72, y: 720, size: 16, font });
  page.drawText('Name: Pat Example', { x: 72, y: 690, size: 12, font });
  page.drawText('Social Security number: 123-45-6789', { x: 72, y: 665, size: 12, font });
  page.drawText('Department: Shipping', { x: 72, y: 640, size: 12, font });
  return Buffer.from(await doc.save());
}

/** All page content of a PDF as text (streams decoded), to prove what is and is not inside the file. */
async function allContent(bytes: Uint8Array): Promise<string> {
  const doc = await PDFDocument.load(bytes);
  let out = '';
  for (const page of doc.getPages()) {
    const contents = page.node.Contents();
    const refs = contents instanceof PDFArray ? contents.asArray().map(r => doc.context.lookup(r)) : [contents];
    for (const c of refs) if (c instanceof PDFRawStream) out += Buffer.from(decodePDFRawStream(c).decode()).toString('latin1');
  }
  // text may be written as <hex> strings: show it as characters too
  return out + '\n' + out.replace(/<([0-9a-fA-F]+)>/g, (_m, h: string) => Buffer.from(h, 'hex').toString('latin1'));
}

const pdf = (name: string, buffer: Buffer | Uint8Array) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(buffer) });

async function openTool(page: Page, title: string) {
  await page.goto('./');
  await page.getByRole('button', { name: 'Tools', exact: true }).click();
  const hub = page.getByRole('dialog', { name: 'Tools' });
  await hub.getByRole('button', { name: new RegExp(`^${title}`) }).click();
  return hub;
}

async function saveDownload(page: Page, name: string | RegExp, dir: string): Promise<string> {
  const link = typeof name === 'string' ? page.getByRole('link', { name: new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }) : page.getByRole('link', { name });
  const downloadPromise = page.waitForEvent('download');
  await link.first().click();
  const download = await downloadPromise;
  const file = path.join(dir, download.suggestedFilename());
  await download.saveAs(file);
  return file;
}

const tmp = (testInfo: { outputPath: (n: string) => string }) => path.dirname(testInfo.outputPath('x'));

test('the Tools hub lists the nine tools and fits a phone screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('./');
  await page.getByRole('button', { name: 'Tools', exact: true }).click();
  const hub = page.getByRole('dialog', { name: 'Tools' });
  for (const title of ['Make searchable', 'Read as text', 'Extract tables', 'Bookmarks', 'Split', 'Export Word', 'Make fillable', 'Redact', 'Batch']) {
    await expect(hub.getByRole('button', { name: new RegExp(`^${title}`) })).toBeVisible();
  }
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const shots = path.join(os.homedir(), 'Desktop', 'pdfmanager-data', '_screens');
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: path.join(shots, 'wp6-tools-hub-phone.png') });
});

test('Make searchable: a scan gets a text layer and the proof says so', async ({ page }, testInfo) => {
  test.setTimeout(150_000);
  await openTool(page, 'Make searchable');
  await page.getByLabel('PDF file').setInputFiles(pdf('scan.pdf', await makeScanPdf()));
  await page.getByRole('button', { name: 'Make searchable', exact: true }).click();
  const result = page.getByRole('region', { name: 'Result' });
  await expect(result.getByText(/1 page\(s\) are now searchable/)).toBeVisible({ timeout: 120_000 });
  await expect(result.getByLabel('failed')).toHaveCount(0);
  await expect(result.getByText('Same number of pages')).toBeVisible();
  const file = await saveDownload(page, 'scan.searchable.pdf', tmp(testInfo));
  const out = await PDFDocument.load(await readFile(file));
  expect(out.getPageCount()).toBe(1);
});

test('Read as text: a text PDF becomes plain text with a download', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  await openTool(page, 'Read as text');
  await page.getByLabel('PDF file').setInputFiles(pdf('notes.pdf', await makeTextPdf()));
  await page.getByRole('button', { name: 'Read as text', exact: true }).click();
  const result = page.getByRole('region', { name: 'Result' });
  await expect(result.getByText(/Read 1 page\(s\) as one flowing text/)).toBeVisible({ timeout: 60_000 });
  const first = FIXTURE_LINES[0].split(' ').slice(0, 3).join(' ');
  await expect(result.getByLabel('Preview')).toContainText(first);
  const file = await saveDownload(page, 'notes.txt', tmp(testInfo));
  expect((await readFile(file, 'utf8'))).toContain(first);
});

test('Extract tables: finds the table and offers a CSV', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  await openTool(page, 'Extract tables');
  await page.getByLabel('PDF file').setInputFiles(pdf('rain.pdf', await tableDoc()));
  await page.getByRole('button', { name: 'Find tables', exact: true }).click();
  const result = page.getByRole('region', { name: 'Result' });
  await expect(result.getByText(/Found 1 table\(s\)/)).toBeVisible({ timeout: 60_000 });
  const file = await saveDownload(page, 'rain.table-1.csv', tmp(testInfo));
  const csv = await readFile(file, 'utf8');
  expect(csv).toContain('January');
  expect(csv).toContain('12.5');
});

test('Bookmarks: chapters become bookmarks that point to real pages', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  await openTool(page, 'Bookmarks');
  await page.getByLabel('PDF file').setInputFiles(pdf('book.pdf', await chapters()));
  await page.getByRole('button', { name: 'Add bookmarks', exact: true }).click();
  const result = page.getByRole('region', { name: 'Result' });
  await expect(result.getByText(/Added \d+ bookmark\(s\)/)).toBeVisible({ timeout: 60_000 });
  await expect(result.getByLabel('failed')).toHaveCount(0);
  await expect(result.getByRole('cell', { name: /CHAPTER II/i }).first()).toBeVisible();
  const file = await saveDownload(page, 'book.bookmarked.pdf', tmp(testInfo));
  const doc = await PDFDocument.load(await readFile(file));
  expect(doc.getPageCount()).toBe(6);
  expect(doc.catalog.has(doc.context.obj('Outlines') as never) || (await readFile(file)).includes(Buffer.from('/Outlines'))).toBe(true);
});

test('Split: one file per chapter and every page accounted for', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  await openTool(page, 'Split');
  await page.getByLabel('PDF file').setInputFiles(pdf('book.pdf', await chapters()));
  await page.getByRole('button', { name: 'Split it', exact: true }).click();
  const result = page.getByRole('region', { name: 'Result' });
  await expect(result.getByText(/Split into \d+ part\(s\)/)).toBeVisible({ timeout: 60_000 });
  await expect(result.getByText('No page left out and none used twice')).toBeVisible();
  await expect(result.getByLabel('failed')).toHaveCount(0);
  const file = await saveDownload(page, 'book.parts.zip', tmp(testInfo));
  const files = unzipSync(new Uint8Array(await readFile(file)));
  let pages = 0;
  for (const [name, data] of Object.entries(files)) if (name.endsWith('.pdf')) pages += (await PDFDocument.load(data)).getPageCount();
  expect(pages).toBe(6);
  expect(Object.keys(files).some(n => n.endsWith('index.json'))).toBe(true);
});

test('Export Word: builds a valid .docx', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  await openTool(page, 'Export Word');
  await page.getByLabel('PDF file').setInputFiles(pdf('book.pdf', await chapters(3)));
  await page.getByRole('button', { name: 'Export to Word', exact: true }).click();
  const result = page.getByRole('region', { name: 'Result' });
  await expect(result.getByText(/Built an editable Word file/)).toBeVisible({ timeout: 60_000 });
  await expect(result.getByLabel('failed')).toHaveCount(0);
  const file = await saveDownload(page, 'book.docx', tmp(testInfo));
  const zip = unzipSync(new Uint8Array(await readFile(file)));
  expect(Object.keys(zip)).toContain('word/document.xml');
  expect(Buffer.from(zip['word/document.xml']).toString('utf8')).toContain('travellers');
});

test('Make fillable: a flat form gets real fields', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  await openTool(page, 'Make fillable');
  await page.getByLabel('PDF file').setInputFiles(pdf('form.pdf', (await makeFlatForm()).bytes));
  await page.getByRole('button', { name: 'Make fillable', exact: true }).click();
  const result = page.getByRole('region', { name: 'Result' });
  await expect(result.getByText(/Made \d+ fillable field\(s\)/)).toBeVisible({ timeout: 60_000 });
  await expect(result.getByLabel('failed')).toHaveCount(0);
  const file = await saveDownload(page, 'form.fillable.pdf', tmp(testInfo));
  const doc = await PDFDocument.load(await readFile(file));
  expect(doc.getForm().getFields().length).toBeGreaterThanOrEqual(5);
});

async function makeGridForm(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  page.drawText('Schedule of items', { x: 50, y: 740, size: 14, font });
  const heads = ['Description', 'Date', 'Cost', 'Notes'];
  const cw = 120, ch = 24, x0 = 50, top = 700;
  heads.forEach((h, c) => page.drawText(h, { x: x0 + c * cw + 4, y: top + 6, size: 9, font }));
  for (let r = 0; r < 5; r++) for (let c = 0; c < 4; c++) page.drawRectangle({ x: x0 + c * cw, y: top - (r + 1) * ch, width: cw, height: ch, borderWidth: 0.6, borderColor: rgb(0, 0, 0) });
  return doc.save({ useObjectStreams: false });
}

async function fieldHeights(file: string): Promise<number[]> {
  const doc = await PDFDocument.load(await readFile(file));
  return doc.getForm().getFields().flatMap(f => f.acroField.getWidgets().map(w => w.getRectangle().height));
}

test('Make fillable: "Fields sit on the bottom line of each box" is off by default and changes a grid form', async ({ page }, testInfo) => {
  test.setTimeout(150_000);
  const grid = pdf('grid.pdf', await makeGridForm());
  await openTool(page, 'Make fillable');
  const box = page.getByLabel('Fields sit on the bottom line of each box');
  await expect(box).toBeVisible();
  await expect(box).not.toBeChecked();
  const result = page.getByRole('region', { name: 'Result' });
  await page.getByLabel('PDF file').setInputFiles(grid);
  await page.getByRole('button', { name: 'Make fillable', exact: true }).click();
  await expect(result.getByText(/Made \d+ fillable field\(s\)/)).toBeVisible({ timeout: 60_000 });
  const off = await fieldHeights(await saveDownload(page, 'grid.fillable.pdf', tmp(testInfo)));
  await box.check();
  await page.getByRole('button', { name: 'Make fillable', exact: true }).click();
  await expect(result.getByText(/Made \d+ fillable field\(s\)/)).toBeVisible({ timeout: 60_000 });
  const on = await fieldHeights(await saveDownload(page, 'grid.fillable.pdf', tmp(testInfo)));
  expect(off.length).toBeGreaterThanOrEqual(15);
  expect(Math.max(...off)).toBeGreaterThan(20);
  expect(on.length).toBeGreaterThanOrEqual(15);
  expect(Math.max(...on)).toBeLessThanOrEqual(13);
});

test('Make fillable: rules stored as 1-bit JBIG2 pictures are decoded in the app and found', async ({ page }) => {
  test.setTimeout(90_000);
  await openTool(page, 'Make fillable');
  await page.getByLabel('PDF file').setInputFiles('tests/e2e/data/jbig2-rules-probe.pdf');
  await page.getByRole('button', { name: 'Make fillable', exact: true }).click();
  const result = page.getByRole('region', { name: 'Result' });
  // The probe page has 24 fields, every rule and tick edge drawn as a JBIG2 picture (blank pictures would give none).
  await expect(result.getByText(/Made (2\d|3\d) fillable field\(s\)/)).toBeVisible({ timeout: 60_000 });
});

test('Redact: the number is gone from the file and the proof says so', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  await openTool(page, 'Redact');
  await page.getByLabel('PDF file').setInputFiles(pdf('record.pdf', await secrets()));
  await page.getByLabel('Social Security numbers').check();
  await page.getByRole('button', { name: 'Redact', exact: true }).click();
  const result = page.getByRole('region', { name: 'Result' });
  await expect(result.getByText(/Removed 1 match\(es\) and checked the result is clean/)).toBeVisible({ timeout: 90_000 });
  await expect(result.getByLabel('failed')).toHaveCount(0);
  const file = await saveDownload(page, 'record.redacted.pdf', tmp(testInfo));
  const raw = await allContent(await readFile(file));
  expect(raw).not.toContain('6789');
  expect(raw).not.toContain('Social Security number: 123');
  expect(raw).toContain('Shipping');
});

test('Redact: asks for a target instead of doing nothing', async ({ page }) => {
  await openTool(page, 'Redact');
  await page.getByLabel('PDF file').setInputFiles(pdf('record.pdf', await secrets()));
  await page.getByRole('button', { name: 'Redact', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Pick something to remove');
});

test('Batch: three files, one bad, the run finishes and says which', async ({ page }, testInfo) => {
  test.setTimeout(150_000);
  await openTool(page, 'Batch');
  await page.getByLabel('Make searchable').uncheck();
  await page.getByLabel('PDF files').setInputFiles([
    pdf('a-notes.pdf', await makeTextPdf()),
    { name: 'b-broken.pdf', mimeType: 'application/pdf', buffer: Buffer.from('this is not a pdf') },
    pdf('c-book.pdf', await chapters(2)),
  ]);
  await page.getByRole('button', { name: 'Run the batch', exact: true }).click();
  const result = page.getByRole('region', { name: 'Result' });
  await expect(result.getByText(/2 of 3 file\(s\) finished cleanly; 1 need a look/)).toBeVisible({ timeout: 120_000 });
  await expect(result.getByRole('cell', { name: 'b-broken.pdf' })).toBeVisible();
  const file = await saveDownload(page, 'batch-results.zip', tmp(testInfo));
  const zip = unzipSync(new Uint8Array(await readFile(file)));
  const names = Object.keys(zip);
  expect(names).toContain('summary.csv');
  expect(names).toContain('a-notes/provenance.json');
  expect(names).toContain('b-broken/provenance.json');
  expect(names).toContain('a-notes/a-notes.txt');
  const prov = JSON.parse(Buffer.from(zip['a-notes/provenance.json']).toString('utf8'));
  expect(prov.source.sha256).toMatch(/^[0-9a-f]{64}$/);
  expect(Buffer.from(zip['summary.csv']).toString('utf8')).toContain('b-broken.pdf,error');
});

test('a tool can be cancelled and leaves nothing behind', async ({ page }) => {
  test.setTimeout(90_000);
  await openTool(page, 'Make searchable');
  await page.getByLabel('PDF file').setInputFiles(pdf('scan.pdf', await makeScanPdf()));
  await page.getByRole('button', { name: 'Make searchable', exact: true }).click();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('alert')).toContainText('Cancelled');
  await expect(page.getByRole('region', { name: 'Result' })).toHaveCount(0);
});
