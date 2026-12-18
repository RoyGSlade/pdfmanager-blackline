// @vitest-environment node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { makeFlatForm } from '../src/engine/fielddetect/__tests__/fixtures';
import { makeFilledForm, PLANTED } from '../src/engine/redact/__tests__/fixtures';

const bin = path.resolve(__dirname, 'bin.mjs');
let dir: string;
const p = (name: string) => path.join(dir, name);

function cli(...args: string[]) {
  return spawnSync('node', [bin, ...args], { encoding: 'utf8', timeout: 180_000 });
}

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdfmanager-wp5-'));
  fs.writeFileSync(p('flat.pdf'), (await makeFlatForm()).bytes);
  fs.writeFileSync(p('filled.pdf'), await makeFilledForm());
  fs.mkdirSync(p('forms'));
  fs.writeFileSync(p('forms/a.pdf'), await makeFilledForm());
  fs.writeFileSync(p('forms/b.pdf'), await makeFilledForm());
  fs.writeFileSync(p('forms/broken.pdf'), 'not a pdf at all');
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('WP5 commands', { timeout: 30_000 }, () => {
  it('make-fillable -> fill -> roundtrip in Chromium -> flatten, each step with exit 0 and deterministic output', async () => {
    const make = cli('make-fillable', p('flat.pdf'), '--out', p('fillable.pdf'), '--fields', p('fields.json'));
    expect(make.status, make.stderr).toBe(0);
    const again = cli('make-fillable', p('flat.pdf'), '--out', p('fillable2.pdf'), '--fields', p('fields2.json'));
    expect(fs.readFileSync(p('fillable.pdf')).equals(fs.readFileSync(p('fillable2.pdf')))).toBe(true);
    expect(fs.readFileSync(p('fields.json'), 'utf8')).toBe(fs.readFileSync(p('fields2.json'), 'utf8'));
    expect(again.status).toBe(0);
    const fields = JSON.parse(fs.readFileSync(p('fields.json'), 'utf8')) as { fields: { kind: string }[] };
    expect(fields.fields.length).toBeGreaterThanOrEqual(7);

    const fill = cli('fill', p('fillable.pdf'), '--out', p('filled_syn.pdf'), '--synthetic');
    expect(fill.status, fill.stderr).toBe(0);
    const state = JSON.parse(fs.readFileSync(p('filled_syn.state.json'), 'utf8')) as { values: Record<string, string | boolean> };
    expect(Object.keys(state.values).length).toBe(fields.fields.length);

    const rt = cli('roundtrip', p('fillable.pdf'), '--out', p('rt.pdf'));
    expect(rt.status, rt.stdout + rt.stderr).toBe(0);
    const rtState = JSON.parse(fs.readFileSync(p('rt.state.json'), 'utf8')) as { mismatches: unknown[]; filled: number; total: number };
    expect(rtState.mismatches).toEqual([]);
    expect(rtState.filled).toBe(rtState.total);

    const flat = cli('flatten', p('rt.pdf'), '--out', p('locked.pdf'));
    expect(flat.status, flat.stderr).toBe(0);
    const locked = await PDFDocument.load(fs.readFileSync(p('locked.pdf')));
    expect(locked.getForm().getFields()).toHaveLength(0);
  }, 240_000);

  it('fill reports a plain message when the PDF has no fields', () => {
    const r = cli('fill', p('flat.pdf'), '--out', p('x.pdf'), '--synthetic');
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/no form fields/);
  });

  it('redact writes a verified copy, and annotate marks matches', () => {
    const r = cli('redact', p('filled.pdf'), '--out', p('red.pdf'), '--pii', 'all', '--keywords', PLANTED.keyword, '--report', p('red.json'), '--verify-ocr', 'off');
    expect(r.status, r.stdout + r.stderr).toBe(0);
    const report = JSON.parse(fs.readFileSync(p('red.json'), 'utf8')) as { report: { hits: Record<string, number>; verification: { ok: boolean } } };
    expect(report.report.verification.ok).toBe(true);
    expect(report.report.hits['pii:ssn']).toBe(3);
    const a = cli('annotate', p('filled.pdf'), '--out', p('ann.pdf'), '--keywords', PLANTED.keyword, '--mode', 'both', '--report', p('ann.json'));
    expect(a.status, a.stderr).toBe(0);
    expect((JSON.parse(fs.readFileSync(p('ann.json'), 'utf8')) as { report: { total: number } }).report.total).toBe(1);
    const none = cli('redact', p('filled.pdf'), '--out', p('none.pdf'));
    expect(none.status).toBe(1);
    expect(fs.existsSync(p('none.pdf'))).toBe(false);
  }, 120_000);

  it('flatten-batch isolates a bad file and writes pdf + values JSON per form', () => {
    const r = cli('flatten-batch', p('forms'), '--out', p('batch'));
    expect(r.status).toBe(1); // broken.pdf failed
    for (const name of ['a', 'b']) {
      expect(fs.existsSync(p(`batch/${name}.pdf`))).toBe(true);
      const values = JSON.parse(fs.readFileSync(p(`batch/${name}.values.json`), 'utf8')) as { values: Record<string, unknown> };
      expect(values.values.SSN).toBe(PLANTED.ssn);
    }
    const summary = JSON.parse(fs.readFileSync(p('batch/summary.json'), 'utf8')) as { files: { file: string; status: string }[] };
    expect(summary.files.map(f => `${f.file}:${f.status}`)).toEqual(['a.pdf:ok', 'b.pdf:ok', 'broken.pdf:error']);
  }, 60_000);
});
