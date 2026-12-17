// @vitest-environment node
import { createCanvas } from '@napi-rs/canvas';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PARQUET_FIXTURES } from '../src/engine/data/__tests__/parquetFixtures';
import { SCHEMAS } from '../src/engine/data/outputs';
import { validateJson } from '../src/engine/data/validate';

const bin = path.resolve(__dirname, 'bin.mjs');
let dir: string;
const cli = (...args: string[]) => spawnSync('node', [bin, ...args], { encoding: 'utf8', timeout: 180_000 });

/** A born-digital PDF with text placed at exact x positions: rows of [text, x] pairs from the top. */
async function gridPdf(pages: Array<Array<Array<[string, number]>>>): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const rows of pages) {
    const page = doc.addPage([420, 600]);
    rows.forEach((row, i) => row.forEach(([text, x]) => page.drawText(text, { x, y: 560 - i * 14, size: 9, font })));
  }
  return doc.save();
}

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdfmanager-wp3-'));
  const intro = Array.from({ length: 4 }, () => [['Some ordinary running text on the page before the table starts here.', 50] as [string, number]]);
  fs.writeFileSync(
    path.join(dir, 'table.pdf'),
    await gridPdf([
      [
        ...intro,
        [['Table 1. Rotor planform', 50]],
        [['r/R', 50], ['Twist (deg)', 130], ['Sweep (deg)', 230], ['Area (in)', 320]],
        [['0.13985', 50], ['8.20', 130], ['-1.911', 230], ['3 1/2', 320]],
        [['0.16722', 50], ['-0.70', 130], ['1.5E-03', 230], ['12.5 lb', 320]],
        [['0.25188', 50], ['7.01', 130], ['0', 230], ['1,181,245', 320]],
        [['0.65128', 50], ['1.40', 130], ['30', 230], ['0.5', 320]],
      ],
    ]),
  );
  const dots = Array.from({ length: 10 }, (_, i) => ['.', 250 + i * 8] as [string, number]);
  fs.writeFileSync(
    path.join(dir, 'form.pdf'),
    await gridPdf([
      [
        [['SCHEDULE 1', 36]],
        [['Part I', 45], ['Additional Income', 85]],
        [['1', 45], ['Taxable refunds of state taxes', 65], ...dots, ['1', 390]],
        [['2', 45], ['a', 52], ['Alimony received', 65], ...dots, ['2a', 388]],
        [['2', 45], ['b', 52], ['Date of divorce:', 65]],
      ],
    ]),
  );
  fs.writeFileSync(path.join(dir, 'shard.parquet'), Buffer.from(PARQUET_FIXTURES.snappy, 'base64'));
  // a scanned listing: leaders and numbers drawn as pixels, no text layer
  const canvas = createCanvas(1700, 1100);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, 1700, 1100);
  ctx.fillStyle = '#000';
  ctx.font = '40px sans-serif';
  const towns = [['Brooksville', '1,419'], ['Bucksport', '3,047'], ['Castine', '1,215'], ['Cranberry Isle', '343'], ['Dedham', '406'], ['Eden', '1,629'], ['Franklin', '1,102'], ['Hancock', '1,093']];
  towns.forEach(([name, n], i) => {
    const y = 120 + i * 100;
    ctx.fillText(name, 100, y);
    const w = ctx.measureText(name).width;
    for (let x = 100 + w + 24; x < 1200; x += 26) ctx.fillRect(x, y - 4, 7, 7);
    ctx.fillText(n, 1250, y);
  });
  const doc = await PDFDocument.create();
  const png = await doc.embedPng(canvas.toBuffer('image/png'));
  const page = doc.addPage([566, 367]);
  page.drawImage(png, { x: 0, y: 0, width: 566, height: 367 });
  fs.writeFileSync(path.join(dir, 'listing-scan.pdf'), await doc.save());
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

function schemaOk(json: { recordType: string }) {
  expect(validateJson(SCHEMAS[json.recordType], json)).toEqual([]);
}

describe('pdfmanager tables', { timeout: 30_000 }, () => {
  it('writes JSON and CSV with signs, exponents, fractions and units intact, deterministically', () => {
    const out = path.join(dir, 'o1');
    const a = cli('tables', path.join(dir, 'table.pdf'), '--out-dir', out);
    expect(a.status).toBe(0);
    const json = JSON.parse(fs.readFileSync(path.join(out, 'table.tables.json'), 'utf8'));
    schemaOk(json);
    expect(json.tables).toHaveLength(1);
    const t = json.tables[0];
    expect(t.title).toBe('Table 1. Rotor planform');
    expect(t.header).toEqual(['r/R', 'Twist (deg)', 'Sweep (deg)', 'Area (in)']);
    expect(t.rows).toHaveLength(4);
    const csv = fs.readFileSync(path.join(out, 'table.table-1.csv'), 'utf8').split('\n');
    expect(csv[0]).toBe('r/R,Twist (deg),Sweep (deg),Area (in)');
    expect(csv[1]).toBe('0.13985,8.20,-1.911,3 1/2');
    expect(csv[2]).toBe('0.16722,-0.70,1.5E-03,12.5 lb');
    expect(csv[3]).toBe('0.25188,7.01,0,"1,181,245"');
    const again = cli('tables', path.join(dir, 'table.pdf'));
    expect(again.stdout).toBe(fs.readFileSync(path.join(out, 'table.tables.json'), 'utf8'));
  }, 180_000);

  it('exits 1 with a plain message for a missing file', () => {
    const r = cli('tables', path.join(dir, 'nope.pdf'));
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/^error: Cannot find/);
  });
});

describe('pdfmanager form-schema', { timeout: 30_000 }, () => {
  it('pairs line numbers with labels', () => {
    const r = cli('form-schema', path.join(dir, 'form.pdf'));
    expect(r.status).toBe(0);
    const json = JSON.parse(r.stdout);
    schemaOk(json);
    expect(json.fields.map((f: { line: string; label: string }) => [f.line, f.label])).toEqual([
      ['1', 'Taxable refunds of state taxes'],
      ['2a', 'Alimony received'],
      ['2b', 'Date of divorce:'.replace(/:$/, '')],
    ]);
  });
});

describe('pdfmanager parquet', { timeout: 30_000 }, () => {
  it('reads a shard into schema-valid page records', () => {
    const r = cli('parquet', path.join(dir, 'shard.parquet'));
    expect(r.status).toBe(0);
    const json = JSON.parse(r.stdout);
    schemaOk(json);
    expect(json.rowCount).toBe(4);
    expect(json.pages).toHaveLength(3);
    expect(json.rejected).toEqual([{ row: 3, reason: 'missing id' }]);
  });

  it('reports a non-Parquet file as a plain error', () => {
    fs.writeFileSync(path.join(dir, 'bad.parquet'), 'this is not parquet');
    const r = cli('parquet', path.join(dir, 'bad.parquet'));
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/^error: .*not a Parquet file/);
  });
});

describe('pdfmanager schema', { timeout: 30_000 }, () => {
  it('prints a schema and lists the record types', () => {
    expect(cli('schema').stdout).toContain('pdfmanager.tables');
    const s = JSON.parse(cli('schema', 'metadata').stdout);
    expect(s.title).toBe('Report metadata');
  });
});

describe('pdfmanager listing (scan, leaders stripped before OCR)', { timeout: 30_000 }, () => {
  it('reads name plus number rows from a scanned listing', () => {
    const r = cli('listing', path.join(dir, 'listing-scan.pdf'), '--workers', '1');
    expect(r.status).toBe(0);
    const json = JSON.parse(r.stdout);
    schemaOk(json);
    const byName = new Map<string, string>(json.rows.map((x: { label: string; values: Array<{ text: string }> }) => [x.label, x.values[0]?.text ?? '']));
    expect(byName.get('Brooksville')).toBe('1,419');
    expect(byName.get('Cranberry Isle')).toBe('343');
    expect(json.stats.numericShare).toBeGreaterThanOrEqual(0.95);
  }, 180_000);
});
