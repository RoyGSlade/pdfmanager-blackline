/**
 * Proves a redaction: looks for every matched value (and every pattern) in the
 * output's text, string objects, decoded streams, and in an OCR read of the
 * rendered pages. A single hit anywhere fails the proof.
 */
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFRef, PDFStream, PDFString, decodePDFRawStream } from 'pdf-lib';
import type { OcrService } from '../ocr/service';
import { createOcrService } from '../ocr/service';
import type { Platform } from '../platform/types';
import { findMatches, type RedactTarget } from './patterns';
import { decodeStream } from './fonts';
import { parseContent } from './tokenizer';
import { readPage, textView } from './textmap';
import { readPixels } from './pixelocr';
import { checkImages, imageObjects, inlineImagesInFile } from './images';

export interface Leak {
  /** Where the value was still found. */
  where: 'text' | 'string' | 'stream' | 'file' | 'pdfjs-text' | 'annotation' | 'ocr' | 'image';
  target: string;
  page?: number;
  /** A short piece of the finding (the value is cut to 3 characters so the report is not itself a leak). */
  sample: string;
}

export interface VerifyReport {
  ok: boolean;
  leaks: Leak[];
  checks: Record<string, string>;
}

const latin1 = new TextDecoder('latin1');
const cut = (s: string) => (s.length <= 3 ? s : `${s.slice(0, 3)}...(${s.length})`);

/** Strings that must not appear anywhere in the output: matched values and their digit-only / unspaced forms. */
export function literalVariants(values: Iterable<string>): string[] {
  const out = new Set<string>();
  for (const v of values) {
    const t = v.trim();
    if (t.length < 4) continue;
    out.add(t);
    const compact = t.replace(/[\s-]+/g, '');
    if (compact.length >= 6) out.add(compact);
  }
  return [...out];
}

function bytesContain(hay: Uint8Array, needle: string): boolean {
  if (!needle) return false;
  const latin = latin1.decode(hay);
  if (latin.includes(needle)) return true;
  // UTF-16BE (PDF text strings and XMP)
  let wide = '';
  for (const ch of needle) wide += '\u0000' + ch;
  if (latin.includes(wide)) return true;
  // Hex-encoded
  let hex = '';
  for (const ch of needle) hex += ch.charCodeAt(0).toString(16).padStart(2, '0');
  return latin.toLowerCase().includes(hex);
}

function decodeStreamBytes(stream: PDFStream): Uint8Array | undefined {
  try {
    return stream instanceof PDFRawStream ? decodePDFRawStream(stream).decode() : stream.getContents();
  } catch {
    return undefined;
  }
}

const binaryFilters = new Set(['DCTDecode', 'JPXDecode', 'JBIG2Decode', 'CCITTFaxDecode']);

export interface VerifyOptions {
  platform?: Platform;
  /** 'matches': OCR the pages that had redactions; 'all'; 'off'. */
  ocr?: 'matches' | 'all' | 'off';
  /** 1-based pages that had redactions. */
  redactedPages?: number[];
  ocrService?: OcrService;
  ocrDpi?: number;
  /** Image objects ("num gen") that sat under a redaction: none may still be reachable in the output. */
  forbiddenImages?: string[];
  /** The redaction replaced pixels somewhere: an image that cannot be decoded for checking then fails the proof. */
  pixelRedaction?: boolean;
}

export async function verifyRedaction(bytes: Uint8Array, targets: RedactTarget[], literals: string[], options: VerifyOptions = {}): Promise<VerifyReport> {
  const leaks: Leak[] = [];
  const checks: Record<string, string> = {};
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });

  // 1. The matched values themselves, anywhere in the file bytes (raw and after decoding every stream).
  let fileHits = 0, streamHits = 0;
  for (const lit of literals) {
    if (bytesContain(bytes, lit)) { fileHits++; leaks.push({ where: 'file', target: 'literal', sample: cut(lit) }); }
  }
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFStream)) continue;
    const filter = obj.dict.lookup(PDFName.of('Filter'));
    const names = filter instanceof PDFArray ? filter.asArray().map(f => (f as PDFName).decodeText?.()) : [(filter as PDFName | undefined)?.decodeText?.()];
    if (names.some(n => n && binaryFilters.has(n))) continue;
    // Embedded font programs are binary and hold glyph tables ("0123456789"), not page text.
    const sub = obj.dict.lookup(PDFName.of('Subtype'));
    if (obj.dict.has(PDFName.of('Length1')) || (sub instanceof PDFName && /^(Type1C|CIDFontType0C|OpenType)$/.test(sub.decodeText()))) continue;
    const data = decodeStreamBytes(obj);
    if (!data) continue;
    for (const lit of literals) if (bytesContain(data, lit)) { streamHits++; leaks.push({ where: 'stream', target: 'literal', sample: cut(lit) }); }
    // Textual non-content streams (XMP, scripts): the patterns themselves.
    const isXml = obj.dict.lookup(PDFName.of('Type')) === PDFName.of('Metadata');
    if (isXml) {
      const text = latin1.decode(data);
      for (const t of targets) if (findMatches(t, text).length) leaks.push({ where: 'stream', target: t.id, sample: 'metadata' });
    }
  }
  checks.fileBytes = fileHits ? `${fileHits} hit(s)` : 'clean';
  checks.decodedStreams = streamHits ? `${streamHits} hit(s)` : 'clean';

  // 2. String objects everywhere (annotations, form values, outlines, names).
  let stringHits = 0;
  const seen = new Set<unknown>();
  const visit = (o: unknown) => {
    if (!o || seen.has(o)) return;
    if (o instanceof PDFString || o instanceof PDFHexString) {
      let text = '';
      try { text = o.decodeText(); } catch { return; }
      for (const t of targets) if (findMatches(t, text).length) { stringHits++; leaks.push({ where: 'string', target: t.id, sample: cut(text) }); }
      return;
    }
    seen.add(o);
    if (o instanceof PDFDict) o.entries().forEach(([, v]) => visit(v instanceof PDFDict || v instanceof PDFArray ? v : doc.context.lookup(v as never)));
    else if (o instanceof PDFArray) o.asArray().forEach(v => visit(doc.context.lookup(v)));
    else if (o instanceof PDFStream) visit(o.dict);
  };
  visit(doc.catalog);
  for (const page of doc.getPages()) visit(page.node);
  checks.strings = stringHits ? `${stringHits} hit(s)` : 'clean';

  // 3. The page text as a reader would extract it (all glyphs, visible or hidden, inside form XObjects too).
  let textHits = 0;
  const pageContents: Uint8Array[] = [];
  for (let i = 0; i < doc.getPageCount(); i++) {
    const pt = await readPage(doc, i);
    pageContents.push(pt.page.bytes);
    for (const compact of [false, true]) {
      const { text } = textView(pt.glyphs, compact);
      for (const t of targets) if (findMatches(t, text).length) { textHits++; leaks.push({ where: 'text', target: t.id, page: i + 1, sample: 'page text' }); }
    }
    // Annotation appearance text (literal strings in their streams).
    for (const ref of doc.getPages()[i].node.Annots()?.asArray() ?? []) {
      const d = doc.context.lookup(ref);
      if (!(d instanceof PDFDict)) continue;
      const ap = d.lookup(PDFName.of('AP'));
      const n = ap instanceof PDFDict ? ap.lookup(PDFName.of('N')) : undefined;
      const streams: PDFStream[] = n instanceof PDFStream ? [n] : n instanceof PDFDict ? n.entries().map(([, v]) => doc.context.lookup(v as never)).filter((x): x is PDFStream => x instanceof PDFStream) : [];
      for (const s of streams) {
        const data = decodeStream(s);
        if (!data) continue;
        let joined = '';
        for (const op of parseContent(data)) for (const a of op.operands) if (a.t === 'str') joined += latin1.decode(a.bytes);
        for (const t of targets) if (findMatches(t, joined).length) { textHits++; leaks.push({ where: 'annotation', target: t.id, page: i + 1, sample: 'appearance' }); }
      }
    }
  }
  checks.pageText = textHits ? `${textHits} hit(s)` : 'clean';

  // 3b. Images that sat under a redaction must not be reachable from anywhere in the output.
  const forbidden = new Set(options.forbiddenImages ?? []);
  let reusedHits = 0;
  if (forbidden.size) {
    const reachable = new Set<unknown>();
    const stack: unknown[] = [doc.context.trailerInfo.Root];
    while (stack.length) {
      const o = stack.pop();
      if (o instanceof PDFRef) {
        if (reachable.has(o)) continue;
        reachable.add(o);
        if (forbidden.has(`${o.objectNumber} ${o.generationNumber}`)) { reusedHits++; leaks.push({ where: 'image', target: 'original image', sample: `object ${o.objectNumber} still reachable` }); }
        stack.push(doc.context.lookup(o));
      } else if (o instanceof PDFDict) o.entries().forEach(([, v]) => stack.push(v));
      else if (o instanceof PDFArray) o.asArray().forEach(v => stack.push(v));
      else if (o instanceof PDFStream) stack.push(o.dict);
    }
  }

  // 4. An independent reader (PDF.js text extraction), and 5. OCR of the rendered page.
  const platform = options.platform;
  if (platform) {
    const pdf = await platform.loadPdf(bytes);
    let pdfjsHits = 0;
    let ocrHits = 0;
    let ocrPages = 0;
    let imageHits = 0;
    let imageNote = '';
    const ocrMode = options.ocr ?? 'matches';
    const service = options.ocrService ?? (ocrMode === 'off' ? undefined : createOcrService(platform, { maxWorkers: 2 }));
    try {
      for (let p = 1; p <= pdf.numPages; p++) {
        const page = await pdf.getPage(p);
        const content = await page.getTextContent();
        const items = (content.items as { str?: string }[]).map(i => i.str ?? '');
        for (const joined of [items.join(' '), items.join('')]) {
          for (const t of targets) if (findMatches(t, joined).length) { pdfjsHits++; leaks.push({ where: 'pdfjs-text', target: t.id, page: p, sample: 'page text' }); }
        }
        const wantOcr = ocrMode === 'all' || (ocrMode === 'matches' && (options.redactedPages ?? []).includes(p));
        if (service && wantOcr) {
          ocrPages++;
          const { words } = await service.ocrPage(page, { dpi: options.ocrDpi ?? 200, psm: 11 });
          // Also the content area alone, in several layouts: a page-wide read misses small text on a big page.
          const [passes] = await readPixels(platform, service, page, [undefined]);
          const texts = [words, ...(passes ?? [])].flatMap(ws => [ws.map(w => w.text).join(' '), ws.map(w => w.text).join('')]);
          for (const joined of texts) for (const t of targets) if (findMatches(t, joined).length) { ocrHits++; leaks.push({ where: 'ocr', target: t.id, page: p, sample: 'OCR text' }); }
          for (const lit of literals) if (texts.some(x => x.includes(lit))) { ocrHits++; leaks.push({ where: 'ocr', target: 'literal', page: p, sample: cut(lit) }); }
        }
        page.cleanup();
      }
      // 5. Every image in the file, whatever the pages paint: decoded alone and read.
      const sources = [...imageObjects(doc)];
      const inline = inlineImagesInFile(doc, pageContents);
      sources.push(...inline.images);
      const isHit = (texts: string[]) => texts.some(t => targets.some(tg => findMatches(tg, t).length > 0) || literals.some(l => t.includes(l)));
      const res = await checkImages(platform, ocrMode === 'off' ? undefined : service, sources, isHit);
      for (const h of res.hits) { imageHits++; leaks.push({ where: 'image', target: 'ocr', sample: h.label }); }
      const bad = res.undecodable.length + inline.unreadable;
      if (bad && options.pixelRedaction) for (const l of res.undecodable.length ? res.undecodable : ['inline image']) leaks.push({ where: 'image', target: 'undecodable', sample: l });
      imageNote = `${res.total} image(s): ${res.read} read${res.small ? `, ${res.small} too small to read` : ''}${bad ? `, ${bad} could not be decoded` : ''}${ocrMode === 'off' ? ' (OCR off)' : ''}`;
    } finally {
      if (!options.ocrService) await service?.close();
      await pdf.loadingTask.destroy();
    }
    checks.embeddedImages = imageHits || reusedHits || (options.pixelRedaction && imageNote.includes('could not be decoded')) ? `${imageHits + reusedHits} leak(s); ${imageNote}` : `clean (${imageNote})`;
    checks.pdfjsText = pdfjsHits ? `${pdfjsHits} hit(s)` : 'clean';
    checks.ocr = ocrMode === 'off' ? 'skipped' : ocrHits ? `${ocrHits} hit(s) on ${ocrPages} page(s)` : `clean (${ocrPages} page(s) read)`;
  } else {
    checks.embeddedImages = reusedHits ? `${reusedHits} original image(s) still reachable` : 'skipped (no platform)';
    checks.pdfjsText = 'skipped (no platform)';
    checks.ocr = 'skipped (no platform)';
  }
  return { ok: leaks.length === 0, leaks, checks };
}
