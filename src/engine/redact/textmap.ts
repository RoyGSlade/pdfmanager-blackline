/**
 * Follows text and images through a page's content streams (and the form
 * XObjects they draw), recording every glyph with its characters and its box,
 * and rewrites the streams with chosen glyphs taken out. Edits touch only the
 * show-text operations that need it; every other byte stays as it was.
 *
 * Boxes are in PDF user space of the page (origin bottom-left, y up).
 */
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, decodePDFRawStream } from 'pdf-lib';
import { readFont, loadStandardFonts, type FontInfo } from './fonts';
import { applyReplacements, hexString, parseContent, type Op, type Operand } from './tokenizer';

type Mat = [number, number, number, number, number, number];
const IDENT: Mat = [1, 0, 0, 1, 0, 0];
/** Column convention: apply b first, then a. */
const mul = (a: Mat, b: Mat): Mat => [
  a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
  a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5],
];
const apply = (m: Mat, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

const N = (n: string) => PDFName.of(n);

export interface Glyph {
  container: Container;
  opIndex: number;
  /** Characters this glyph stands for ('' if unknown). */
  text: string;
  bytes: Uint8Array;
  /** [x0, y0, x1, y1] in user space. */
  box: [number, number, number, number];
  /** Baseline height in user space, and the font size in user space. */
  baseline: number;
  size: number;
  /** The TJ number that advances the pen as this glyph did (used when the glyph is removed). */
  comp: number;
  /** False for invisible text (render mode 3, the hidden layer of scanned pages). */
  visible: boolean;
}

export type ShowItem = Glyph | { adj: number };

export interface ImagePaint {
  container: Container; opIndex: number; box: [number, number, number, number];
  /** The image object when it is an XObject (absent for inline images), and its name in the container's resources. */
  ref?: PDFRef; name?: string;
}

/** A path painted with fill/stroke (or a shading): the operations that built and painted it, and where it lands. */
export interface PathPaint {
  container: Container;
  /** First construction operation and the painting operation. */
  startOp: number; endOp: number;
  /** True when the same path also set a clip (the geometry is kept, only the painting is dropped). */
  clip: boolean;
  box: [number, number, number, number];
}

export interface Container {
  kind: 'page' | 'form';
  bytes: Uint8Array;
  ops: Op[];
  /** Resources in effect (own or inherited). */
  resources: PDFDict | undefined;
  /** For forms: the stream and its name in the parent's resources. */
  stream?: PDFRawStream;
  name?: string;
  parent?: Container;
  children: { opIndex: number; container: Container }[];
  shows: Map<number, { op: string; items: ShowItem[] }>;
  images: ImagePaint[];
  paths: PathPaint[];
}

export interface PageText {
  page: Container;
  glyphs: Glyph[];
  images: ImagePaint[];
  paths: PathPaint[];
}

interface TextState {
  font?: FontInfo; size: number; tc: number; tw: number; th: number; tl: number; ts: number; tr: number;
}
interface GState { ctm: Mat; text: TextState; lw: number }

function decode(stream: unknown): Uint8Array {
  try {
    if (stream instanceof PDFRawStream) return decodePDFRawStream(stream).decode();
    if (stream instanceof PDFStream) return stream.getContents();
  } catch { /* an undecodable stream has no operations */ }
  return new Uint8Array();
}

function pageBytes(doc: PDFDocument, contents: unknown): Uint8Array {
  const parts: Uint8Array[] = [];
  const add = (obj: unknown) => {
    const o = obj instanceof PDFRef ? doc.context.lookup(obj) : obj;
    if (o instanceof PDFArray) o.asArray().forEach(add);
    else if (o instanceof PDFStream) parts.push(decode(o));
  };
  add(contents);
  const total = parts.reduce((s, p) => s + p.length + 1, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; out[at++] = 10; }
  return out;
}

const numOf = (o: Operand | undefined) => (o && o.t === 'num' ? o.v : 0);

/** Interprets a page: every glyph, show operation and image. */
export async function readPage(doc: PDFDocument, pageIndex: number): Promise<PageText> {
  await loadStandardFonts();
  const leaf = doc.getPages()[pageIndex].node;
  const resources = leaf.Resources() as PDFDict | undefined;
  const root: Container = {
    kind: 'page', bytes: pageBytes(doc, leaf.get(N('Contents'))), ops: [], resources, children: [], shows: new Map(), images: [], paths: [],
  };
  root.ops = parseContent(root.bytes);
  const glyphs: Glyph[] = [];
  const images: ImagePaint[] = [];
  const paths: PathPaint[] = [];
  const fontCache = new Map<PDFDict, FontInfo>();
  const initial: GState = { ctm: IDENT, lw: 1, text: { size: 0, tc: 0, tw: 0, th: 1, tl: 0, ts: 0, tr: 0 } };
  run(doc, root, initial, 0, new Set(), glyphs, images, paths, fontCache);
  return { page: root, glyphs, images, paths };
}

function run(doc: PDFDocument, c: Container, start: GState, depth: number, active: Set<PDFRawStream>, glyphs: Glyph[], images: ImagePaint[], paths: PathPaint[], fontCache: Map<PDFDict, FontInfo>) {
  let gs: GState = { ctm: start.ctm, lw: start.lw, text: { ...start.text } };
  const stack: GState[] = [];
  let tm: Mat = IDENT, tlm: Mat = IDENT;
  // The path under construction: its bounding box (user space), its first operation, whether it also clips.
  let pb: [number, number, number, number] | undefined;
  let pStart = -1, pClip = false;
  const pt = (x: number, y: number) => {
    const [px, py] = apply(gs.ctm, x, y);
    pb = pb ? [Math.min(pb[0], px), Math.min(pb[1], py), Math.max(pb[2], px), Math.max(pb[3], py)] : [px, py, px, py];
  };
  const endPath = () => { pb = undefined; pStart = -1; pClip = false; };
  const paint = (opIndex: number, stroke: boolean) => {
    if (pb) {
      const scale = Math.sqrt(Math.abs(gs.ctm[0] * gs.ctm[3] - gs.ctm[1] * gs.ctm[2])) || 1;
      const e = stroke ? Math.max(gs.lw, 0.5) * scale / 2 : 0;
      const rec: PathPaint = { container: c, startOp: pStart, endOp: opIndex, clip: pClip, box: [pb[0] - e, pb[1] - e, pb[2] + e, pb[3] + e] };
      c.paths.push(rec); paths.push(rec);
    }
    endPath();
  };
  c.ops.forEach((o, opIndex) => {
    const a = o.operands;
    switch (o.op) {
      case 'q': stack.push({ ctm: gs.ctm, lw: gs.lw, text: { ...gs.text } }); break;
      case 'Q': { const s = stack.pop(); if (s) gs = s; break; }
      case 'cm': gs = { ctm: mul(gs.ctm, [numOf(a[0]), numOf(a[1]), numOf(a[2]), numOf(a[3]), numOf(a[4]), numOf(a[5])]), lw: gs.lw, text: gs.text }; break;
      case 'w': gs.lw = numOf(a[0]); break;
      case 'm': case 'l': if (pStart < 0) pStart = opIndex; pt(numOf(a[0]), numOf(a[1])); break;
      case 'c': if (pStart < 0) pStart = opIndex; pt(numOf(a[0]), numOf(a[1])); pt(numOf(a[2]), numOf(a[3])); pt(numOf(a[4]), numOf(a[5])); break;
      case 'v': case 'y': if (pStart < 0) pStart = opIndex; pt(numOf(a[0]), numOf(a[1])); pt(numOf(a[2]), numOf(a[3])); break;
      case 're': { if (pStart < 0) pStart = opIndex; const x = numOf(a[0]), y = numOf(a[1]), w = numOf(a[2]), h = numOf(a[3]); pt(x, y); pt(x + w, y); pt(x, y + h); pt(x + w, y + h); break; }
      case 'h': break;
      case 'W': case 'W*': pClip = true; break;
      case 'n': endPath(); break;
      case 'S': case 's': case 'B': case 'B*': case 'b': case 'b*': paint(opIndex, true); break;
      case 'f': case 'F': case 'f*': paint(opIndex, false); break;
      case 'sh': {
        // A shading fills the current clip, which is not tracked: treat it as covering everything.
        const rec: PathPaint = { container: c, startOp: opIndex, endOp: opIndex, clip: false, box: [-1e9, -1e9, 1e9, 1e9] };
        c.paths.push(rec); paths.push(rec);
        break;
      }
      case 'BT': tm = IDENT; tlm = IDENT; break;
      case 'Tf': {
        const name = a[0]?.t === 'name' ? a[0].v : '';
        gs.text.size = numOf(a[1]);
        const fonts = c.resources?.lookup(N('Font'));
        const fd = fonts instanceof PDFDict ? fonts.lookup(N(name)) : undefined;
        if (fd instanceof PDFDict) {
          let info = fontCache.get(fd);
          if (!info) { info = readFont(doc, fd); fontCache.set(fd, info); }
          gs.text.font = info;
        } else gs.text.font = undefined;
        break;
      }
      case 'Tc': gs.text.tc = numOf(a[0]); break;
      case 'Tw': gs.text.tw = numOf(a[0]); break;
      case 'Tz': gs.text.th = numOf(a[0]) / 100; break;
      case 'TL': gs.text.tl = numOf(a[0]); break;
      case 'Ts': gs.text.ts = numOf(a[0]); break;
      case 'Tr': gs.text.tr = numOf(a[0]); break;
      case 'Td': tlm = mul(tlm, [1, 0, 0, 1, numOf(a[0]), numOf(a[1])]); tm = tlm; break;
      case 'TD': gs.text.tl = -numOf(a[1]); tlm = mul(tlm, [1, 0, 0, 1, numOf(a[0]), numOf(a[1])]); tm = tlm; break;
      case 'Tm': tlm = [numOf(a[0]), numOf(a[1]), numOf(a[2]), numOf(a[3]), numOf(a[4]), numOf(a[5])]; tm = tlm; break;
      case 'T*': tlm = mul(tlm, [1, 0, 0, 1, 0, -gs.text.tl]); tm = tlm; break;
      case 'Tj': case 'TJ': case "'": case '"': {
        if (o.op === "'" || o.op === '"') { tlm = mul(tlm, [1, 0, 0, 1, 0, -gs.text.tl]); tm = tlm; }
        if (o.op === '"') { gs.text.tw = numOf(a[0]); gs.text.tc = numOf(a[1]); }
        const items: ShowItem[] = [];
        const showItem = (x: Operand) => {
          if (x.t === 'str') {
            const f = gs.text.font;
            const step = f?.codeBytes ?? 1;
            for (let i = 0; i + step <= x.bytes.length; i += step) {
              const code = step === 2 ? (x.bytes[i] << 8) | x.bytes[i + 1] : x.bytes[i];
              const t = gs.text;
              const w = (f ? f.width(code) : 500) / 1000;
              const spaceExtra = step === 1 && code === 32 ? t.tw : 0;
              const adv = (w * t.size + t.tc + spaceExtra) * t.th;
              const full = mul(gs.ctm, tm);
              const y0 = t.ts + (f?.descent ?? -0.2) * t.size, y1 = t.ts + (f?.ascent ?? 0.8) * t.size;
              const p = [apply(full, 0, y0), apply(full, w * t.size * t.th, y0), apply(full, 0, y1), apply(full, w * t.size * t.th, y1)];
              const xs = p.map(q => q[0]), ys = p.map(q => q[1]);
              const base = apply(full, 0, t.ts);
              const scaleY = Math.hypot(full[2], full[3]) || 1;
              const g: Glyph = {
                container: c, opIndex, text: f ? f.unicode(code) : (code >= 32 && code < 127 ? String.fromCharCode(code) : ''),
                bytes: x.bytes.slice(i, i + step), box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
                baseline: base[1], size: t.size * scaleY, comp: t.size ? -((w * t.size + t.tc + spaceExtra) * 1000) / t.size : 0, visible: t.tr !== 3,
              };
              items.push(g);
              glyphs.push(g);
              tm = mul(tm, [1, 0, 0, 1, adv, 0]);
            }
          } else if (x.t === 'num') {
            items.push({ adj: x.v });
            tm = mul(tm, [1, 0, 0, 1, (-x.v / 1000) * gs.text.size * gs.text.th, 0]);
          }
        };
        const arg = o.op === '"' ? a[2] : a[0];
        if (arg) { if (arg.t === 'arr') arg.items.forEach(showItem); else showItem(arg); }
        c.shows.set(opIndex, { op: o.op, items });
        break;
      }
      case 'Do': {
        const name = a[0]?.t === 'name' ? a[0].v : '';
        const xobjs = c.resources?.lookup(N('XObject'));
        const x = xobjs instanceof PDFDict ? xobjs.lookup(N(name)) : undefined;
        if (!(x instanceof PDFRawStream)) break;
        const subtype = x.dict.lookup(N('Subtype'));
        if (subtype === N('Image')) {
          const corners = [apply(gs.ctm, 0, 0), apply(gs.ctm, 1, 0), apply(gs.ctm, 0, 1), apply(gs.ctm, 1, 1)];
          const ref = xobjs instanceof PDFDict ? xobjs.get(N(name)) : undefined;
          const paint: ImagePaint = { container: c, opIndex, ref: ref instanceof PDFRef ? ref : undefined, name, box: [Math.min(...corners.map(q => q[0])), Math.min(...corners.map(q => q[1])), Math.max(...corners.map(q => q[0])), Math.max(...corners.map(q => q[1]))] };
          c.images.push(paint); images.push(paint);
        } else if (subtype === N('Form') && depth < 8 && !active.has(x)) {
          const m = x.dict.lookup(N('Matrix'));
          const mat: Mat = m instanceof PDFArray && m.size() >= 6 ? (m.asArray().slice(0, 6).map(v => (doc.context.lookup(v) as PDFNumber).asNumber()) as Mat) : IDENT;
          const own = x.dict.lookup(N('Resources'));
          const child: Container = {
            kind: 'form', bytes: decode(x), ops: [], resources: own instanceof PDFDict ? own : c.resources, stream: x, name, parent: c, children: [], shows: new Map(), images: [], paths: [],
          };
          child.ops = parseContent(child.bytes);
          c.children.push({ opIndex, container: child });
          active.add(x);
          run(doc, child, { ctm: mul(gs.ctm, mat), lw: gs.lw, text: gs.text }, depth + 1, active, glyphs, images, paths, fontCache);
          active.delete(x);
        }
        break;
      }
      case 'BI': {
        const corners = [apply(gs.ctm, 0, 0), apply(gs.ctm, 1, 0), apply(gs.ctm, 0, 1), apply(gs.ctm, 1, 1)];
        const paint: ImagePaint = { container: c, opIndex, box: [Math.min(...corners.map(q => q[0])), Math.min(...corners.map(q => q[1])), Math.max(...corners.map(q => q[0])), Math.max(...corners.map(q => q[1]))] };
        c.images.push(paint); images.push(paint);
        break;
      }
      default: break;
    }
  });
}

/** The page's text as a string, with a glyph index for every character (or -1 for spaces and line breaks added between glyphs). */
export interface TextView { text: string; map: number[] }

export function textView(glyphs: Glyph[], compact: boolean): TextView {
  let text = '';
  const map: number[] = [];
  let prev: Glyph | undefined;
  glyphs.forEach((g, i) => {
    if (prev) {
      const sameLine = Math.abs(g.baseline - prev.baseline) <= 0.5 * Math.max(g.size, prev.size, 1);
      const gap = g.box[0] - prev.box[2];
      if (!sameLine || gap < -0.5 * Math.max(g.size, 1)) { text += '\n'; map.push(-1); }
      else if (!compact && gap > 0.25 * Math.max(g.size, 1)) { text += ' '; map.push(-1); }
    }
    const t = g.text === '' ? '�' : g.text;
    for (const ch of t) { text += ch; map.push(i); }
    prev = g;
  });
  return { text, map };
}

export interface RewriteOptions {
  /** Glyphs to take out. */
  remove: Set<Glyph>;
  /** Image paints to take out. */
  removeImages?: Set<ImagePaint>;
  /** Path paints to take out (their construction operations go too, unless they also clip). */
  removePaths?: Set<PathPaint>;
  /** With removeImages: also drop every image object from the resources of the page and of each form that lost an image paint. */
  dropImageResources?: boolean;
  /** Extra XObjects to add to the page's resources (name -> object). */
  addXObjects?: Record<string, PDFRef>;
  /** Text to put at the very start of the page content (inside its own q/Q). */
  prepend?: string;
  /** Text to put at the very end of the page content. */
  append?: string;
}

const fmt = (n: number) => String(Math.round(n * 1000) / 1000);

/** Space kept on each side of a removed run, in points. The black box is padded by the same amount. */
export const RUN_PAD = 1.5;

function showText(shows: { op: string; items: ShowItem[] }, remove: Set<Glyph>, original: Op): string | undefined {
  const items = shows.items;
  if (!items.some(i => 'bytes' in i && remove.has(i))) return undefined;
  const parts: string[] = [];
  let cur: number[] = [];
  let pending = 0;
  // A removed run becomes ONE displacement that ends at the edge of the (padded) black box, not a gap that
  // equals the exact advance of the glyphs that were there.
  let run = 0, runPad = 0, inRun = false;
  const endRun = () => { if (inRun) { pending += run - runPad; run = 0; runPad = 0; inRun = false; } };
  const flush = () => { if (cur.length) { parts.push(hexString(cur)); cur = []; } };
  for (const item of items) {
    if ('adj' in item) { if (inRun) run += item.adj; else pending += item.adj; continue; }
    if (remove.has(item)) {
      inRun = true;
      run += item.comp;
      // Both sides of the box, converted from points to thousandths of the text size.
      runPad = Math.max(runPad, item.size ? (2 * RUN_PAD * 1000) / item.size : 0);
      continue;
    }
    endRun();
    if (pending !== 0) { flush(); parts.push(fmt(pending)); pending = 0; }
    cur.push(...item.bytes);
  }
  endRun();
  flush();
  if (pending !== 0) parts.push(fmt(pending));
  const arr = `[${parts.join(' ')}] TJ`;
  if (shows.op === "'") return `T* ${arr}`;
  if (shows.op === '"') return `${fmt(numOf(original.operands[0]))} Tw ${fmt(numOf(original.operands[1]))} Tc T* ${arr}`;
  return arr;
}

/**
 * Writes the edited streams into the document. Returns true when anything
 * changed. Edited form XObjects are cloned, so another page that draws the
 * same form is not touched.
 */
export function rewritePage(doc: PDFDocument, pageIndex: number, pt: PageText, options: RewriteOptions): boolean {
  const leaf = doc.getPages()[pageIndex].node;
  const ctx = doc.context;
  const ownResources = new Map<Container, PDFDict>();
  const own = (c: Container): PDFDict => {
    let r = ownResources.get(c);
    if (r) return r;
    const base = c.resources;
    r = ctx.obj({}) as PDFDict;
    if (base) for (const [k, v] of base.entries()) r.set(k, v);
    const xo = base?.lookup(N('XObject'));
    const xoCopy = ctx.obj({}) as PDFDict;
    if (xo instanceof PDFDict) for (const [k, v] of xo.entries()) xoCopy.set(k, v);
    r.set(N('XObject'), xoCopy);
    ownResources.set(c, r);
    return r;
  };

  const write = (c: Container): PDFRef | 'page' | undefined => {
    const replacements: { start: number; end: number; text: string }[] = [];
    let changed = false;
    for (const { opIndex, container: child } of c.children) {
      const ref = write(child);
      if (ref && ref !== 'page') {
        (own(c).lookup(N('XObject')) as PDFDict).set(N(child.name ?? ''), ref);
        changed = true;
      }
    }
    for (const [opIndex, shows] of c.shows) {
      const op = c.ops[opIndex];
      const text = showText(shows, options.remove, op);
      if (text !== undefined) { replacements.push({ start: op.start, end: op.end, text }); changed = true; }
    }
    let imagesRemoved = false;
    if (options.removeImages) {
      for (const img of c.images) if (options.removeImages.has(img)) { const op = c.ops[img.opIndex]; replacements.push({ start: op.start, end: op.end, text: ' ' }); changed = true; imagesRemoved = true; }
    }
    if (options.removePaths) {
      for (const path of c.paths) {
        if (!options.removePaths.has(path)) continue;
        const last = c.ops[path.endOp];
        if (path.clip) replacements.push({ start: last.start, end: last.end, text: 'n' });
        else replacements.push({ start: c.ops[path.startOp].start, end: last.end, text: ' ' });
        changed = true;
      }
    }
    // The pictures are gone from the content: they must not stay in the resources either (nothing may point at them).
    if (options.dropImageResources && (imagesRemoved || c.kind === 'page')) {
      const xo = own(c).lookup(N('XObject'));
      if (xo instanceof PDFDict) {
        for (const [k, v] of xo.entries()) {
          const target = ctx.lookup(v as never);
          if (target instanceof PDFStream && target.dict.lookup(N('Subtype')) === N('Image')) { xo.delete(k); changed = true; }
        }
      }
    }
    if (c.kind === 'page' && options.addXObjects) {
      const xo = own(c).lookup(N('XObject')) as PDFDict;
      for (const [k, v] of Object.entries(options.addXObjects)) xo.set(N(k), v);
      changed = true;
    }
    if (c.kind === 'page') {
      if (!changed && !options.prepend && !options.append) return undefined;
      let bytes = replacements.length ? applyReplacements(c.bytes, replacements) : c.bytes;
      const enc = new TextEncoder();
      if (options.prepend || options.append) {
        // Wrap the original in q ... Q so whatever transform it leaves behind cannot move what is added after it.
        const head = enc.encode((options.prepend ? `q ${options.prepend} Q\n` : '') + (options.append ? 'q\n' : ''));
        const tail = enc.encode((options.append ? `\nQ\nq ${options.append} Q\n` : ''));
        const out = new Uint8Array(head.length + bytes.length + tail.length);
        out.set(head, 0); out.set(bytes, head.length); out.set(tail, head.length + bytes.length);
        bytes = out;
      }
      leaf.set(N('Contents'), ctx.register(ctx.flateStream(bytes)));
      const r = ownResources.get(c);
      if (r) leaf.set(N('Resources'), r);
      return 'page';
    }
    if (!changed) return undefined;
    const bytes = replacements.length ? applyReplacements(c.bytes, replacements) : c.bytes;
    const dict: Record<string, unknown> = {};
    for (const [k, v] of c.stream!.dict.entries()) {
      const key = k.decodeText();
      if (key === 'Length' || key === 'Filter' || key === 'DecodeParms') continue;
      dict[key] = v;
    }
    const stream = ctx.flateStream(bytes, dict as never);
    const r = ownResources.get(c);
    if (r) stream.dict.set(N('Resources'), r);
    return ctx.register(stream);
  };
  return write(pt.page) === 'page';
}

export { N as pdfName };
