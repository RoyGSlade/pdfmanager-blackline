// @vitest-environment node
import { createHash } from 'node:crypto';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRef, PDFString, PDFHexString } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { nodePlatform } from '../../platform/node';
import { writeBookmarks } from '../bookmarks';
import { smoothPrinted } from '../furniture';
import { isTitleCase } from '../headings';
import { readStructure, type PdfOps } from '../pageSource';
import { buildToc, flattenToc } from '../toc';
import { makeBookPdf } from './fixtures';

async function ops(): Promise<PdfOps> {
  const m = await import('pdfjs-dist/legacy/build/pdf.mjs');
  return m.OPS as unknown as PdfOps;
}

describe('heading detection and bookmarks on a generated born-digital book', () => {
  it('finds chapters, the section and printed page numbers, and writes a correct outline', async () => {
    const bytes = await makeBookPdf();
    const before = createHash('sha256').update(bytes).digest('hex');
    const doc = await nodePlatform.loadPdf(bytes);
    const structure = await readStructure(doc, { ops: await ops() });
    await doc.loadingTask.destroy();
    expect(structure.pages).toHaveLength(6);
    expect(structure.pages.every(p => p.kind === 'digital')).toBe(true);

    const result = buildToc(structure.pages);
    const flat = flattenToc(result.toc);
    const titles = flat.map(e => `${e.level}:${e.page}:${e.title}`);
    expect(titles).toContain('1:3:CHAPTER I THE BEGINNING');
    expect(titles).toContain('1:5:CHAPTER II THE MIDDLE');
    const section = flat.find(e => e.title === 'The First Section');
    expect(section?.page).toBe(4);
    expect(section!.level).toBeGreaterThan(1);
    // The contents page is not a heading source; the footer page numbers map to physical pages.
    expect(flat.some(e => /Chapter I \.\.\./.test(e.title))).toBe(false);
    expect(result.printed.slice(2, 6)).toEqual(['1', '2', '3', '4']);

    // Bookmarks: nested, and each destination is the right page object.
    const out = await writeBookmarks(bytes, result.toc);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(before); // input untouched
    expect(out.count).toBe(flat.length);
    const pdf = await PDFDocument.load(out.bytes);
    const pages = pdf.getPages();
    const root = pdf.catalog.lookup(PDFName.of('Outlines'), PDFDict);
    const read = (item: PDFDict): Array<{ title: string; page: number; kids: unknown[] }> => {
      const list: Array<{ title: string; page: number; kids: unknown[] }> = [];
      let cur: PDFDict | undefined = item.lookupMaybe(PDFName.of('First'), PDFDict);
      while (cur) {
        const t = cur.get(PDFName.of('Title'));
        const title = t instanceof PDFHexString || t instanceof PDFString ? t.decodeText() : '';
        const dest = cur.lookup(PDFName.of('Dest'), PDFArray);
        const ref = dest.get(0) as PDFRef;
        list.push({ title, page: pages.findIndex(pg => pg.ref === ref) + 1, kids: read(cur) });
        cur = cur.lookupMaybe(PDFName.of('Next'), PDFDict);
      }
      return list;
    };
    const tree = read(root);
    expect(tree.map(n => [n.title, n.page])).toEqual(result.toc.map(e => [e.title, e.page]));
    const chapter = tree.find(n => n.title.startsWith('CHAPTER I '));
    expect(chapter!.kids).toHaveLength(1);
    expect((chapter!.kids[0] as { page: number }).page).toBe(4);
  });

  it('falls back to a single title entry when nothing looks like a heading', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([400, 300]);
    page.drawText('just one plain line of text with no structure at all here', { x: 20, y: 200, size: 11 });
    const bytes = await doc.save();
    const d = await nodePlatform.loadPdf(bytes);
    const structure = await readStructure(d, { ops: await ops() });
    await d.loadingTask.destroy();
    const r = buildToc(structure.pages);
    expect(r.fallback).toBe(true);
    expect(r.toc).toHaveLength(1);
  });

  it('writes an empty outline-free copy when there are no entries', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([200, 200]);
    const out = await writeBookmarks(await doc.save(), []);
    expect(out.count).toBe(0);
  });
});

describe('page number smoothing', () => {
  it('drops OCR slips and fills gaps', () => {
    const raw = [undefined, '1', '2', '82', '4', undefined, '6'];
    expect(smoothPrinted(raw)).toEqual([undefined, '1', '2', '3', '4', '5', '6']);
  });
  it('keeps roman numerals as read', () => {
    expect(smoothPrinted(['iii', 'iv', '1', '2'])).toEqual(['iii', 'iv', '1', '2']);
  });
});

describe('title case', () => {
  it('accepts titles and rejects sentences', () => {
    expect(isTitleCase('Computer Hardware')).toBe(true);
    expect(isTitleCase('Fluid Flow and Heat Convection')).toBe(true);
    expect(isTitleCase('the jet impingement experiment requires')).toBe(false);
  });
});
