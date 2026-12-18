// @vitest-environment node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { makeScanPdf, makeTextPdf } from '../src/engine/doc/testFixtures';
import { makeSearchable } from '../src/engine/searchable';

const bin = path.resolve(__dirname, 'bin.mjs');
let dir: string;
const cli = (...args: string[]) => spawnSync('node', [bin, ...args], { encoding: 'utf8', timeout: 170_000 });
const csvRows = (file: string) => fs.readFileSync(file, 'utf8').trim().split('\n').map(l => l.split(','));

async function cutFile(pages: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([200, 200]).drawText(`Page ${i}`, { x: 10, y: 100 });
  const full = await doc.save({ useObjectStreams: false });
  return full.slice(0, Math.floor(full.length * 0.7));
}

beforeAll(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdfmanager-wp6-')); });
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('WP6 pipeline', () => {
  it('chains steps, isolates a bad file, writes provenance and a deterministic summary, and resumes', async () => {
    const input = path.join(dir, 'in');
    fs.mkdirSync(input);
    fs.writeFileSync(path.join(input, 'a-scan.pdf'), await makeScanPdf());
    fs.writeFileSync(path.join(input, 'b-text.pdf'), await makeTextPdf());
    fs.writeFileSync(path.join(input, 'c-garbage.pdf'), Buffer.from('this is not a pdf at all'));
    fs.writeFileSync(path.join(input, 'd-cut.pdf'), await cutFile(6));
    const out1 = path.join(dir, 'out1');
    const r = cli('pipeline', input, '--out', out1, '--workers', '1');
    expect(r.status).toBe(1); // the garbage file is an error, the run still finished
    const rows = csvRows(path.join(out1, 'summary.csv'));
    expect(rows.length).toBe(5);
    const byFile = Object.fromEntries(rows.slice(1).map(c => [c[0], c]));
    expect(byFile['a-scan.pdf'][1]).toBe('ok');
    expect(byFile['b-text.pdf'][1]).toBe('ok');
    expect(byFile['c-garbage.pdf'][1]).toBe('error');
    expect(['ok', 'partial']).toContain(byFile['d-cut.pdf'][1]);
    expect(byFile['d-cut.pdf'][11]).toBe('true'); // recovered

    const scanDir = path.join(out1, 'a-scan');
    expect(fs.existsSync(path.join(scanDir, 'a-scan.searchable.pdf'))).toBe(true);
    expect(fs.readFileSync(path.join(scanDir, 'a-scan.txt'), 'utf8').toLowerCase()).toContain('quick brown fox');
    const blocks = JSON.parse(fs.readFileSync(path.join(scanDir, 'a-scan.blocks.json'), 'utf8'));
    expect(blocks.pageCount).toBe(1);
    const prov = JSON.parse(fs.readFileSync(path.join(scanDir, 'provenance.json'), 'utf8'));
    expect(prov.source.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(prov.tool.version).toBeTruthy();
    expect(prov.settings.steps).toEqual(['recover', 'searchable', 'text', 'layout']);
    expect(prov.outputs.length).toBe(3);
    // The searchable PDF keeps every page.
    expect((await PDFDocument.load(fs.readFileSync(path.join(scanDir, 'a-scan.searchable.pdf')))).getPageCount()).toBe(1);

    // Deterministic: a second run writes byte-identical summary and outputs.
    const out2 = path.join(dir, 'out2');
    cli('pipeline', input, '--out', out2, '--workers', '1');
    expect(fs.readFileSync(path.join(out2, 'summary.csv'), 'utf8')).toBe(fs.readFileSync(path.join(out1, 'summary.csv'), 'utf8'));
    expect(fs.readFileSync(path.join(out2, 'a-scan', 'a-scan.searchable.pdf')).equals(fs.readFileSync(path.join(scanDir, 'a-scan.searchable.pdf')))).toBe(true);
    expect(fs.readFileSync(path.join(out2, 'a-scan', 'provenance.json'), 'utf8')).toBe(fs.readFileSync(path.join(scanDir, 'provenance.json'), 'utf8'));

    // Resume: finished files are skipped, the bad one is tried again.
    const again = cli('pipeline', input, '--out', out1, '--workers', '1', '--resume');
    expect(again.stdout).toMatch(/2 resumed|3 resumed/);
    expect(JSON.parse(fs.readFileSync(path.join(out1, 'run-log.json'), 'utf8')).resumed).toBeGreaterThanOrEqual(2);
    // Changing a setting invalidates the resume.
    const changed = cli('pipeline', input, '--out', out1, '--workers', '1', '--resume', '--steps', 'recover,text');
    expect(changed.stdout).toMatch(/0 resumed/);
  }, 175_000);

  it('without the recover step a cut file is an error; usage errors exit 2', async () => {
    const input = path.join(dir, 'in2');
    fs.mkdirSync(input);
    fs.writeFileSync(path.join(input, 'cut.pdf'), await cutFile(4));
    const r = cli('pipeline', input, '--out', path.join(dir, 'out3'), '--steps', 'text');
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/damaged/);
    expect(cli('pipeline', input).status).toBe(2);
    expect(cli('pipeline', input, '--out', path.join(dir, 'o'), '--steps', 'nope').status).toBe(2);
  }, 60_000);

  it('a page over the time budget is recorded, not fatal', async () => {
    const input = path.join(dir, 'in3');
    fs.mkdirSync(input);
    fs.writeFileSync(path.join(input, 'scan.pdf'), await makeScanPdf());
    const out = path.join(dir, 'out4');
    const r = cli('pipeline', input, '--out', out, '--workers', '1', '--page-budget', '0.05', '--steps', 'searchable,text');
    expect(r.status).toBe(1);
    const row = csvRows(path.join(out, 'summary.csv'))[1];
    expect(row[1]).toBe('partial');
    expect(row[8]).toBe('1'); // pages_timed_out
    expect(fs.existsSync(path.join(out, 'scan', 'scan.searchable.pdf'))).toBe(true);
  }, 90_000);
});

describe('WP6 archive', () => {
  it('merges and splits with an exact manifest', async () => {
    const input = path.join(dir, 'arch');
    fs.mkdirSync(input);
    const multi = await PDFDocument.create();
    for (let i = 0; i < 5; i++) multi.addPage([300, 300]).drawText(`Index entry number ${i} alpha beta gamma`, { x: 10, y: 150, size: 12 });
    fs.writeFileSync(path.join(input, 'one.pdf'), await multi.save());
    fs.writeFileSync(path.join(input, 'two.pdf'), await makeTextPdf());
    fs.writeFileSync(path.join(input, 'three-scan.pdf'), await makeScanPdf());
    fs.writeFileSync(path.join(input, 'zz-garbage.pdf'), Buffer.from('nope'));
    const out = path.join(dir, 'arch-out');
    const r = cli('archive', input, '--out', out, '--merge', '--name', 'all', '--split-every', '4', '--workers', '1');
    expect(r.status).toBe(1); // the garbage file is listed as a problem
    expect(r.stdout).toMatch(/3 of 4 input\(s\) archived into \d+ PDF\(s\); 7 page\(s\) in, 7 page\(s\) out: exact/);
    const manifest = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
    expect(manifest.totals.inputPages).toBe(7);
    expect(manifest.totals.outputPages).toBe(7);
    expect(manifest.check.pagesAddUp).toBe(true);
    expect(manifest.inputs.find((i: { file: string }) => i.file === 'zz-garbage.pdf').status).toBe('error');
    const parts = fs.readdirSync(path.join(out, 'pdf')).sort();
    expect(parts).toEqual(['all.part01.pdf', 'all.part02.pdf']);
    let sum = 0;
    for (const p of parts) sum += (await PDFDocument.load(fs.readFileSync(path.join(out, 'pdf', p)))).getPageCount();
    expect(sum).toBe(7);
    // every input page has one row
    const pages = csvRows(path.join(out, 'pages.csv')).slice(1);
    expect(pages.length).toBe(7);
    expect(pages.filter(p => p[0] === 'three-scan.pdf')[0][4]).toBe('ocr');
    // deterministic
    const out2 = path.join(dir, 'arch-out2');
    cli('archive', input, '--out', out2, '--merge', '--name', 'all', '--split-every', '4', '--workers', '1');
    expect(fs.readFileSync(path.join(out2, 'manifest.csv'), 'utf8')).toBe(fs.readFileSync(path.join(out, 'manifest.csv'), 'utf8'));
  }, 175_000);

  it('batch writes summary.csv and resumes', async () => {
    const input = path.join(dir, 'b');
    fs.mkdirSync(input);
    fs.writeFileSync(path.join(input, 'x.pdf'), await makeTextPdf());
    const out = path.join(dir, 'b-out');
    expect(cli('batch', 'analyze', input, '--out', out, '--ocr', 'off').status).toBe(0);
    expect(csvRows(path.join(out, 'summary.csv'))[1][2]).toBe('ok');
    const again = cli('batch', 'analyze', input, '--out', out, '--ocr', 'off', '--resume');
    expect(again.status).toBe(0);
    expect(again.stderr).toMatch(/already done/);
  }, 60_000);

  it('reads pages in threads with the same result as one reader (any --workers)', async () => {
    const input = path.join(dir, 'in-multi');
    fs.mkdirSync(input);
    const one = await PDFDocument.load(await makeScanPdf(['The quick brown fox', 'jumps over the lazy dog']));
    const two = await PDFDocument.load(await makeScanPdf(['Second page of the file', 'has other words here']));
    const merged = await PDFDocument.create();
    for (const [d, i] of [[one, 0], [two, 0], [one, 0], [two, 0]] as const) merged.addPage((await merged.copyPages(d, [i]))[0]);
    fs.writeFileSync(path.join(input, 'multi.pdf'), await merged.save({ useObjectStreams: false }));
    const a = path.join(dir, 'multi-w1'), b = path.join(dir, 'multi-w4');
    expect(cli('pipeline', input, '--out', a, '--workers', '1').status).toBe(0);
    expect(cli('pipeline', input, '--out', b, '--workers', '4').status).toBe(0);
    const txt = (o: string) => fs.readFileSync(path.join(o, 'multi', 'multi.txt'), 'utf8');
    expect(txt(a)).toBe(txt(b));
    expect(txt(b).toLowerCase()).toContain('second page');
    const blocks = (o: string) => fs.readFileSync(path.join(o, 'multi', 'multi.blocks.json'), 'utf8');
    expect(blocks(a)).toBe(blocks(b));
  }, 170_000);
});

describe('pipeline keeps a PDF\'s own text layer', () => {
  const LAYER = 'archive layer sentinel alpha bravo charlie delta echo foxtrot golf hotel india'.split(' ');
  async function layeredAndPlain(): Promise<Uint8Array> {
    // page 1: a scan whose hidden layer says something else than the picture; page 2: the same kind of scan with no layer
    const scan = await makeScanPdf();
    const layered = (await makeSearchable(scan, [{ pageNumber: 1, words: LAYER.map((text, i) => ({ text, box: { x: 10 + i * 20, y: 20, w: 18, h: 8 }, confidence: 100, baseline: 27, source: 'textLayer' as const })) }])).bytes;
    const out = await PDFDocument.create();
    const a = await PDFDocument.load(layered);
    const b = await PDFDocument.load(scan);
    out.addPage((await out.copyPages(a, [0]))[0]);
    out.addPage((await out.copyPages(b, [0]))[0]);
    return out.save();
  }

  it('keeps a usable hidden layer by default, reads only the page without one, and says so', async () => {
    const input = path.join(dir, 'keep-in');
    fs.mkdirSync(input);
    fs.writeFileSync(path.join(input, 'mixed.pdf'), await layeredAndPlain());
    const out = path.join(dir, 'keep-out');
    const r = cli('pipeline', input, '--out', out, '--workers', '1');
    expect(r.status).toBe(0);
    const row = csvRows(path.join(out, 'summary.csv'))[1];
    expect(row[6]).toBe('1'); // pages_ocr: only page 2 was read
    expect(row[7]).toBe('1'); // pages_text_layer: page 1 kept its own text
    expect(r.stdout).toMatch(/kept the text already in the PDF on 1 page\(s\) \(1\); read 1 page\(s\) again \(2\)/);
    expect(r.stdout).not.toMatch(/REPLACED/);
    const txt = fs.readFileSync(path.join(out, 'mixed', 'mixed.txt'), 'utf8').toLowerCase();
    expect(txt).toContain('sentinel'); // the text output reads from the kept layer
    expect(txt).toContain('quick brown fox'); // and from the OCR of the page that had none
    // the searchable PDF still carries the original layer on page 1
    const { extractTextLayerWords } = await import('../src/engine/ocr/textLayer');
    const { nodePlatform } = await import('../src/engine/platform/node');
    const doc = await nodePlatform.loadPdf(new Uint8Array(fs.readFileSync(path.join(out, 'mixed', 'mixed.searchable.pdf'))));
    const p1 = (await extractTextLayerWords(await doc.getPage(1))).map(w => w.text);
    const p2 = (await extractTextLayerWords(await doc.getPage(2))).map(w => w.text.toLowerCase());
    await doc.loadingTask.destroy();
    expect(p1).toEqual(LAYER);
    expect(p2).toContain('fox');
  }, 175_000);

  it('--read-again reads every scanned page and reports the replaced layer', async () => {
    const input = path.join(dir, 'keep-in');
    const out = path.join(dir, 'again-out');
    const r = cli('pipeline', input, '--out', out, '--workers', '1', '--read-again');
    expect(r.status).toBe(0);
    const row = csvRows(path.join(out, 'summary.csv'))[1];
    expect(row[6]).toBe('2');
    expect(r.stdout).toMatch(/REPLACED the existing text layer on 1 page\(s\) \(1\)/);
    expect(fs.readFileSync(path.join(out, 'mixed', 'mixed.txt'), 'utf8').toLowerCase()).not.toContain('sentinel');
  }, 175_000);
});
