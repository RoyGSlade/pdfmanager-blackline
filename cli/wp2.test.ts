// @vitest-environment node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { makeScanPdf } from '../src/engine/doc/testFixtures';

// each test starts node processes; under a full parallel run they can take a while
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const bin = path.resolve(__dirname, 'bin.mjs');
let dir: string;
let manual: string;
let scan: string;

function cli(...args: string[]) {
  return spawnSync('node', [bin, ...args], { encoding: 'utf8', timeout: 180_000 });
}

/** Two-column page with a heading, numbered steps, a WARNING, and a repeating running head over two pages. */
async function makeManualPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.TimesRoman);
  const bold = await doc.embedFont(StandardFonts.TimesRomanBold);
  const steps = [
    ['1. Remove the access cover from the housing with a flat tool.'],
    ['a. Loosen the four retaining screws one turn at a time.'],
    ['b. Lift the cover straight up and set it aside carefully.'],
    ['2. Disconnect the power lead from the terminal block.'],
    ['WARNING: Power must be off before the lead is touched.'],
    ['3. Inspect the contacts for wear and replace the plug.'],
  ];
  for (let p = 0; p < 3; p++) {
    const page = doc.addPage([420, 560]);
    page.drawText('FIELD MANUAL 17-71', { x: 130, y: 530, size: 9, font });
    page.drawText(String(p + 1), { x: 205, y: 20, size: 9, font });
    page.drawText(`SECTION ${p + 1}`, { x: 40, y: 480, size: 16, font: bold });
    steps.forEach((s, i) => page.drawText(s[0], { x: 40 + (/^[a-b]\./.test(s[0]) ? 18 : 0), y: 440 - i * 28, size: 10, font }));
  }
  return doc.save();
}

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdfmanager-wp2-'));
  manual = path.join(dir, 'manual.pdf');
  scan = path.join(dir, 'scan.pdf');
  fs.writeFileSync(manual, await makeManualPdf());
  fs.writeFileSync(scan, await makeScanPdf(['It was a bright cold day in April', 'and the clocks were striking thirteen']));
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('pdfmanager layout', { timeout: 30_000 }, () => {
  it('writes a deterministic block manifest', () => {
    const a = cli('layout', manual, '--kind', 'manual');
    const b = cli('layout', manual, '--kind', 'manual');
    expect(a.status).toBe(0);
    expect(a.stdout).toBe(b.stdout);
    const m = JSON.parse(a.stdout);
    expect(m.schema).toBe('pdfmanager.blocks/1');
    expect(m.pageCount).toBe(3);
    expect(m.pages[0].blocks.some((x: { type: string }) => x.type === 'headline')).toBe(true);
    expect(m.pages[0].blocks.every((x: { box: { w: number } }) => x.box.w > 0)).toBe(true);
    expect(a.stdout).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
  });
});

describe('pdfmanager reflow', { timeout: 30_000 }, () => {
  it('keeps steps in order, nests them, keeps the warning and drops the running head and page numbers', () => {
    const r = cli('reflow', manual, '--kind', 'manual');
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain('FIELD MANUAL 17-71');
    expect(r.stdout).toMatch(/^1\. Remove the access cover/m);
    expect(r.stdout).toMatch(/^ {3}- a\. Loosen/m);
    expect(r.stdout).toContain('> **WARNING:**');
    const order = [...r.stdout.matchAll(/^(?:1|2|3)\. /gm)].length;
    expect(order).toBe(9);
  });
  it('writes HTML and a report', () => {
    const out = path.join(dir, 'm.html');
    const report = path.join(dir, 'm.report.json');
    const r = cli('reflow', manual, '--kind', 'manual', '--format', 'html', '--report', report, '--out', out);
    expect(r.status).toBe(0);
    expect(fs.readFileSync(out, 'utf8')).toContain('<aside class="callout warning">');
    const rep = JSON.parse(fs.readFileSync(report, 'utf8'));
    expect(rep.oov.before.tokens).toBeGreaterThan(20);
    expect(rep.stepsFound).toBe(15);
  });
  it('reads a scan through OCR from the page image', () => {
    const r = cli('reflow', scan, '--format', 'txt', '--workers', '1');
    expect(r.status).toBe(0);
    expect(r.stdout.toLowerCase()).toContain('bright cold day');
  });
  it('rejects bad options with exit code 2', () => {
    expect(cli('reflow', manual, '--format', 'pdf').status).toBe(2);
    expect(cli('reflow', manual, '--kind', 'poem').status).toBe(2);
    expect(cli('reflow').status).toBe(2);
  });
});

describe('pdfmanager tts', { timeout: 30_000 }, () => {
  it('writes clean speech text and a lint-free JSON report', () => {
    const t = cli('tts', manual, '--kind', 'manual');
    expect(t.status).toBe(0);
    expect(t.stdout).not.toMatch(/FIELD MANUAL/);
    expect(t.stdout).toContain('Step 1.');
    const j = cli('tts', manual, '--kind', 'manual', '--format', 'json');
    const parsed = JSON.parse(j.stdout);
    expect(parsed.lintIssues).toEqual([]);
    expect(parsed.chunks.length).toBeGreaterThan(0);
  });
});
