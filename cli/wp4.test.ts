// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { JSDOM, VirtualConsole } from 'jsdom';
import { PDFDocument, PDFName } from 'pdf-lib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeBookPdf } from '../src/engine/outline/__tests__/fixtures';

const bin = path.resolve(__dirname, 'bin.mjs');
let dir: string;
let book: string;
let bookBytes: Uint8Array;

function cli(...args: string[]) {
  return spawnSync('node', [bin, ...args], { encoding: 'utf8', timeout: 180_000 });
}
const sha = (f: string) => createHash('sha256').update(fs.readFileSync(f)).digest('hex');

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdfmanager-wp4-'));
  book = path.join(dir, 'book.pdf');
  bookBytes = await makeBookPdf();
  fs.writeFileSync(book, bookBytes);
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('WP4 commands on a generated born-digital book', { timeout: 120_000 }, () => {
  it('bookmarks: writes an outline copy and a TOC JSON, leaves the input alone, and is deterministic', async () => {
    const before = sha(book);
    const out1 = path.join(dir, 'bm1');
    const out2 = path.join(dir, 'bm2');
    const r = cli('bookmarks', book, '--out', out1);
    expect(r.status, r.stderr).toBe(0);
    expect(cli('bookmarks', book, '--out', out2).status).toBe(0);
    expect(sha(book)).toBe(before);
    const pdf = await PDFDocument.load(fs.readFileSync(path.join(out1, 'book.bookmarked.pdf')));
    expect(pdf.catalog.has(PDFName.of('Outlines'))).toBe(true);
    const toc = JSON.parse(fs.readFileSync(path.join(out1, 'book.toc.json'), 'utf8'));
    const titles = (toc.entries as Array<{ title: string; page: number }>).map(e => [e.title, e.page]);
    expect(titles).toContainEqual(['CHAPTER I THE BEGINNING', 3]);
    expect(sha(path.join(out1, 'book.bookmarked.pdf'))).toBe(sha(path.join(out2, 'book.bookmarked.pdf')));
    expect(sha(path.join(out1, 'book.toc.json'))).toBe(sha(path.join(out2, 'book.toc.json')));
  });

  it('split: sections cover every page once; PDFs and Markdown match the index', async () => {
    const out = path.join(dir, 'split');
    const r = cli('split', book, '--out', out);
    expect(r.status, r.stderr).toBe(0);
    const index = JSON.parse(fs.readFileSync(path.join(out, 'book', 'index.json'), 'utf8'));
    expect(index.coverage).toMatchObject({ ok: true, orphanPages: [], overlappingPages: [], totalPages: 6, sumOfSectionPages: 6 });
    let sum = 0;
    for (const s of index.sections as Array<{ pageCount: number; files: { pdf: string; md: string } }>) {
      const doc = await PDFDocument.load(fs.readFileSync(path.join(out, 'book', s.files.pdf)));
      expect(doc.getPageCount()).toBe(s.pageCount);
      sum += doc.getPageCount();
      const md = fs.readFileSync(path.join(out, 'book', s.files.md), 'utf8');
      expect(md.startsWith('---\ntitle:')).toBe(true);
    }
    expect(sum).toBe(6);
    expect(index.sections.map((s: { title: string }) => s.title)).toContain('CHAPTER II THE MIDDLE');
  });

  it('docx: opens as a zip with headings, and writes a Markdown copy and a report', () => {
    const out = path.join(dir, 'docx');
    const r = cli('docx', book, '--out', out);
    expect(r.status, r.stderr).toBe(0);
    const files = unzipSync(new Uint8Array(fs.readFileSync(path.join(out, 'book.docx'))));
    const doc = strFromU8(files['word/document.xml']);
    expect((doc.match(/w:val="Heading1"/g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect(doc).toContain('<w:i/>'); // the italic closing line
    expect(fs.readFileSync(path.join(out, 'book.md'), 'utf8')).toContain('# CHAPTER I THE BEGINNING');
    expect(JSON.parse(fs.readFileSync(path.join(out, 'book.docx.json'), 'utf8')).headings).toBeGreaterThanOrEqual(3);
  });

  it('index-viewer: writes an HTML file that loads without errors', () => {
    const out = path.join(dir, 'viewer');
    const r = cli('index-viewer', book, '--out', out, '--pdf-name', 'book.pdf');
    expect(r.status, r.stderr).toBe(0);
    const errors: string[] = [];
    const vc = new VirtualConsole();
    vc.on('jsdomError', e => errors.push(String(e)));
    const dom = new JSDOM(fs.readFileSync(path.join(out, 'book.index.html'), 'utf8'), { runScripts: 'dangerously', virtualConsole: vc });
    expect(errors).toEqual([]);
    expect(dom.window.document.querySelectorAll('#results li').length).toBeGreaterThan(5);
    expect(dom.window.document.querySelectorAll('section.page')).toHaveLength(6);
  });

  it('batch runs bookmarks over a folder', () => {
    const inDir = path.join(dir, 'in');
    fs.mkdirSync(inDir);
    fs.copyFileSync(book, path.join(inDir, 'a.pdf'));
    const out = path.join(dir, 'batch');
    const r = cli('batch', 'bookmarks', inDir, '--out', out);
    expect(r.status, r.stderr).toBe(0);
    expect(fs.existsSync(path.join(out, 'a.bookmarked.pdf'))).toBe(true);
  });

  it('plain errors, exit codes: missing input and missing --out', () => {
    const r = cli('bookmarks', path.join(dir, 'nope.pdf'), '--out', dir);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/^error: /);
    expect(cli('split', book).status).toBe(2);
  });
});
