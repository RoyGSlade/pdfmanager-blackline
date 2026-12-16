import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { PDFDocument, PDFTextField } from 'pdf-lib';

// The form suite end to end on the generated W-9 sample: fill a box from the
// side panel, save an editable copy, and check the answer is in the file.
test('fills a box from the form panel and keeps it in an editable copy', async ({ page }, testInfo) => {
  await page.goto('./');
  await page.getByRole('button', { name: 'Try Sample PDF' }).click();
  await expect(page.getByRole('button', { name: 'Save a Copy' })).toBeVisible({ timeout: 20_000 });

  await page.getByRole('button', { name: 'Sign', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'Form panel' });
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('tab', { name: /Fields/ })).toHaveAttribute('aria-selected', 'true');

  const box = panel.getByRole('textbox').nth(1);
  await box.fill('Underplain Test Co.');
  await expect(box).toHaveValue('Underplain Test Co.');

  await page.getByRole('button', { name: 'Save a Copy' }).click();
  await page.getByRole('radio', { name: /Editable PDF/ }).click();
  await page.getByRole('button', { name: 'Run Proof Pass' }).click();
  await expect(page.getByText('Proof Pass Verified')).toBeVisible({ timeout: 20_000 });

  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save Clean Copy' }).click();
  const download = await downloadPromise;
  const path = testInfo.outputPath(download.suggestedFilename());
  await download.saveAs(path);

  const saved = await PDFDocument.load(await readFile(path));
  const fields = saved.getForm().getFields();
  expect(fields.length).toBeGreaterThan(0);
  const texts = fields.filter(field => field instanceof PDFTextField).map(field => (field as PDFTextField).getText());
  expect(texts).toContain('Underplain Test Co.');
});

test('rebuilds the sample as a modern form without losing text', async ({ page }) => {
  await page.goto('./');
  await page.getByRole('button', { name: 'Try Sample PDF' }).click();
  await expect(page.getByRole('button', { name: 'Save a Copy' })).toBeVisible({ timeout: 20_000 });

  await page.getByRole('button', { name: 'Modernize form' }).click();
  await expect(page.getByText(/All \d+ lines of the original/)).toBeVisible({ timeout: 30_000 });
});

test('never contacts another host while filling and rebuilding', async ({ page }) => {
  const outside: string[] = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (/^https?:$/.test(url.protocol) && !['127.0.0.1', 'localhost'].includes(url.hostname)) outside.push(request.url());
  });
  await page.goto('./');
  await page.getByRole('button', { name: 'Try Sample PDF' }).click();
  await expect(page.getByRole('button', { name: 'Save a Copy' })).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Sign', exact: true }).click();
  await page.getByRole('complementary', { name: 'Form panel' }).getByRole('tab', { name: /Auto-fill/ }).click();
  await page.getByRole('button', { name: 'Modernize form' }).click();
  await expect(page.getByText(/All \d+ lines of the original/)).toBeVisible({ timeout: 30_000 });
  expect(outside).toEqual([]);
});
