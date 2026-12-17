// @vitest-environment node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { makeScanPdf, makeTextPdf } from '../src/engine/doc/testFixtures';

const bin = path.resolve(__dirname, 'bin.mjs');
let dir: string;
const cli = (...args: string[]) => spawnSync('node', [bin, ...args], { encoding: 'utf8', timeout: 120_000 });

beforeAll(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdfmanager-wp1-')); });
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('WP1 commands', () => {
  it('ocr prints the text of a scan and word boxes as JSON', async () => {
    const scan = path.join(dir, 'scan.pdf');
    fs.writeFileSync(scan, await makeScanPdf());
    const r = cli('ocr', scan, '--workers', '1');
    expect(r.status).toBe(0);
    expect(r.stdout.toLowerCase()).toContain('quick brown fox');
    const j = cli('ocr', scan, '--format', 'words', '--workers', '1');
    expect(j.status).toBe(0);
    const data = JSON.parse(j.stdout);
    expect(data.pages[0].words.length).toBeGreaterThan(10);
    expect(cli('ocr', scan, '--format', 'nope').status).toBe(2);
  }, 120_000);

  it('searchable writes a layer and is deterministic; recover rebuilds a cut file; clean passes a vector page', async () => {
    const scan = path.join(dir, 'scan2.pdf');
    fs.writeFileSync(scan, await makeScanPdf());
    const out1 = path.join(dir, 'a.pdf');
    const out2 = path.join(dir, 'b.pdf');
    expect(cli('searchable', scan, '--out', out1, '--workers', '1').status).toBe(0);
    expect(cli('searchable', scan, '--out', out2, '--workers', '1').status).toBe(0);
    expect(fs.readFileSync(out1).equals(fs.readFileSync(out2))).toBe(true);
    expect(cli('searchable', scan, '--out', scan).status).toBe(2);

    const text = path.join(dir, 'text.pdf');
    const bytes = await makeTextPdf();
    fs.writeFileSync(text, bytes);
    const cleaned = path.join(dir, 'clean.pdf');
    const c = cli('clean', text, '--out', cleaned);
    expect(c.status).toBe(0);
    expect((await PDFDocument.load(fs.readFileSync(cleaned))).getPageCount()).toBe(1);

    // recover: a multi-page file cut off
    const doc = await PDFDocument.create();
    for (let i = 0; i < 5; i++) doc.addPage([200, 200]).drawText(`P${i}`, { x: 10, y: 100 });
    const full = await doc.save({ useObjectStreams: false });
    const cut = path.join(dir, 'cut.pdf');
    fs.writeFileSync(cut, full.slice(0, Math.floor(full.length * 0.7)));
    const rec = path.join(dir, 'rec.pdf');
    const r = cli('recover', cut, '--out', rec);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/\d+ of \d+ page\(s\) recovered/);
    const n = (await PDFDocument.load(fs.readFileSync(rec))).getPageCount();
    expect(n).toBeGreaterThanOrEqual(1);
    expect(cli('recover', path.join(dir, 'missing.pdf'), '--out', rec).status).toBe(1);
  }, 180_000);
});
