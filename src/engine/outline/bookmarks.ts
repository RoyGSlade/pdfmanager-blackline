/**
 * Writes a nested PDF outline (bookmarks) with pdf-lib. The input bytes are
 * never touched: the document is loaded into a copy and saved as new bytes.
 */
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRef, type PDFPage } from 'pdf-lib';
import { flattenToc } from './toc';
import type { TocEntry } from './types';

export interface BookmarkResult {
  bytes: Uint8Array;
  /** Bookmarks written (every level). */
  count: number;
}

function topOfPage(page: PDFPage, yFromTop: number | undefined): number | undefined {
  if (yFromTop === undefined) return undefined;
  const { x, y, width, height } = page.getMediaBox();
  const crop = page.getCropBox();
  if (page.getRotation().angle % 360 !== 0 || crop.x !== x || crop.y !== y || crop.height !== height) return undefined;
  return Math.max(0, Math.min(height, y + height - Math.max(0, yFromTop - 6)));
}

export async function writeBookmarks(input: Uint8Array, toc: readonly TocEntry[]): Promise<BookmarkResult> {
  const pdf = await PDFDocument.load(input, { updateMetadata: false, throwOnInvalidObject: false });
  const pages = pdf.getPages();
  const ctx = pdf.context;
  const flat = flattenToc(toc).filter(e => e.page >= 1 && e.page <= pages.length);
  if (!flat.length) return { bytes: await pdf.save({ useObjectStreams: false }), count: 0 };

  const rootRef = ctx.nextRef();
  const refs = new Map<TocEntry, PDFRef>();
  for (const e of flat) refs.set(e, ctx.nextRef());

  const dicts = new Map<TocEntry, PDFDict>();
  const build = (entries: readonly TocEntry[], parentRef: PDFRef): void => {
    const live = entries.filter(e => refs.has(e));
    live.forEach((e, i) => {
      const dict = ctx.obj({}) as PDFDict;
      dict.set(PDFName.of('Title'), PDFHexString.fromText(e.title));
      dict.set(PDFName.of('Parent'), parentRef);
      if (i > 0) dict.set(PDFName.of('Prev'), refs.get(live[i - 1])!);
      if (i < live.length - 1) dict.set(PDFName.of('Next'), refs.get(live[i + 1])!);
      const page = pages[e.page - 1];
      const top = topOfPage(page, e.y);
      const dest = top === undefined
        ? ctx.obj([page.ref, PDFName.of('Fit')])
        : ctx.obj([page.ref, PDFName.of('XYZ'), null, PDFNumber.of(Math.round(top * 100) / 100), null]);
      dict.set(PDFName.of('Dest'), dest);
      dicts.set(e, dict);
      const kids = e.children.filter(c => refs.has(c));
      if (kids.length) {
        build(kids, refs.get(e)!);
        dict.set(PDFName.of('First'), refs.get(kids[0])!);
        dict.set(PDFName.of('Last'), refs.get(kids[kids.length - 1])!);
        dict.set(PDFName.of('Count'), PDFNumber.of(countVisible(kids)));
      }
    });
  };
  const countVisible = (es: readonly TocEntry[]): number => es.filter(e => refs.has(e)).reduce((n, e) => n + 1 + countVisible(e.children), 0);

  const roots = toc.filter(e => refs.has(e));
  build(roots, rootRef);
  for (const [e, d] of dicts) ctx.assign(refs.get(e)!, d);
  const rootDict = ctx.obj({
    Type: 'Outlines',
    First: refs.get(roots[0])!,
    Last: refs.get(roots[roots.length - 1])!,
    Count: countVisible(roots),
  });
  ctx.assign(rootRef, rootDict);
  pdf.catalog.set(PDFName.of('Outlines'), rootRef);
  pdf.catalog.set(PDFName.of('PageMode'), PDFName.of('UseOutlines'));
  void PDFArray;
  return { bytes: await pdf.save({ useObjectStreams: false }), count: flat.length };
}
