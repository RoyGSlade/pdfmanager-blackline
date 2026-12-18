// @vitest-environment node
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeScanPdf, makeTextPdf } from '../src/engine/doc/testFixtures';
import { parsePageRange } from './lib/args';

const bin = path.resolve(__dirname, 'bin.mjs');
let dir: string;
let textPdf: string;
let scanPdf: string;
let damaged: string;

function cli(...args: string[]) {
  return spawnSync('node', [bin, ...args], { encoding: 'utf8', timeout: 120_000 });
}

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdfmanager-cli-'));
  textPdf = path.join(dir, 'text.pdf');
  scanPdf = path.join(dir, 'scan.pdf');
  damaged = path.join(dir, 'damaged.pdf');
  const bytes = await makeTextPdf();
  fs.writeFileSync(textPdf, bytes);
  fs.writeFileSync(scanPdf, await makeScanPdf());
  fs.writeFileSync(damaged, bytes.slice(0, Math.floor(bytes.length * 0.4)));
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('page ranges', () => {
  it('parses lists and ranges', () => {
    expect(parsePageRange('1-3,5')).toEqual([1, 2, 3, 5]);
    expect(parsePageRange('2,2,1')).toEqual([1, 2]);
    expect(() => parsePageRange('x')).toThrow();
    expect(() => parsePageRange('0')).toThrow();
    expect(() => parsePageRange('5-2')).toThrow();
  });
});

describe('pdfmanager analyze', { timeout: 30_000 }, () => {
  it('prints JSON for a born-digital PDF and exits 0', () => {
    const r = cli('analyze', textPdf, '--json');
    expect(r.status).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.analysis.units).toBe('pt-top-left');
    expect(out.analysis.pages[0].hasTextLayer).toBe(true);
    expect(out.analysis.pages[0].words[0].text).toBe('The');
    expect(out.sha256).toMatch(/^[0-9a-f]{64}$/);
  }, 120_000);

  it('OCRs a scan with --ocr force and output is deterministic', () => {
    const a = cli('analyze', scanPdf, '--json', '--ocr', 'force', '--pages', '1');
    const b = cli('analyze', scanPdf, '--json', '--ocr', 'force', '--pages', '1');
    expect(a.status).toBe(0);
    const out = JSON.parse(a.stdout);
    expect(out.analysis.pages[0].words.length).toBeGreaterThan(15);
    expect(out.analysis.pages[0].words[0].source).toBe('ocr');
    expect(a.stdout).toBe(b.stdout);
  }, 180_000);

  it('writes --out without touching the input', () => {
    const before = fs.readFileSync(textPdf);
    const out = path.join(dir, 'nested', 'result.json');
    expect(cli('analyze', textPdf, '--out', out, '--ocr', 'off').status).toBe(0);
    expect(JSON.parse(fs.readFileSync(out, 'utf8')).analysis.pageCount).toBe(1);
    expect(fs.readFileSync(textPdf).equals(before)).toBe(true);
  });

  it('gives a clean error and nonzero exit for a cut-off PDF', () => {
    const r = cli('analyze', damaged, '--ocr', 'off');
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/^error: .*damaged or cut off/);
    expect(r.stderr).not.toMatch(/\n\s+at /);
    expect(r.stdout).toBe('');
  });

  it('rejects missing files and bad options with plain messages', () => {
    const missing = cli('analyze', path.join(dir, 'nope.pdf'));
    expect(missing.status).toBe(1);
    expect(missing.stderr).toMatch(/Cannot find/);
    const badPages = cli('analyze', textPdf, '--pages', '9');
    expect(badPages.status).toBe(2);
    expect(badPages.stderr).toMatch(/selects none/);
    expect(cli('analyze', textPdf, '--ocr', 'maybe').status).toBe(2);
    expect(cli('nonsense').status).toBe(2);
  });
});

describe('pdfmanager batch', { timeout: 30_000 }, () => {
  it('writes one result per PDF, a run log, and exits nonzero when a file fails', () => {
    const inDir = path.join(dir, 'in');
    fs.mkdirSync(inDir);
    fs.copyFileSync(textPdf, path.join(inDir, 'a.pdf'));
    fs.copyFileSync(damaged, path.join(inDir, 'b.pdf'));
    const outDir = path.join(dir, 'out');
    const r = cli('batch', 'analyze', inDir, '--out', outDir, '--ocr', 'off');
    expect(r.status).toBe(1);
    const log = JSON.parse(fs.readFileSync(path.join(outDir, 'run-log.json'), 'utf8'));
    expect(log.command).toBe('batch');
    expect(log.exitCode).toBe(1);
    expect(log.toolVersion).toMatch(/^\d/);
    expect(log.files.map((f: { status: string }) => f.status)).toEqual(['ok', 'error']);
    expect(log.files[0].sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(log.files[0].ms).toBeGreaterThanOrEqual(0);
    expect(log.files[1].error).toMatch(/damaged/);
    expect(fs.existsSync(path.join(outDir, 'a.json'))).toBe(true);
    expect(fs.existsSync(path.join(outDir, 'b.json'))).toBe(false);
  }, 120_000);

  it('exits 0 when everything succeeds', () => {
    const inDir = path.join(dir, 'in-ok');
    fs.mkdirSync(inDir);
    fs.copyFileSync(textPdf, path.join(inDir, 'a.pdf'));
    expect(cli('batch', 'analyze', inDir, '--out', path.join(dir, 'out-ok'), '--ocr', 'off').status).toBe(0);
  }, 120_000);

  it('lists commands in help', () => {
    const out = execFileSync('node', [bin, '--help'], { encoding: 'utf8' });
    expect(out).toMatch(/analyze/);
    expect(out).toMatch(/batch/);
  });
});

describe('bare boolean flags before positionals', () => {
  it('--resume before the folder does not swallow it (batch)', () => {
    const out = path.join(dir, 'bres-out');
    const inDir = path.join(dir, 'bres-in');
    fs.mkdirSync(inDir, { recursive: true });
    fs.copyFileSync(textPdf, path.join(inDir, 'a.pdf'));
    const r = cli('batch', 'analyze', '--resume', inDir, '--out', out);
    expect(r.stderr).not.toMatch(/Give a command and a folder/);
    expect(r.status).toBe(0);
  });
});
