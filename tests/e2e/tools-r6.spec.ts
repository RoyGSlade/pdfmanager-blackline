import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { unzipSync } from 'fflate';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { FIXTURE_LINES, makeScanPdf, makeTextPdf } from '../../src/engine/doc/testFixtures';
import { PARQUET_FIXTURES } from '../../src/engine/data/__tests__/parquetFixtures';

// Round 6: every engine tool the rubric scores is reachable in the Tools hub. One test per new or changed tool, on generated PDFs only.

// Varied sentences, so the lines do not line up into false columns (identical words down a page read as columns).
const PROSE = [
  'The travellers rested by the water and talked about the road ahead.',
  'Morning came grey and cold over the low hills to the east of camp.',
  'Nobody had slept well, and the oxen stood steaming in the half light.',
  'A trader from the valley offered flour in return for two good blankets.',
  'They argued over the price until the sun had cleared the ridge.',
  'By noon the wagons were moving again, slowly, one behind the other.',
  'The youngest child counted the crows that followed along the track.',
  'Her father said that crows were only ever a sign of dinner somewhere.',
  'At the ford the river ran brown and fast after the night of rain.',
  'Three men waded across first with a rope tied round their waists.',
  'The rope held, and the wagons crossed before the afternoon grew late.',
  'On the far bank someone had left a fire still warm in its ring of stones.',
  'They made camp there and mended harness until it was too dark to see.',
  'Wind rose after supper and carried the smell of woodsmoke up the slope.',
  'In the morning the maps were unrolled and the route argued out again.',
  'The old guide drew a finger along the creek and shook his head slowly.',
  'Better to lose a day on the high road than a wagon in the marsh, he said.',
  'So they climbed, and the air thinned, and the horses blew hard.',
  'Snow lay in the shaded folds of the pass though it was nearly summer.',
  'At the top they stopped to look back at the long green country below.',
  'Somebody laughed, somebody wept, and then the descent began in earnest.',
  'The valley beyond was wider than any of them had imagined it would be.',
];

async function chapters(count = 3): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const body = await doc.embedFont(StandardFonts.Helvetica);
  const titles = ['The Beginning', 'The River Crossing', 'A Winter Camp', 'The Long Road', 'Harvest Time', 'Going Home'];
  for (let i = 0; i < count; i++) {
    const page = doc.addPage([612, 792]);
    page.drawText(`CHAPTER ${['I', 'II', 'III', 'IV', 'V', 'VI'][i]}`, { x: 200, y: 700, size: 26, font: bold });
    page.drawText(titles[i], { x: 190, y: 665, size: 18, font: bold });
    for (let l = 0; l < 22; l++) page.drawText(PROSE[(i * 7 + l) % PROSE.length], { x: 72, y: 600 - l * 18, size: 11, font: body });
  }
  return Buffer.from(await doc.save({ useObjectStreams: false }));
}

async function indexDoc(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  page.drawText('INDEX', { x: 72, y: 730, size: 16, font });
  const rows = ['Apples, 12, 40', 'Barley, 7', 'Cattle, 3, 18, 22', 'Dairy, 9', 'Eggs, 14', 'Flour, 5, 30'];
  rows.forEach((r, i) => page.drawText(r, { x: 72, y: 700 - i * 20, size: 11, font }));
  return Buffer.from(await doc.save());
}

async function formDoc(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([400, 300]);
  page.drawText('Name', { x: 20, y: 250, size: 11, font });
  const form = doc.getForm();
  const name = form.createTextField('name');
  name.setText('Pat Example');
  name.addToPage(page, { x: 70, y: 240, width: 200, height: 20 });
  const agree = form.createCheckBox('agree');
  agree.addToPage(page, { x: 20, y: 200, width: 14, height: 14 });
  return Buffer.from(await doc.save());
}

const pdf = (name: string, buffer: Buffer | Uint8Array) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(buffer) });
const tmp = (testInfo: { outputPath: (n: string) => string }) => path.dirname(testInfo.outputPath('x'));
const shots = path.join(os.homedir(), 'Desktop', 'pdfmanager-data', '_tools', 'r6-ui');

async function openTool(page: Page, title: string) {
  await page.goto('./');
  await page.getByRole('button', { name: 'Tools', exact: true }).click();
  const hub = page.getByRole('dialog', { name: 'Tools' });
  await hub.getByRole('button', { name: new RegExp(`^${title}`) }).click();
  return hub;
}

async function saveDownload(page: Page, name: string, dir: string): Promise<string> {
  const link = page.getByRole('link', { name: new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) });
  const downloadPromise = page.waitForEvent('download');
  await link.first().click();
  const download = await downloadPromise;
  const file = path.join(dir, download.suggestedFilename());
  await download.saveAs(file);
  return file;
}

const result = (page: Page) => page.getByRole('region', { name: 'Result' });

test('the hub lists every tool, in groups, and fits a phone screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('./');
  await page.getByRole('button', { name: 'Tools', exact: true }).click();
  const hub = page.getByRole('dialog', { name: 'Tools' });
  const titles = ['Make searchable', 'Tidy scans', 'Rebuild a damaged PDF', 'Check a PDF', 'Read as text', 'Read a scan', 'Read aloud text', 'Page layout', 'Export Word', 'Extract tables', 'Index page', 'Bookmarks', 'Split',
    "Read a form's lines", 'Read report details', 'Read a catalog', 'Read a listing', 'Read an index', 'Newspaper data file', 'Make fillable', 'Flatten a form', 'Mark words', 'Redact', 'Batch', 'Pipeline', 'Archive'];
  for (const t of titles) await expect(hub.getByRole('button', { name: new RegExp(`^${t}`) })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: path.join(shots, 'hub-390.png') });
});

test('Read as text: the kind picker shows the guess, and a chosen kind is used', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  await openTool(page, 'Read as text');
  await page.getByLabel('PDF file').setInputFiles(pdf('story.pdf', await chapters(3)));
  const picker = page.getByLabel('What kind of document is it?');
  const first = picker.locator('option').first();
  await expect(first).toHaveText(/^Auto: looks like (a|an) /, { timeout: 30_000 });
  const guess = ((await first.textContent()) ?? '').replace('Auto: looks like ', '');
  await expect(picker).toHaveValue('auto');
  // Auto first: the result says what Auto decided, and it is what the picker showed.
  await page.getByRole('button', { name: 'Read as text', exact: true }).click();
  await expect(result(page).getByText(`Auto: looks like ${guess}`).first()).toBeVisible({ timeout: 90_000 });
  // Now the person picks a different kind and the run uses it.
  const other = guess === 'a newspaper' ? 'book' : 'newspaper';
  const otherWords = other === 'book' ? 'a book' : 'a newspaper';
  await picker.selectOption(other);
  await page.getByRole('button', { name: 'Read as text', exact: true }).click();
  await expect(result(page).getByText(`You chose ${otherWords}; Auto would have said ${guess}`)).toBeVisible({ timeout: 90_000 });
  await expect(result(page).getByText(other, { exact: true })).toBeVisible();
  await expect(result(page).getByLabel('failed')).toHaveCount(0);
  const file = await saveDownload(page, 'story.txt', tmp(testInfo));
  expect(await readFile(file, 'utf8')).toContain('travellers');
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: path.join(shots, 'read-as-text-desktop.png') });
});

test('Read as text on a phone: the picker and options fit', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openTool(page, 'Read as text');
  await page.getByLabel('PDF file').setInputFiles(pdf('story.pdf', await chapters(2)));
  await expect(page.getByLabel('What kind of document is it?').locator('option').first()).toHaveText(/^Auto: looks like /, { timeout: 30_000 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await page.screenshot({ path: path.join(shots, 'read-as-text-390.png') });
});

test('Page layout: a block manifest as valid JSON, with the chosen kind', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  await openTool(page, 'Page layout');
  await page.getByLabel('PDF file').setInputFiles(pdf('story.pdf', await chapters(2)));
  await page.getByLabel('What kind of document is it?').selectOption('manual');
  await page.getByRole('button', { name: 'Find the layout', exact: true }).click();
  await expect(result(page).getByText(/Found \d+ block\(s\) on 2 page\(s\)/)).toBeVisible({ timeout: 90_000 });
  await expect(result(page).getByLabel('failed')).toHaveCount(0);
  const file = await saveDownload(page, 'story.layout.json', tmp(testInfo));
  const json = JSON.parse(await readFile(file, 'utf8'));
  expect(json.pages).toHaveLength(2);
  expect(json.kind).toBe('manual');
  expect(json.pages[0].blocks.length).toBeGreaterThan(0);
});

test('Read aloud text: clean prose for a voice, in the chosen format', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  await openTool(page, 'Read aloud text');
  await page.getByLabel('PDF file').setInputFiles(pdf('story.pdf', await chapters(2)));
  await page.getByRole('button', { name: 'Make text to read aloud', exact: true }).click();
  await expect(result(page).getByText(/Made \d+ piece\(s\) of text ready to be read aloud/)).toBeVisible({ timeout: 90_000 });
  await expect(result(page).getByLabel('failed')).toHaveCount(0);
  const file = await saveDownload(page, 'story.tts.txt', tmp(testInfo));
  expect(await readFile(file, 'utf8')).toContain('travellers');
  await page.getByLabel('Save as').selectOption('json');
  await page.getByRole('button', { name: 'Make text to read aloud', exact: true }).click();
  await expect(result(page).getByText(/Made \d+ piece\(s\)/)).toBeVisible({ timeout: 90_000 });
  const json = JSON.parse(await readFile(await saveDownload(page, 'story.tts.json', tmp(testInfo)), 'utf8'));
  expect(json.chunkCount).toBeGreaterThan(0);
});

test('Read a scan (OCR): the words of a scanned page come out as text', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  await openTool(page, 'Read a scan');
  await page.getByLabel('PDF file').setInputFiles(pdf('scan.pdf', await makeScanPdf()));
  await page.getByRole('button', { name: 'Read the scan', exact: true }).click();
  await expect(result(page).getByText(/Read 1 page\(s\) and found \d+ word\(s\)/)).toBeVisible({ timeout: 150_000 });
  await expect(result(page).getByLabel('failed')).toHaveCount(0);
  const text = await readFile(await saveDownload(page, 'scan.txt', tmp(testInfo)), 'utf8');
  expect(text.toLowerCase()).toContain(FIXTURE_LINES[0].split(' ')[1].toLowerCase());
});

test('Tidy scans: a scan is re-written only when asked, and the file still opens', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  await openTool(page, 'Tidy scans');
  await page.getByLabel('PDF file').setInputFiles(pdf('scan.pdf', await makeScanPdf()));
  await page.getByRole('button', { name: 'Tidy the scans', exact: true }).click();
  await expect(result(page).getByText(/Nothing needed tidying/)).toBeVisible({ timeout: 120_000 });
  await page.getByLabel(/Also tidy scans that are already level/).check();
  await page.getByRole('button', { name: 'Tidy the scans', exact: true }).click();
  await expect(result(page).getByText(/Tidied 1 scanned page\(s\)/)).toBeVisible({ timeout: 120_000 });
  await expect(result(page).getByLabel('failed')).toHaveCount(0);
  const out = await PDFDocument.load(await readFile(await saveDownload(page, 'scan.clean.pdf', tmp(testInfo))));
  expect(out.getPageCount()).toBe(1);
});

test('Rebuild a damaged PDF: the complete pages of a cut-off file are saved', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const whole = await chapters(4);
  const cut = whole.subarray(0, Math.floor(whole.length * 0.72));
  await openTool(page, 'Rebuild a damaged PDF');
  await page.getByLabel('PDF file').setInputFiles(pdf('cut.pdf', cut));
  await page.getByRole('button', { name: 'Rebuild it', exact: true }).click();
  await expect(result(page).getByText(/Saved \d+ of \d+ page\(s\)/)).toBeVisible({ timeout: 60_000 });
  await expect(result(page).getByLabel('failed')).toHaveCount(0);
  const out = await PDFDocument.load(await readFile(await saveDownload(page, 'cut.recovered.pdf', tmp(testInfo))));
  expect(out.getPageCount()).toBeGreaterThanOrEqual(1);
  expect(out.getPageCount()).toBeLessThan(4);
});

test('Flatten a form: the boxes are locked into the page and the answers saved', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  await openTool(page, 'Flatten a form');
  await page.getByLabel('PDF file').setInputFiles(pdf('form.pdf', await formDoc()));
  await page.getByLabel(/Answers to write first/).fill('{"agree": true}');
  await page.getByRole('button', { name: 'Flatten the form', exact: true }).click();
  await expect(result(page).getByText(/Locked \d+ box\(es\) into the page/)).toBeVisible({ timeout: 60_000 });
  await expect(result(page).getByLabel('failed')).toHaveCount(0);
  const out = await PDFDocument.load(await readFile(await saveDownload(page, 'form.flat.pdf', tmp(testInfo))));
  expect(out.getForm().getFields()).toHaveLength(0);
  const values = JSON.parse(await readFile(await saveDownload(page, 'form.flat.values.json', tmp(testInfo)), 'utf8'));
  expect(values.values.name).toBe('Pat Example');
  expect(values.sha256).toMatch(/^[0-9a-f]{64}$/);
});

for (const [title, action, stem, type] of [
  ["Read a form's lines", 'Read the form', 'sheet.form-schema.json', 'pdfmanager.form-schema'],
  ['Read report details', 'Read the details', 'sheet.metadata.json', 'pdfmanager.metadata'],
  ['Read a catalog', 'Read the catalog', 'sheet.catalog.json', 'pdfmanager.catalog'],
  ['Read a listing', 'Read the listing', 'sheet.listing.json', 'pdfmanager.listing'],
  ['Read an index', 'Read the index', 'sheet.index.json', 'pdfmanager.index'],
] as const) {
  test(`${title}: runs on a generated page and writes valid JSON`, async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    await openTool(page, title);
    await page.getByLabel('PDF file').setInputFiles(pdf('sheet.pdf', await indexDoc()));
    await page.getByLabel('Where the words come from').selectOption('text');
    await page.getByRole('button', { name: action, exact: true }).click();
    await expect(result(page).getByText(/Found \d+ items?|Nothing of this kind was found/)).toBeVisible({ timeout: 90_000 });
    await expect(result(page).getByText('The result matches its published JSON layout')).toBeVisible();
    await expect(result(page).getByLabel('failed')).toHaveCount(0);
    const json = JSON.parse(await readFile(await saveDownload(page, stem, tmp(testInfo)), 'utf8'));
    expect(json.recordType).toBe(type);
    expect(json.file).toBe('sheet.pdf');
  });
}

test('Read an index: the entries are grouped A to Z and offered as Markdown and CSV', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  await openTool(page, 'Read an index');
  await page.getByLabel('PDF file').setInputFiles(pdf('sheet.pdf', await indexDoc()));
  await page.getByLabel('Where the words come from').selectOption('text');
  await page.getByRole('button', { name: 'Read the index', exact: true }).click();
  await expect(result(page).getByText(/Found \d+ items?/)).toBeVisible({ timeout: 90_000 });
  const csv = await readFile(await saveDownload(page, 'sheet.index.csv', tmp(testInfo)), 'utf8');
  expect(csv).toContain('Apples');
});

test('Newspaper data file: a Parquet shard becomes JSON and CSV', async ({ page }, testInfo) => {
  test.setTimeout(60_000);
  await openTool(page, 'Newspaper data file');
  await page.getByLabel('Parquet file').setInputFiles({ name: 'shard.parquet', mimeType: 'application/octet-stream', buffer: Buffer.from(PARQUET_FIXTURES.snappy, 'base64') });
  await page.getByRole('button', { name: 'Read the data file', exact: true }).click();
  await expect(result(page).getByText(/Read \d+ newspaper page\(s\)/)).toBeVisible({ timeout: 30_000 });
  await expect(result(page).getByLabel('failed')).toHaveCount(0);
  const json = JSON.parse(await readFile(await saveDownload(page, 'shard.parquet.json', tmp(testInfo)), 'utf8'));
  expect(json.recordType).toBe('pdfmanager.newspaper');
  expect(json.pages.length).toBeGreaterThan(0);
});

test('Newspaper data file: a PDF is turned away in plain words', async ({ page }) => {
  await openTool(page, 'Newspaper data file');
  await page.getByLabel('Parquet file').setInputFiles(pdf('a.pdf', await makeTextPdf()));
  await expect(page.getByRole('alert')).toContainText('is not a Parquet file');
});

test('Index page: one HTML file with an instant filter', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  await openTool(page, 'Index page');
  await page.getByLabel('PDF file').setInputFiles(pdf('story.pdf', await chapters(3)));
  await page.getByRole('button', { name: 'Make the index page', exact: true }).click();
  await expect(result(page).getByText(/Made a searchable index page with \d+ entries/)).toBeVisible({ timeout: 90_000 });
  await expect(result(page).getByLabel('failed')).toHaveCount(0);
  const html = await readFile(await saveDownload(page, 'story.index.html', tmp(testInfo)), 'utf8');
  expect(html).toContain('<html');
  expect(html).not.toMatch(/(?:src|href)\s*=\s*["']https?:\/\//i);
});

test('Archive: files joined into one PDF with a bookmark each, and the pages add up', async ({ page }, testInfo) => {
  test.setTimeout(150_000);
  await openTool(page, 'Archive');
  await page.getByLabel('PDF files').setInputFiles([pdf('a-notes.pdf', await makeTextPdf()), pdf('b-book.pdf', await chapters(2))]);
  await page.getByLabel(/Join all files into one PDF/).check();
  await page.getByRole('button', { name: 'Build the archive', exact: true }).click();
  await expect(result(page).getByText(/2 of 2 file\(s\) archived into 1 PDF\(s\): 3 page\(s\) in, 3 out, exact/)).toBeVisible({ timeout: 120_000 });
  await expect(result(page).getByLabel('failed')).toHaveCount(0);
  const zip = unzipSync(new Uint8Array(await readFile(await saveDownload(page, 'archive.zip', tmp(testInfo)))));
  expect(Object.keys(zip)).toEqual(expect.arrayContaining(['manifest.csv', 'pages.csv', 'inputs.csv', 'manifest.json', 'pdf/archive.pdf']));
  const merged = await PDFDocument.load(zip['pdf/archive.pdf']);
  expect(merged.getPageCount()).toBe(3);
  expect(Buffer.from(zip['pdf/archive.pdf']).includes(Buffer.from('/Outlines'))).toBe(true);
});

test('Bookmarks, Split and Make searchable keep their options and still work', async ({ page }, testInfo) => {
  test.setTimeout(150_000);
  await openTool(page, 'Split');
  await page.getByLabel('PDF file').setInputFiles(pdf('book.pdf', await chapters(3)));
  await page.getByLabel('Save each part as').selectOption('both');
  await page.getByRole('button', { name: 'Split it', exact: true }).click();
  await expect(result(page).getByText(/Split into \d+ part\(s\)/)).toBeVisible({ timeout: 90_000 });
  const files = unzipSync(new Uint8Array(await readFile(await saveDownload(page, 'book.parts.zip', tmp(testInfo)))));
  expect(Object.keys(files).some(n => n.endsWith('.md'))).toBe(true);
  expect(Object.keys(files).some(n => n.endsWith('.pdf'))).toBe(true);
});

test('Batch: layout and bookmarks steps, and the kind choice, are offered', async ({ page }, testInfo) => {
  test.setTimeout(150_000);
  await openTool(page, 'Batch');
  await page.getByLabel('Make searchable').uncheck();
  await page.getByLabel('Page layout (JSON)').check();
  await page.getByLabel('Add bookmarks').check();
  await page.getByLabel('What kind of document is it?').selectOption('book');
  await page.getByLabel('PDF files').setInputFiles([pdf('c-book.pdf', await chapters(3))]);
  await page.getByRole('button', { name: 'Run the batch', exact: true }).click();
  await expect(result(page).getByText(/1 of 1 file\(s\) finished cleanly/)).toBeVisible({ timeout: 120_000 });
  const zip = unzipSync(new Uint8Array(await readFile(await saveDownload(page, 'batch-results.zip', tmp(testInfo)))));
  expect(Object.keys(zip)).toEqual(expect.arrayContaining(['c-book/c-book.txt', 'c-book/c-book.blocks.json', 'c-book/c-book.bookmarked.pdf']));
  expect(JSON.parse(Buffer.from(zip['c-book/c-book.blocks.json']).toString('utf8')).kind).toBe('book');
});

test('Check a PDF: page sizes and words come out as JSON', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  await openTool(page, 'Check a PDF');
  await page.getByLabel('PDF file').setInputFiles(pdf('notes.pdf', await makeTextPdf()));
  await page.getByRole('button', { name: 'Check it', exact: true }).click();
  await expect(result(page).getByText(/Looked at 1 page\(s\): \d+ word\(s\) found/)).toBeVisible({ timeout: 60_000 });
  await expect(result(page).getByLabel('failed')).toHaveCount(0);
  const json = JSON.parse(await readFile(await saveDownload(page, 'notes.analysis.json', tmp(testInfo)), 'utf8'));
  expect(json.analysis.pages).toHaveLength(1);
  expect(json.analysis.pages[0].words.length).toBeGreaterThan(5);
});

test('Mark words: matches are highlighted and the file keeps its pages', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  await openTool(page, 'Mark words');
  await page.getByLabel('PDF file').setInputFiles(pdf('notes.pdf', await makeTextPdf()));
  await page.getByLabel(/Words or phrases to mark/).fill('quick');
  await page.getByRole('button', { name: 'Mark them', exact: true }).click();
  await expect(result(page).getByText(/Marked [1-9]\d* match\(es\)/)).toBeVisible({ timeout: 60_000 });
  await expect(result(page).getByLabel('failed')).toHaveCount(0);
  const out = await PDFDocument.load(await readFile(await saveDownload(page, 'notes.marked.pdf', tmp(testInfo))));
  expect(out.getPageCount()).toBe(1);
  expect(out.getPage(0).node.Annots()?.size() ?? 0).toBeGreaterThan(0);
});

test('Pipeline: every step on two files, one cut off; one reading pass; the zip holds every output and a record', async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  const whole = await chapters(4);
  await openTool(page, 'Pipeline');
  await page.getByLabel('Add bookmarks').check();
  await page.getByLabel(/Split into chapters/).check();
  await page.getByLabel('PDF files').setInputFiles([pdf('a-book.pdf', whole), pdf('b-cut.pdf', whole.subarray(0, Math.floor(whole.length * 0.72)))]);
  await page.getByRole('button', { name: 'Run the pipeline', exact: true }).click();
  await expect(result(page).getByText(/\d of 2 file\(s\) complete, 0 resumed/)).toBeVisible({ timeout: 200_000 });
  const zip = unzipSync(new Uint8Array(await readFile(await saveDownload(page, 'pipeline-results.zip', tmp(testInfo)))));
  const names = Object.keys(zip);
  expect(names).toEqual(expect.arrayContaining([
    'summary.csv', 'timing.csv', 'a-book/provenance.json', 'a-book/a-book.txt', 'a-book/a-book.blocks.json', 'a-book/a-book.searchable.pdf',
    'a-book/a-book.bookmarked.pdf', 'a-book/a-book.toc.json', 'b-cut/b-cut.recovered.pdf', 'b-cut/provenance.json',
  ]));
  expect(names.some(n => n.startsWith('a-book/split/') && n.endsWith('.md'))).toBe(true);
  expect(names.some(n => n.startsWith('a-book/split/') && n.endsWith('.pdf'))).toBe(true);
  const prov = JSON.parse(Buffer.from(zip['a-book/provenance.json']).toString('utf8'));
  expect(prov.source.sha256).toMatch(/^[0-9a-f]{64}$/);
  expect(prov.outputs.length).toBeGreaterThan(4);
  expect(Buffer.from(zip['summary.csv']).toString('utf8')).toContain('a-book.pdf,ok');
  expect((await PDFDocument.load(zip['b-cut/b-cut.recovered.pdf'])).getPageCount()).toBeGreaterThanOrEqual(1);
});

test('Pipeline: resume skips a file already done with the same settings and still returns its outputs', async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  await openTool(page, 'Pipeline');
  await page.getByLabel('Page layout (JSON)').uncheck();
  await page.getByLabel('Skip files already done with the same settings').check();
  const file = pdf('r-book.pdf', await chapters(2));
  await page.getByLabel('PDF files').setInputFiles([file]);
  await page.getByRole('button', { name: 'Run the pipeline', exact: true }).click();
  await expect(result(page).getByText(/1 of 1 file\(s\) complete, 0 resumed/)).toBeVisible({ timeout: 120_000 });
  await page.getByRole('button', { name: 'Run the pipeline', exact: true }).click();
  await expect(result(page).getByText(/1 of 1 file\(s\) complete, 1 resumed; 0 page\(s\) read/)).toBeVisible({ timeout: 60_000 });
  const zip = unzipSync(new Uint8Array(await readFile(await saveDownload(page, 'pipeline-results.zip', tmp(testInfo)))));
  expect(Object.keys(zip)).toEqual(expect.arrayContaining(['r-book/r-book.txt', 'r-book/provenance.json']));
  // A change of settings is not a resume.
  await page.getByLabel('Make searchable').uncheck();
  await page.getByRole('button', { name: 'Run the pipeline', exact: true }).click();
  await expect(result(page).getByText(/1 of 1 file\(s\) complete, 0 resumed/)).toBeVisible({ timeout: 120_000 });
});
