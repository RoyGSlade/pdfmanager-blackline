/**
 * Searchable PDF writer: invisible text (render mode 3) placed per word on the
 * original pages. Image streams are never re-encoded; the visible page is the
 * same pixels and vectors as before. An earlier hidden text layer on a page
 * is removed before the new one is written, so search finds only text that
 * was read from the page image.
 */
import {
  PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef, PDFStream, StandardFonts, decodePDFRawStream,
  type PDFFont, type PDFPage,
} from 'pdf-lib';
import { groupWordsIntoLines, type Word } from '../doc/model';
import { hasVisibleText, stripTextObjects } from './contentStream';

export { stripTextObjects, hasVisibleText } from './contentStream';

export interface PageText {
  /** 1-based page number. */
  pageNumber: number;
  /** Words in page points, origin top-left of the displayed page. */
  words: Word[];
  /** Optional reading-order groups (e.g. OCR column blocks). Text is written group by group, so extractors that follow content order keep columns apart. Default: one group of all words. */
  groups?: Word[][];
  /** Page skew in degrees (counter-clockwise on screen); text is tilted to follow it when at least 0.5. */
  skewDeg?: number;
}

export interface SearchableOptions {
  /** Remove an earlier hidden text layer from pages that get a new one. Default true. */
  stripExisting?: boolean;
}

export interface SearchableStats {
  pagesWritten: number;
  wordsWritten: number;
  hiddenLayersRemoved: number;
  /** Pages whose content stream could not be decoded; their old layer (if any) was left in place. */
  pagesNotStripped: number;
  /** Indirect objects dropped because nothing reachable used them any more. */
  objectsDropped: number;
  bytesIn: number;
  bytesOut: number;
}

const FONT_TAG = 'PmOcr';

function fmt(n: number): string {
  const s = n.toFixed(2);
  return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
}

/** Page rectangle the viewer shows: CropBox clipped to MediaBox. */
function visibleBox(page: PDFPage): { x0: number; y0: number; x1: number; y1: number } {
  const m = page.getMediaBox();
  const c = page.getCropBox();
  const x0 = Math.max(m.x, c.x);
  const y0 = Math.max(m.y, c.y);
  const x1 = Math.min(m.x + m.width, c.x + c.width);
  const y1 = Math.min(m.y + m.height, c.y + c.height);
  return x1 > x0 && y1 > y0 ? { x0, y0, x1, y1 } : { x0: m.x, y0: m.y, x1: m.x + m.width, y1: m.y + m.height };
}

/** Maps displayed page points (origin top-left, y down) to PDF user space for a page with the given /Rotate. */
export function displayToUser(rotation: number, box: { x0: number; y0: number; x1: number; y1: number }): (xd: number, yd: number) => [number, number] {
  switch (((rotation % 360) + 360) % 360) {
    case 90: return (xd, yd) => [yd + box.x0, xd + box.y0];
    case 180: return (xd, yd) => [box.x1 - xd, yd + box.y0];
    case 270: return (xd, yd) => [box.x1 - yd, box.y1 - xd];
    default: return (xd, yd) => [xd + box.x0, box.y1 - yd];
  }
}

/** Characters Helvetica/WinAnsi can show; anything else is mapped through NFKD or dropped. */
function toWinAnsi(font: PDFFont, text: string): string {
  const set = new Set(font.getCharacterSet());
  let out = '';
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (set.has(cp)) { out += ch; continue; }
    const folded = ch.normalize('NFKD').replace(/[̀-ͯ]/g, '');
    for (const f of folded) if (set.has(f.codePointAt(0)!)) out += f;
  }
  return out;
}

function pdfString(font: PDFFont, text: string): string {
  // Literal string when plain ASCII (smaller), otherwise the font's own hex encoding.
  if (/^[\x20-\x7e]*$/.test(text)) return '(' + text.replace(/([()\\])/g, '\\$1') + ')';
  return font.encodeText(text).toString();
}

/** Builds the text operators for one page. */
export function buildTextOps(font: PDFFont, words: Word[] | Word[][], rotation: number, box: { x0: number; y0: number; x1: number; y1: number }, skewDeg = 0): { ops: string; count: number } {
  const toUser = displayToUser(rotation, box);
  const tilt = Math.abs(skewDeg) >= 0.5 ? (skewDeg * Math.PI) / 180 : 0;
  const c = Math.cos(tilt);
  const s = Math.sin(tilt);
  const groups: Word[][] = words.length > 0 && Array.isArray(words[0]) ? (words as Word[][]) : [words as Word[]];
  const lines = groups.flatMap(g => groupWordsIntoLines(g));
  const out: string[] = ['BT', '3 Tr'];
  let count = 0;
  let curSize = -1;
  for (const line of lines) {
    const heights = line.words.map(w => w.box.h).sort((a, b) => a - b);
    const size = Math.max(1, Math.round(heights[Math.floor(heights.length / 2)] * 0.9 * 10) / 10);
    const bases = line.words.map(w => w.baseline).sort((a, b) => a - b);
    const lineBase = bases[Math.floor(bases.length / 2)];
    for (const w of line.words) {
      const text = toWinAnsi(font, w.text);
      if (!text) continue;
      const natural = font.widthOfTextAtSize(text, size);
      if (natural <= 0) continue;
      const tz = Math.max(5, Math.min(2000, (w.box.w / natural) * 100));
      // Baseline start in display space; fall back to 80% of the box height when the baseline is implausible.
      // On a level page every word of a line shares the line's median baseline, so readers keep the line together.
      let by = tilt === 0 ? lineBase : w.baseline;
      if (!(by > w.box.y && by < w.box.y + w.box.h * 1.6)) by = w.box.y + w.box.h * 0.8;
      const [px, py] = toUser(w.box.x, by);
      const [rx, ry] = toUser(w.box.x + c, by - s);
      const [ux, uy] = toUser(w.box.x - s, by - c);
      const dx = rx - px, dy = ry - py, upx = ux - px, upy = uy - py;
      if (size !== curSize) { out.push(`/${FONT_TAG} ${fmt(size)} Tf`); curSize = size; }
      out.push(`${fmt(dx)} ${fmt(dy)} ${fmt(upx)} ${fmt(upy)} ${fmt(px)} ${fmt(py)} Tm ${fmt(tz)} Tz ${pdfString(font, text + ' ')} Tj`);
      count++;
    }
  }
  out.push('ET');
  return { ops: out.join('\n') + '\n', count };
}

function decodeStream(stream: PDFStream): Uint8Array | undefined {
  try {
    if (stream instanceof PDFRawStream) return decodePDFRawStream(stream).decode();
    return stream.getContents();
  } catch {
    return undefined;
  }
}

/** Page content streams joined in order, or undefined if one uses a filter pdf-lib cannot decode. */
function readContent(doc: PDFDocument, page: PDFPage): Uint8Array | undefined {
  const contents = page.node.Contents();
  const streams: PDFStream[] = [];
  const add = (o: unknown) => {
    const obj = o instanceof PDFRef ? doc.context.lookup(o) : (o as never);
    if (obj instanceof PDFStream) streams.push(obj);
    else if (obj instanceof PDFArray) for (let i = 0; i < obj.size(); i++) add(obj.get(i));
  };
  if (contents) add(contents);
  const parts: Uint8Array[] = [];
  for (const st of streams) {
    const d = decodeStream(st);
    if (!d) return undefined;
    parts.push(d, new Uint8Array([10]));
  }
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/** For each page (0-based), whether its content stream draws visible text (a born-digital page). Undecodable streams count as false. */
export async function pagesWithVisibleText(pdfBytes: Uint8Array): Promise<boolean[]> {
  const doc = await PDFDocument.load(pdfBytes, { updateMetadata: false });
  return doc.getPages().map(p => {
    const c = readContent(doc, p);
    return c ? hasVisibleText(c) : false;
  });
}

/** Registers the OCR font under /PmOcr in the page's resources (shared resource dictionaries just gain one more font entry). */
function addFontResource(doc: PDFDocument, page: PDFPage, font: PDFFont): void {
  let res = page.node.Resources();
  if (!res) {
    res = doc.context.obj({}) as PDFDict;
    page.node.set(PDFName.of('Resources'), res);
  }
  let fonts = res.lookup(PDFName.of('Font'));
  if (!(fonts instanceof PDFDict)) {
    fonts = doc.context.obj({}) as PDFDict;
    res.set(PDFName.of('Font'), fonts);
  }
  (fonts as PDFDict).set(PDFName.of(FONT_TAG), font.ref);
}

const enc = new TextEncoder();

/** Drops indirect objects not reachable from the trailer (Root/Info/Encrypt). Returns the number dropped. */
export function dropUnreachable(doc: PDFDocument): number {
  const ctx = doc.context;
  const seen = new Set<string>();
  const stack: unknown[] = [];
  for (const key of ['Root', 'Info', 'Encrypt', 'ID']) {
    const v = ctx.trailerInfo[key as 'Root'];
    if (v) stack.push(v);
  }
  while (stack.length) {
    const o = stack.pop();
    if (o instanceof PDFRef) {
      const tag = o.tag;
      if (seen.has(tag)) continue;
      seen.add(tag);
      const target = ctx.lookup(o);
      if (target) stack.push(target);
    } else if (o instanceof PDFDict) {
      for (const v of o.values()) stack.push(v);
    } else if (o instanceof PDFArray) {
      for (let i = 0; i < o.size(); i++) stack.push(o.get(i));
    } else if (o instanceof PDFStream) {
      stack.push(o.dict);
    }
  }
  let dropped = 0;
  for (const [ref] of ctx.enumerateIndirectObjects()) {
    if (!seen.has(ref.tag)) { ctx.delete(ref); dropped++; }
  }
  return dropped;
}

/**
 * Writes the text layers. Pages not listed are left exactly as they were.
 * Input bytes are never modified.
 */
export async function makeSearchable(pdfBytes: Uint8Array, pages: PageText[], options: SearchableOptions = {}): Promise<{ bytes: Uint8Array; stats: SearchableStats }> {
  const doc = await PDFDocument.load(pdfBytes, { updateMetadata: false, ignoreEncryption: false });
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const stats: SearchableStats = { pagesWritten: 0, wordsWritten: 0, hiddenLayersRemoved: 0, pagesNotStripped: 0, objectsDropped: 0, bytesIn: pdfBytes.length, bytesOut: 0 };
  const docPages = doc.getPages();
  for (const pt of [...pages].sort((a, b) => a.pageNumber - b.pageNumber)) {
    const page = docPages[pt.pageNumber - 1];
    if (!page) continue;
    let base = readContent(doc, page);
    let depth = 0;
    let newBase: Uint8Array | undefined;
    if (base) {
      const stripped = options.stripExisting === false ? undefined : stripTextObjects(base, 'hidden');
      depth = (stripped ?? stripTextObjects(base, 'hidden')).graphicsDepth;
      if (stripped && stripped.removedHidden > 0) { stats.hiddenLayersRemoved += stripped.removedHidden; newBase = stripped.bytes; }
    } else if (options.stripExisting !== false) stats.pagesNotStripped++;
    const { ops, count } = buildTextOps(font, pt.groups ?? pt.words, page.getRotation().angle, visibleBox(page), pt.skewDeg ?? 0);
    const closers = depth > 0 ? 'Q\n'.repeat(depth) : '';
    const layer = enc.encode(`${closers}q\n${ops}Q\n`);
    addFontResource(doc, page, font);
    if (newBase) {
      // Rewrite the page's content as one stream: original (hidden text removed) + new layer.
      const merged = new Uint8Array(newBase.length + layer.length);
      merged.set(newBase, 0);
      merged.set(layer, newBase.length);
      page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(merged)));
    } else {
      const ref = doc.context.register(doc.context.flateStream(layer));
      const existing = page.node.Contents();
      const arr = doc.context.obj([]) as PDFArray;
      if (existing instanceof PDFArray) for (let i = 0; i < existing.size(); i++) arr.push(existing.get(i));
      else if (existing) arr.push(page.node.get(PDFName.of('Contents'))!);
      arr.push(ref);
      page.node.set(PDFName.of('Contents'), arr);
    }
    stats.pagesWritten++;
    stats.wordsWritten += count;
  }
  stats.objectsDropped = dropUnreachable(doc);
  const bytes = await doc.save({ useObjectStreams: true, addDefaultPage: false });
  stats.bytesOut = bytes.length;
  return { bytes, stats };
}

