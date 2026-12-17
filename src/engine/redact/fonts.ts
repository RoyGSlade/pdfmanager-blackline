/**
 * Just enough font reading to follow text through a content stream: how many
 * bytes make one glyph, how wide it is, and which characters it stands for.
 */
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, PDFString, StandardFonts, decodePDFRawStream } from 'pdf-lib';

export interface FontInfo {
  /** Bytes per character code: 1 for simple fonts, 2 for CID fonts. */
  codeBytes: 1 | 2;
  /** Glyph width in 1/1000 em. */
  width(code: number): number;
  /** Characters this code stands for ('' when unknown). */
  unicode(code: number): string;
  ascent: number;
  descent: number;
}

const N = (n: string) => PDFName.of(n);

const WIN_ANSI_HIGH: Record<number, string> = {
  0x80: '€', 0x82: '‚', 0x83: 'ƒ', 0x84: '„', 0x85: '…', 0x86: '†', 0x87: '‡', 0x88: 'ˆ', 0x89: '‰', 0x8a: 'Š', 0x8b: '‹', 0x8c: 'Œ',
  0x8e: 'Ž', 0x91: '‘', 0x92: '’', 0x93: '“', 0x94: '”', 0x95: '•', 0x96: '–', 0x97: '—', 0x98: '˜', 0x99: '™', 0x9a: 'š', 0x9b: '›',
  0x9c: 'œ', 0x9e: 'ž', 0x9f: 'Ÿ',
};

const GLYPH_NAMES: Record<string, string> = {
  space: ' ', exclam: '!', quotedbl: '"', numbersign: '#', dollar: '$', percent: '%', ampersand: '&', quotesingle: "'", quoteright: '’', quoteleft: '‘',
  parenleft: '(', parenright: ')', asterisk: '*', plus: '+', comma: ',', hyphen: '-', minus: '-', period: '.', slash: '/', zero: '0', one: '1', two: '2', three: '3', four: '4',
  five: '5', six: '6', seven: '7', eight: '8', nine: '9', colon: ':', semicolon: ';', less: '<', equal: '=', greater: '>', question: '?', at: '@', bracketleft: '[',
  backslash: '\\', bracketright: ']', underscore: '_', grave: '`', braceleft: '{', bar: '|', braceright: '}', asciitilde: '~', bullet: '•', endash: '–', emdash: '—',
  fi: 'fi', fl: 'fl', ff: 'ff',
};

function glyphNameToUnicode(name: string): string {
  if (name.length === 1) return name;
  if (GLYPH_NAMES[name] !== undefined) return GLYPH_NAMES[name];
  const uni = /^uni([0-9A-Fa-f]{4})$/.exec(name);
  if (uni) return String.fromCharCode(parseInt(uni[1], 16));
  return '';
}

export function decodeStream(stream: unknown): Uint8Array | undefined {
  try {
    if (stream instanceof PDFRawStream) return decodePDFRawStream(stream).decode();
    if (stream instanceof PDFStream) return stream.getContents();
  } catch { /* an undecodable stream gives no text */ }
  return undefined;
}

function parseToUnicode(bytes: Uint8Array): Map<number, string> {
  const text = new TextDecoder('latin1').decode(bytes);
  const map = new Map<number, string>();
  const utf16 = (hex: string) => {
    let s = '';
    for (let i = 0; i + 3 < hex.length + 1; i += 4) s += String.fromCharCode(parseInt(hex.slice(i, i + 4).padEnd(4, '0'), 16));
    return s;
  };
  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const m of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) map.set(parseInt(m[1], 16), utf16(m[2]));
  }
  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const m of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(<[0-9A-Fa-f]+>|\[[^\]]*\])/g)) {
      const lo = parseInt(m[1], 16), hi = parseInt(m[2], 16);
      if (hi - lo > 70000) continue;
      if (m[3].startsWith('[')) {
        const items = [...m[3].matchAll(/<([0-9A-Fa-f]+)>/g)].map(x => utf16(x[1]));
        for (let c = lo; c <= hi && c - lo < items.length; c++) map.set(c, items[c - lo]);
      } else {
        const base = m[3].slice(1, -1);
        const first = utf16(base);
        for (let c = lo; c <= hi; c++) {
          const chars = [...first];
          const last = chars.pop() ?? '';
          map.set(c, chars.join('') + String.fromCharCode(last.charCodeAt(0) + (c - lo)));
        }
      }
    }
  }
  return map;
}

let standardWidths: Map<string, (code: number) => number> | undefined;
let standardReady: Promise<void> | undefined;

/** Loads width tables for the 14 standard fonts once (pdf-lib carries their metrics). */
export function loadStandardFonts(): Promise<void> {
  standardReady ??= (async () => {
    standardWidths = new Map();
    const doc = await PDFDocument.create();
    const all: [string, StandardFonts][] = [
      ['Helvetica', StandardFonts.Helvetica], ['Helvetica-Bold', StandardFonts.HelveticaBold], ['Helvetica-Oblique', StandardFonts.HelveticaOblique], ['Helvetica-BoldOblique', StandardFonts.HelveticaBoldOblique],
      ['Times-Roman', StandardFonts.TimesRoman], ['Times-Bold', StandardFonts.TimesRomanBold], ['Times-Italic', StandardFonts.TimesRomanItalic], ['Times-BoldItalic', StandardFonts.TimesRomanBoldItalic],
      ['Courier', StandardFonts.Courier], ['Courier-Bold', StandardFonts.CourierBold], ['Courier-Oblique', StandardFonts.CourierOblique], ['Courier-BoldOblique', StandardFonts.CourierBoldOblique],
    ];
    for (const [name, std] of all) {
      const font = await doc.embedFont(std);
      const table: number[] = [];
      for (let c = 0; c < 256; c++) {
        try { table[c] = font.widthOfTextAtSize(String.fromCharCode(c), 1000); } catch { table[c] = 500; }
      }
      standardWidths.set(name, code => table[code] ?? 500);
    }
  })();
  return standardReady;
}

function standardKey(baseFont: string): string {
  const n = baseFont.replace(/^[A-Z]{6}\+/, '').toLowerCase();
  const bold = /bold|black|heavy/.test(n), italic = /italic|oblique/.test(n);
  if (/courier|mono/.test(n)) return `Courier${bold ? (italic ? '-BoldOblique' : '-Bold') : italic ? '-Oblique' : ''}`;
  if (/times|serif|georgia|garamond|palatino|minion/.test(n) && !/sans/.test(n)) return bold ? (italic ? 'Times-BoldItalic' : 'Times-Bold') : italic ? 'Times-Italic' : 'Times-Roman';
  return bold ? (italic ? 'Helvetica-BoldOblique' : 'Helvetica-Bold') : italic ? 'Helvetica-Oblique' : 'Helvetica';
}

const num = (doc: PDFDocument, v: unknown): number | undefined => {
  const r = v instanceof PDFRef ? doc.context.lookup(v) : v;
  return r instanceof PDFNumber ? r.asNumber() : undefined;
};

/** Reads a font dictionary into what the interpreter needs. Never throws. */
export function readFont(doc: PDFDocument, font: PDFDict): FontInfo {
  try {
    return readFontInner(doc, font);
  } catch {
    return { codeBytes: 1, width: () => 500, unicode: c => (c >= 32 && c < 127 ? String.fromCharCode(c) : ''), ascent: 0.8, descent: -0.2 };
  }
}

function readFontInner(doc: PDFDocument, font: PDFDict): FontInfo {
  const subtype = font.lookup(N('Subtype'));
  const isType0 = subtype === N('Type0');
  const toUni = (() => {
    const tu = font.lookup(N('ToUnicode'));
    const bytes = decodeStream(tu);
    return bytes ? parseToUnicode(bytes) : undefined;
  })();
  let ascent = 0.8, descent = -0.2;
  const readDescriptor = (d: PDFDict | undefined) => {
    const fd = d?.lookup(N('FontDescriptor'));
    if (fd instanceof PDFDict) {
      const a = num(doc, fd.get(N('Ascent'))), de = num(doc, fd.get(N('Descent')));
      if (a && a > 0 && a < 1500) ascent = a / 1000;
      if (de && de < 0 && de > -800) descent = de / 1000;
    }
    return fd instanceof PDFDict ? fd : undefined;
  };

  if (isType0) {
    const desc = font.lookup(N('DescendantFonts'));
    const cid = desc instanceof PDFArray ? desc.lookup(0) : undefined;
    const cidDict = cid instanceof PDFDict ? cid : undefined;
    readDescriptor(cidDict);
    const dw = cidDict ? num(doc, cidDict.get(N('DW'))) ?? 1000 : 1000;
    const widths = new Map<number, number>();
    const w = cidDict?.lookup(N('W'));
    if (w instanceof PDFArray) {
      const items = w.asArray().map(x => (x instanceof PDFRef ? doc.context.lookup(x) : x));
      for (let i = 0; i < items.length;) {
        const first = items[i] instanceof PDFNumber ? (items[i] as PDFNumber).asNumber() : NaN;
        const second = items[i + 1];
        if (second instanceof PDFArray) {
          second.asArray().forEach((v, k) => { const n = num(doc, v); if (n !== undefined) widths.set(first + k, n); });
          i += 2;
        } else if (second instanceof PDFNumber && items[i + 2] instanceof PDFNumber) {
          const last = second.asNumber(), wv = (items[i + 2] as PDFNumber).asNumber();
          for (let c = first; c <= last && c - first < 70000; c++) widths.set(c, wv);
          i += 3;
        } else break;
      }
    }
    return { codeBytes: 2, width: c => widths.get(c) ?? dw, unicode: c => toUni?.get(c) ?? '', ascent, descent };
  }

  const baseFont = (font.lookup(N('BaseFont')) as PDFName | undefined)?.decodeText?.() ?? '';
  const descriptor = readDescriptor(font);
  const first = num(doc, font.get(N('FirstChar'))) ?? 0;
  const widthsArr = font.lookup(N('Widths'));
  const widths: number[] = widthsArr instanceof PDFArray ? widthsArr.asArray().map(v => num(doc, v) ?? 0) : [];
  const missing = descriptor ? num(doc, descriptor.get(N('MissingWidth'))) ?? 0 : 0;
  const std = standardWidths?.get(standardKey(baseFont));
  const width = (c: number) => {
    if (widths.length && c >= first && c - first < widths.length) return widths[c - first] || missing || (std ? std(c) : 500);
    if (std && !widths.length) return std(c);
    return missing || (std ? std(c) : 500);
  };
  // Encoding differences give the glyph names for some codes.
  const differences = new Map<number, string>();
  const enc = font.lookup(N('Encoding'));
  if (enc instanceof PDFDict) {
    const diff = enc.lookup(N('Differences'));
    if (diff instanceof PDFArray) {
      let code = 0;
      for (const item of diff.asArray().map(x => (x instanceof PDFRef ? doc.context.lookup(x) : x))) {
        if (item instanceof PDFNumber) code = item.asNumber();
        else if (item instanceof PDFName) differences.set(code++, item.decodeText());
      }
    }
  }
  const unicode = (c: number) => {
    const mapped = toUni?.get(c);
    if (mapped !== undefined) return mapped;
    const named = differences.get(c);
    if (named !== undefined) return glyphNameToUnicode(named);
    if (c >= 32 && c < 127) return String.fromCharCode(c);
    if (WIN_ANSI_HIGH[c]) return WIN_ANSI_HIGH[c];
    if (c >= 160) return String.fromCharCode(c);
    return '';
  };
  return { codeBytes: 1, width, unicode, ascent, descent };
}

/** Decoded text of a PDF string object. */
export function pdfStringText(v: unknown): string | undefined {
  if (v instanceof PDFString || v instanceof PDFHexString) {
    try { return v.decodeText(); } catch { return undefined; }
  }
  return undefined;
}
