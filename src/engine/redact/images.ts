/**
 * The embedded-images proof. It does not care what a page paints: it takes every
 * image stream in the saved file (and every inline image in page, form and
 * pattern content), renders each one alone on a blank page with PDF.js (which
 * decodes DCT, JPX, JBIG2, CCITT and Flate), and reads it with OCR.
 */
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFObject, PDFRawStream, PDFRef, PDFStream, type PDFContext } from 'pdf-lib';
import type { OcrService } from '../ocr/service';
import { renderPageToCanvas } from '../platform/render';
import type { Platform } from '../platform/types';
import { PDFJS_OPS } from '../layout/document';
import { decodeStream } from './fonts';
import { parseContent, type Operand } from './tokenizer';

const N = (n: string) => PDFName.of(n);

export interface ImageSource {
  /** Human label for reports ("object 12 0", "inline image on page 3"). */
  label: string;
  stream: PDFRawStream;
  ctx: PDFContext;
}

/** Copies an object graph from one context into another (streams keep their encoded bytes). */
function copyObject(src: PDFContext, dst: PDFContext, obj: PDFObject, map: Map<PDFRef, PDFRef>): PDFObject {
  if (obj instanceof PDFRef) {
    const seen = map.get(obj);
    if (seen) return seen;
    const next = dst.nextRef();
    map.set(obj, next);
    const target = src.lookup(obj);
    dst.assign(next, target ? copyObject(src, dst, target, map) : dst.obj(null));
    return next;
  }
  if (obj instanceof PDFRawStream) {
    const dict = copyObject(src, dst, obj.dict, map) as PDFDict;
    return PDFRawStream.of(dict, obj.getContents());
  }
  if (obj instanceof PDFDict) {
    const out = PDFDict.withContext(dst);
    for (const [k, v] of obj.entries()) {
      if (k === N('Parent')) continue;
      out.set(k, copyObject(src, dst, v, map));
    }
    return out;
  }
  if (obj instanceof PDFArray) {
    const out = PDFArray.withContext(dst);
    for (const v of obj.asArray()) out.push(copyObject(src, dst, v, map));
    return out;
  }
  return obj;
}

const FILTER_FULL: Record<string, string> = { AHx: 'ASCIIHexDecode', A85: 'ASCII85Decode', LZW: 'LZWDecode', Fl: 'FlateDecode', RL: 'RunLengthDecode', CCF: 'CCITTFaxDecode', DCT: 'DCTDecode' };
const CS_FULL: Record<string, string> = { G: 'DeviceGray', RGB: 'DeviceRGB', CMYK: 'DeviceCMYK', I: 'Indexed' };
const KEY_FULL: Record<string, string> = { BPC: 'BitsPerComponent', CS: 'ColorSpace', D: 'Decode', DP: 'DecodeParms', F: 'Filter', H: 'Height', IM: 'ImageMask', I: 'Interpolate', W: 'Width' };

function operandToObject(ctx: PDFContext, o: Operand, key: string): PDFObject | undefined {
  switch (o.t) {
    case 'num': return PDFNumber.of(o.v);
    case 'name': {
      const v = key === 'Filter' ? FILTER_FULL[o.v] ?? o.v : key === 'ColorSpace' ? CS_FULL[o.v] ?? o.v : o.v;
      return N(v);
    }
    case 'str': return PDFHexString.of(Array.from(o.bytes, b => b.toString(16).padStart(2, '0')).join(''));
    case 'arr': {
      const arr = PDFArray.withContext(ctx);
      for (const item of o.items) { const x = operandToObject(ctx, item, key); if (!x) return undefined; arr.push(x); }
      return arr;
    }
    case 'other': return o.v === 'true' ? ctx.obj(true) : o.v === 'false' ? ctx.obj(false) : undefined;
    default: return undefined;
  }
}

/** Reads the inline images of one content stream (BI ... ID data EI) as image streams. */
export function inlineImages(ctx: PDFContext, content: Uint8Array, label: string): { images: ImageSource[]; unreadable: number } {
  const images: ImageSource[] = [];
  let unreadable = 0;
  for (const op of parseContent(content)) {
    if (op.op !== 'BI') continue;
    // ... "BI" <dict entries> "ID" <one white-space byte> <data> <white space> "EI"
    let idAt = -1;
    for (let q = op.start; q < op.end - 1; q++) {
      if (content[q] === 0x49 && content[q + 1] === 0x44 && q > op.start && /\s/.test(String.fromCharCode(content[q - 1])) && (q + 2 >= op.end || /\s/.test(String.fromCharCode(content[q + 2])))) { idAt = q; break; }
    }
    if (idAt < 0) { unreadable++; continue; }
    const head = parseContent(new TextEncoder().encode('[' + new TextDecoder('latin1').decode(content.subarray(op.start + 2, idAt)) + '] x'));
    const arr = head[0]?.operands[0];
    const dict = PDFDict.withContext(ctx);
    let ok = arr?.t === 'arr';
    if (arr?.t === 'arr') {
      for (let k = 0; k + 1 < arr.items.length; k += 2) {
        const key = arr.items[k];
        if (key.t !== 'name') { ok = false; break; }
        const full = KEY_FULL[key.v] ?? key.v;
        const val = operandToObject(ctx, arr.items[k + 1], full);
        if (!val) { ok = false; break; }
        dict.set(N(full), val);
      }
    }
    if (!ok) { unreadable++; continue; }
    const dataStart = idAt + 3;
    let dataEnd = op.end - 2; // before "EI"
    while (dataEnd > dataStart && /\s/.test(String.fromCharCode(content[dataEnd - 1]))) dataEnd--;
    dict.set(N('Type'), N('XObject'));
    dict.set(N('Subtype'), N('Image'));
    const data = content.slice(dataStart, Math.max(dataStart, dataEnd));
    dict.set(N('Length'), PDFNumber.of(data.length));
    images.push({ label, stream: PDFRawStream.of(dict, data), ctx });
  }
  return { images, unreadable };
}

export interface ImageCheckResult {
  /** Image objects and inline images examined. */
  total: number;
  /** Read by OCR. */
  read: number;
  /** Too small to hold readable text. */
  small: number;
  /** Could not be decoded or rendered for checking. */
  undecodable: string[];
  /** Images whose OCR text matched. */
  hits: { label: string; texts: string[] }[];
}

const numberOf = (d: PDFDict, key: string) => { const v = d.lookup(N(key)); return v instanceof PDFNumber ? v.asNumber() : 0; };

/** Renders one image alone and returns the canvas, or undefined when it cannot be decoded. */
async function renderAlone(platform: Platform, src: ImageSource): Promise<{ canvas: ReturnType<Platform['createCanvas']>; dpi: number } | undefined> {
  const w = numberOf(src.stream.dict, 'Width'), h = numberOf(src.stream.dict, 'Height');
  if (!(w > 0 && h > 0)) return undefined;
  const mini = await PDFDocument.create();
  const map = new Map<PDFRef, PDFRef>();
  const copy = copyObject(src.ctx, mini.context, src.stream, map);
  const ref = mini.context.register(copy as PDFStream);
  const page = mini.addPage([w, h]);
  const xo = mini.context.obj({ Im0: ref });
  page.node.set(N('Resources'), mini.context.obj({ XObject: xo }));
  page.node.set(N('Contents'), mini.context.register(mini.context.flateStream(`q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`)));
  const bytes = await mini.save({ useObjectStreams: false });
  const pdf = await platform.loadPdf(bytes);
  try {
    const jsPage = await pdf.getPage(1);
    // PDF.js carries on past a picture it cannot decode (it paints nothing), so ask it for the decoded picture itself.
    const list = await jsPage.getOperatorList();
    let seen = 0;
    for (let k = 0; k < list.fnArray.length; k++) {
      const fn = list.fnArray[k];
      if (fn !== PDFJS_OPS.paintImageXObject && fn !== PDFJS_OPS.paintImageMaskXObject && fn !== PDFJS_OPS.paintImageXObjectRepeat && fn !== PDFJS_OPS.paintInlineImageXObject) continue;
      seen++;
      if (fn === PDFJS_OPS.paintInlineImageXObject) continue;
      const id = String((list.argsArray[k] as unknown[])[0]);
      const store = (id.startsWith('g_') ? jsPage.commonObjs : jsPage.objs) as unknown as { get(id: string, cb: (d: unknown) => void): void };
      const data = await new Promise<unknown>(resolve => {
        const timer = setTimeout(() => resolve(undefined), 10000);
        store.get(id, d => { clearTimeout(timer); resolve(d); });
      });
      if (!data) return undefined;
    }
    if (!seen) return undefined;
    const long = Math.max(w, h);
    // Text in small pictures is read bigger; huge scans are read at a size OCR can afford.
    const scale = long < 1000 ? Math.min(3, 1000 / long) : long > 3000 ? 3000 / long : 1;
    const dpi = 72 * scale;
    const canvas = await renderPageToCanvas(platform, jsPage, dpi);
    jsPage.cleanup();
    return { canvas, dpi };
  } finally {
    await pdf.loadingTask.destroy();
  }
}

/**
 * Decodes and reads every image in `sources`. `matches` is called with the OCR
 * text (spaced and unspaced) of each image and says whether it holds a target.
 */
export async function checkImages(platform: Platform, service: OcrService | undefined, sources: ImageSource[], matches: (texts: string[]) => boolean): Promise<ImageCheckResult> {
  const result: ImageCheckResult = { total: sources.length, read: 0, small: 0, undecodable: [], hits: [] };
  for (const src of sources) {
    const w = numberOf(src.stream.dict, 'Width'), h = numberOf(src.stream.dict, 'Height');
    let rendered: Awaited<ReturnType<typeof renderAlone>>;
    try { rendered = await renderAlone(platform, src); } catch { rendered = undefined; }
    if (!rendered) { result.undecodable.push(src.label); continue; }
    if (!service) continue;
    if (w < 24 || h < 12 || w * h < 1500) { result.small++; continue; }
    const words = await service.recognizeCanvas(rendered.canvas, rendered.dpi, { psm: 11 });
    result.read++;
    const texts = [words.map(x => x.text).join(' '), words.map(x => x.text).join('')];
    if (matches(texts)) result.hits.push({ label: src.label, texts: [] });
  }
  return result;
}

/** Every image stream among the file's indirect objects. */
export function imageObjects(doc: PDFDocument): ImageSource[] {
  const out: ImageSource[] = [];
  for (const [ref, o] of doc.context.enumerateIndirectObjects()) {
    if (o instanceof PDFRawStream && o.dict.lookup(N('Subtype')) === N('Image')) out.push({ label: `image object ${ref.objectNumber} ${ref.generationNumber}`, stream: o, ctx: doc.context });
  }
  return out;
}

/** Content streams that can hold inline images: form XObjects, tiling patterns and Type3 glyph procedures are found by decoding them all. */
export function inlineImagesInFile(doc: PDFDocument, pageContents: Uint8Array[]): { images: ImageSource[]; unreadable: number } {
  const images: ImageSource[] = [];
  let unreadable = 0;
  const take = (content: Uint8Array, label: string) => {
    const r = inlineImages(doc.context, content, label);
    images.push(...r.images); unreadable += r.unreadable;
  };
  pageContents.forEach((c, i) => take(c, `inline image on page ${i + 1}`));
  for (const [ref, o] of doc.context.enumerateIndirectObjects()) {
    if (!(o instanceof PDFRawStream)) continue;
    const sub = o.dict.lookup(N('Subtype'));
    const isForm = sub === N('Form') || o.dict.has(N('PatternType'));
    if (!isForm) continue;
    const data = decodeStream(o);
    if (data) take(data, `inline image in object ${ref.objectNumber} ${ref.generationNumber}`);
  }
  return { images, unreadable };
}
