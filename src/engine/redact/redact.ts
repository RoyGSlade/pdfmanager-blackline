/**
 * True redaction. Matching text is removed from the page content (and from the
 * form XObjects and hidden text layers inside it), form values and annotations
 * under a redaction are cleared, pages whose pixels hold the redacted words are
 * re-rendered with the images replaced, metadata copies are stripped, orphaned
 * objects are dropped, and the result is verified (text, strings, streams, and
 * OCR of the rendered page). A redaction that fails its own proof returns no bytes.
 */
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRef, PDFStream, PDFString, rgb } from 'pdf-lib';
import { groupWordsIntoLines, type Word } from '../doc/model';
import { createOcrService, type OcrService } from '../ocr/service';
import type { Platform } from '../platform/types';
import { renderPageToCanvas } from '../platform/render';
import { detectPage } from '../fielddetect/page';
import { centerIn, displayBoxToUser, rectsOverlap, viewBox, type Box, type UserRect } from './geometry';
import { compileTargets, findMatches, type RedactTarget, type TargetSpec } from './patterns';
import { decodeStream, pdfStringText } from './fonts';
import { parseContent } from './tokenizer';
import { readPage, rewritePage, textView, type Glyph, type PageText } from './textmap';
import { verifyRedaction, literalVariants, type VerifyReport } from './verify';

const N = (n: string) => PDFName.of(n);

export interface RedactSpec extends TargetSpec {
  /** Areas to blank on a page: page 1-based, box in points from the top-left of the displayed page. */
  boxes?: { page: number; x: number; y: number; w: number; h: number }[];
  /** Also redact signature fields (form signature widgets, and boxes next to a "Signature" label on flat pages). */
  signatures?: boolean;
}

export interface RedactOptions {
  platform: Platform;
  /** OCR scanned pages to find targets in their pixels (default 'auto'). */
  ocr?: 'auto' | 'off';
  /** Verification OCR: 'matches' (default) reads the redacted pages; 'all'; 'off'. */
  verifyOcr?: 'matches' | 'all' | 'off';
  /** Render resolution when a page's pixels must be replaced (default 200). */
  rasterDpi?: number;
  /** Keep the document information and XMP metadata (default: strip them). */
  keepMetadata?: boolean;
  maxWorkers?: number;
}

export interface RedactReport {
  /** Matches found per target. */
  hits: Record<string, number>;
  totalHits: number;
  pages: { page: number; hits: number; boxes: number; glyphsRemoved: number; rasterised: boolean }[];
  glyphsRemoved: number;
  formValuesCleared: number;
  annotationsRemoved: number;
  stringsScrubbed: number;
  metadataStripped: boolean;
  objectsDropped: number;
  verification: VerifyReport;
}

export interface RedactResult {
  /** The redacted PDF, or undefined when the proof failed (nothing should be written). */
  bytes?: Uint8Array;
  report: RedactReport;
}

const blackRects = (rects: UserRect[]) =>
  rects.length ? '0 g ' + rects.map(r => `${r2(r[0])} ${r2(r[1])} ${r2(r[2] - r[0])} ${r2(r[3] - r[1])} re f`).join(' ') : '';
const r2 = (n: number) => String(Math.round(n * 100) / 100);

const pad = (r: UserRect, by: number): UserRect => [r[0] - by, r[1] - by, r[2] + by, r[3] + by];

/** Merges the boxes of matched glyphs into one box per line of text. */
function lineBoxes(glyphs: Glyph[]): UserRect[] {
  const sorted = [...glyphs].sort((a, b) => b.baseline - a.baseline || a.box[0] - b.box[0]);
  const lines: { base: number; size: number; rect: UserRect }[] = [];
  for (const g of sorted) {
    const line = lines.find(l => Math.abs(l.base - g.baseline) <= 0.5 * Math.max(l.size, g.size, 1));
    if (line) {
      line.rect = [Math.min(line.rect[0], g.box[0]), Math.min(line.rect[1], g.box[1]), Math.max(line.rect[2], g.box[2]), Math.max(line.rect[3], g.box[3])];
    } else lines.push({ base: g.baseline, size: g.size, rect: [...g.box] as UserRect });
  }
  return lines.map(l => pad(l.rect, 1));
}

interface MatchSet { target: RedactTarget; glyphs: Glyph[]; text: string }

function matchGlyphs(glyphs: Glyph[], targets: RedactTarget[]): MatchSet[] {
  const out: MatchSet[] = [];
  const covered = new Set<Glyph>();
  for (const compact of [false, true]) {
    const { text, map } = textView(glyphs, compact);
    for (const target of targets) {
      for (const [a, b] of findMatches(target, text)) {
        const hit = new Set<Glyph>();
        for (let i = a; i < b; i++) if (map[i] >= 0) hit.add(glyphs[map[i]]);
        if (!hit.size) continue;
        // A match already found in the spaced view is not counted again in the compact view.
        if (compact && [...hit].every(g => covered.has(g))) continue;
        [...hit].forEach(g => covered.add(g));
        out.push({ target, glyphs: [...hit], text: text.slice(a, b).replace(/\n/g, ' ') });
      }
    }
  }
  return out;
}

function ocrMatches(words: Word[], targets: RedactTarget[]): { target: RedactTarget; words: Word[]; text: string }[] {
  const out: { target: RedactTarget; words: Word[]; text: string }[] = [];
  const lines = groupWordsIntoLines(words);
  for (const compact of [false, true]) {
    let text = '';
    const map: number[] = [];
    const flat: Word[] = [];
    for (const line of lines) {
      line.words.forEach((w, i) => {
        if (i > 0 && !compact) { text += ' '; map.push(-1); }
        for (const ch of w.text) { text += ch; map.push(flat.length); }
        flat.push(w);
      });
      text += '\n'; map.push(-1);
    }
    for (const target of targets) {
      for (const [a, b] of findMatches(target, text)) {
        const ws = new Set<Word>();
        for (let i = a; i < b; i++) if (map[i] >= 0) ws.add(flat[map[i]]);
        if (ws.size) out.push({ target, words: [...ws], text: text.slice(a, b) });
      }
    }
  }
  return out;
}

function widgetFieldChain(d: PDFDict): PDFDict[] {
  const chain: PDFDict[] = [];
  let cur: PDFDict | undefined = d;
  for (let i = 0; cur && i < 12; i++) {
    chain.push(cur);
    const p = cur.lookup(N('Parent'));
    cur = p instanceof PDFDict ? p : undefined;
  }
  return chain;
}

function annotStrings(doc: PDFDocument, d: PDFDict): string[] {
  const out: string[] = [];
  for (const dict of widgetFieldChain(d)) {
    for (const key of ['Contents', 'V', 'DV', 'RC', 'TU', 'Subj', 'NM']) {
      const v = dict.lookup(N(key));
      const text = pdfStringText(v);
      if (text) out.push(text);
      else if (v instanceof PDFStream) { const data = decodeStream(v); if (data) out.push(new TextDecoder('latin1').decode(data)); }
    }
  }
  const ap = d.lookup(N('AP'));
  const n = ap instanceof PDFDict ? ap.lookup(N('N')) : undefined;
  const streams: PDFStream[] = n instanceof PDFStream ? [n] : n instanceof PDFDict ? n.entries().map(([, v]) => doc.context.lookup(v as never)).filter((x): x is PDFStream => x instanceof PDFStream) : [];
  for (const s of streams) {
    const data = decodeStream(s);
    if (!data) continue;
    let joined = '';
    for (const op of parseContent(data)) for (const a of op.operands) if (a.t === 'str') joined += new TextDecoder('latin1').decode(a.bytes);
    if (joined) out.push(joined);
  }
  return out;
}

const rectOf = (doc: PDFDocument, d: PDFDict): UserRect | undefined => {
  const r = d.lookup(N('Rect'));
  if (!(r instanceof PDFArray) || r.size() < 4) return undefined;
  const v = r.asArray().map(x => (doc.context.lookup(x) as PDFNumber).asNumber?.() ?? 0);
  return [Math.min(v[0], v[2]), Math.min(v[1], v[3]), Math.max(v[0], v[2]), Math.max(v[1], v[3])];
};

const isFieldOfType = (d: PDFDict, type: string) => {
  for (const dict of widgetFieldChain(d)) { const ft = dict.lookup(N('FT')); if (ft) return ft === N(type); }
  return false;
};
const fieldName = (d: PDFDict) => widgetFieldChain(d).map(x => pdfStringText(x.lookup(N('T'))) ?? '').reverse().filter(Boolean).join('.');

function clearWidget(doc: PDFDocument, d: PDFDict, rect: UserRect | undefined) {
  for (const dict of widgetFieldChain(d)) { dict.delete(N('V')); dict.delete(N('DV')); dict.delete(N('RV')); }
  const w = rect ? rect[2] - rect[0] : 1, h = rect ? rect[3] - rect[1] : 1;
  const empty = doc.context.register(doc.context.flateStream(new Uint8Array(), { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, w, h] } as never));
  d.set(N('AP'), doc.context.obj({ N: empty }));
  d.delete(N('AS'));
  d.delete(N('MK'));
}

interface AnnotOutcome { cleared: number; removed: number; boxes: UserRect[] }

function processAnnotations(doc: PDFDocument, pageIndex: number, targets: RedactTarget[], boxes: UserRect[], signatures: boolean, hits: Record<string, number>, literals: Set<string>): AnnotOutcome {
  const out: AnnotOutcome = { cleared: 0, removed: 0, boxes: [] };
  const page = doc.getPages()[pageIndex];
  const annots = page.node.Annots();
  if (!annots) return out;
  const keep: PDFRef[] = [];
  for (const ref of annots.asArray() as PDFRef[]) {
    const d = doc.context.lookup(ref);
    if (!(d instanceof PDFDict)) { keep.push(ref); continue; }
    const rect = rectOf(doc, d);
    const isWidget = d.get(N('Subtype')) === N('Widget');
    const strings = annotStrings(doc, d);
    // Count each distinct matched value once per annotation (a form value is also repeated in its appearance).
    const counted = new Set<string>();
    for (const t of targets) {
      for (const text of strings) {
        for (const [a, b] of findMatches(t, text)) {
          const value = text.slice(a, b);
          const key = `${t.id}|${value.replace(/[\s-]+/g, '')}`;
          if (counted.has(key)) continue;
          counted.add(key);
          hits[t.id]++;
          literals.add(value);
        }
      }
    }
    const matched = counted.size > 0;
    const under = !!rect && boxes.some(b => rectsOverlap(rect, b, 0.2));
    const sig = signatures && isWidget && (isFieldOfType(d, 'Sig') || /signature/i.test(fieldName(d)));
    if (!(matched || under || sig)) { keep.push(ref); continue; }
    if (isWidget) {
      clearWidget(doc, d, rect);
      keep.push(ref);
      out.cleared++;
      if (rect && (matched || sig)) out.boxes.push(rect);
    } else {
      out.removed++;
      if (rect && matched) out.boxes.push(rect);
    }
  }
  if (out.removed) page.node.set(N('Annots'), doc.context.obj(keep));
  return out;
}

/** Drops every object that cannot be reached from the catalog (old revisions, replaced streams, deleted annotations). */
function pruneUnreachable(doc: PDFDocument): { dropped: number; reachable: Set<PDFRef> } {
  const ctx = doc.context;
  const reachable = new Set<PDFRef>();
  const stack: unknown[] = [ctx.trailerInfo.Root, ctx.trailerInfo.Info, ctx.trailerInfo.Encrypt];
  while (stack.length) {
    const o = stack.pop();
    if (o instanceof PDFRef) {
      if (reachable.has(o)) continue;
      reachable.add(o);
      stack.push(ctx.lookup(o));
    } else if (o instanceof PDFDict) o.entries().forEach(([, v]) => stack.push(v));
    else if (o instanceof PDFArray) o.asArray().forEach(v => stack.push(v));
    else if (o instanceof PDFStream) stack.push(o.dict);
  }
  let dropped = 0;
  for (const [ref] of [...ctx.enumerateIndirectObjects()]) {
    if (!reachable.has(ref)) { ctx.delete(ref); dropped++; }
  }
  return { dropped, reachable };
}

/** Blanks any string in the document that matches a target, and removes thumbnails, XFA, XMP and piece info. */
function scrub(doc: PDFDocument, targets: RedactTarget[], keepMetadata: boolean): { strings: number; metadata: boolean } {
  const ctx = doc.context;
  let strings = 0;
  let metadata = false;
  if (!keepMetadata) {
    if (ctx.trailerInfo.Info) { ctx.trailerInfo.Info = undefined; metadata = true; }
  }
  const seen = new Set<unknown>();
  const stack: unknown[] = [doc.catalog];
  const blank = () => PDFString.of('');
  const bad = (v: unknown) => {
    const text = v instanceof PDFString || v instanceof PDFHexString ? (() => { try { return v.decodeText(); } catch { return ''; } })() : '';
    return !!text && targets.some(t => findMatches(t, text).length > 0);
  };
  while (stack.length) {
    const o = stack.pop();
    if (!o || seen.has(o)) continue;
    seen.add(o);
    if (o instanceof PDFStream) { stack.push(o.dict); continue; }
    if (o instanceof PDFDict) {
      for (const key of ['Thumb', 'PieceInfo', 'XFA']) if (o.has(N(key))) o.delete(N(key));
      if (!keepMetadata && o.has(N('Metadata'))) { o.delete(N('Metadata')); metadata = true; }
      for (const [k, v] of o.entries()) {
        const resolved = v instanceof PDFRef ? ctx.lookup(v) : v;
        if (resolved instanceof PDFString || resolved instanceof PDFHexString) {
          if (bad(resolved)) {
            if (v instanceof PDFRef) ctx.assign(v, blank()); else o.set(k, blank());
            strings++;
          }
        } else stack.push(resolved);
      }
    } else if (o instanceof PDFArray) {
      o.asArray().forEach((v, i) => {
        const resolved = v instanceof PDFRef ? ctx.lookup(v) : v;
        if (resolved instanceof PDFString || resolved instanceof PDFHexString) {
          if (bad(resolved)) { if (v instanceof PDFRef) ctx.assign(v, blank()); else o.set(i, blank()); strings++; }
        } else stack.push(resolved);
      });
    }
  }
  return { strings, metadata };
}

/** Finds boxes next to a "Signature" label on flat pages using the field detector. */
async function signatureBoxes(platform: Platform, bytes: Uint8Array, pageCount: number, service: OcrService | undefined): Promise<Map<number, Box[]>> {
  const out = new Map<number, Box[]>();
  const pdf = await platform.loadPdf(bytes);
  try {
    for (let p = 1; p <= pageCount; p++) {
      const page = await pdf.getPage(p);
      const det = await detectPage(platform, page, p, { ocr: service ? 'auto' : 'off', ocrService: service });
      const boxes = det.fields.filter(f => f.kind === 'text' && /sign(ature|ed)?\b|sign here/i.test(f.label)).map(f => f.box);
      if (boxes.length) out.set(p, boxes);
      page.cleanup();
    }
  } finally {
    await pdf.loadingTask.destroy();
  }
  return out;
}

export async function redactPdf(bytes: Uint8Array, spec: RedactSpec, options: RedactOptions): Promise<RedactResult> {
  const platform = options.platform;
  const targets = compileTargets(spec);
  const hasBoxes = (spec.boxes?.length ?? 0) > 0;
  if (!targets.length && !hasBoxes && !spec.signatures) throw new Error('Nothing to redact: give PII kinds, keywords, expressions, boxes or signatures.');
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const pageCount = doc.getPageCount();
  const hits: Record<string, number> = Object.fromEntries(targets.map(t => [t.id, 0]));
  const literals = new Set<string>();
  const perPage: RedactReport['pages'] = [];
  const service: OcrService | undefined = options.ocr === 'off' ? undefined : createOcrService(platform, { maxWorkers: options.maxWorkers ?? 2 });
  let pdfjsDoc: Awaited<ReturnType<Platform['loadPdf']>> | undefined;
  const totals = { glyphs: 0, cleared: 0, removed: 0 };
  const rasterPages: number[] = [];
  const pageBoxes = new Map<number, UserRect[]>();

  try {
    const sigBoxes = spec.signatures ? await signatureBoxes(platform, bytes, pageCount, service) : new Map<number, Box[]>();
    for (let i = 0; i < pageCount; i++) {
      const page = doc.getPages()[i];
      const pt: PageText = await readPage(doc, i);
      const remove = new Set<Glyph>();
      const boxes: UserRect[] = [];
      let pageHits = 0;
      // The text layer and the OCR read can both find the same word; count it once (the larger of the two).
      const seenBy: Record<string, { text: number; ocr: number }> = Object.fromEntries(targets.map(t => [t.id, { text: 0, ocr: 0 }]));
      for (const m of matchGlyphs(pt.glyphs, targets)) {
        seenBy[m.target.id].text++;
        literals.add(m.text);
        m.glyphs.forEach(g => remove.add(g));
        boxes.push(...lineBoxes(m.glyphs));
      }
      for (const b of spec.boxes ?? []) if (b.page === i + 1) boxes.push(displayBoxToUser(page, b));
      for (const b of sigBoxes.get(i + 1) ?? []) { boxes.push(displayBoxToUser(page, b)); pageHits++; }
      // A scanned page (a picture covering most of it): read its pixels too. The hidden text layer of a scan
      // names the words but its boxes are only roughly where the words are drawn, and it can miss words.
      const v = viewBox(page);
      const scanLike = pt.images.some(img => (img.box[2] - img.box[0]) * (img.box[3] - img.box[1]) > 0.4 * v.w * v.h);
      if (service && targets.length && scanLike) {
        pdfjsDoc ??= await platform.loadPdf(bytes);
        const jsPage = await pdfjsDoc.getPage(i + 1);
        const { words } = await service.ocrPage(jsPage, { dpi: 200, psm: 11 });
        for (const m of ocrMatches(words, targets)) {
          seenBy[m.target.id].ocr++;
          literals.add(m.text.trim());
          for (const w of m.words) boxes.push(pad(displayBoxToUser(page, w.box), 1));
        }
        jsPage.cleanup();
      }
      for (const t of targets) { const n = Math.max(seenBy[t.id].text, seenBy[t.id].ocr); hits[t.id] += n; pageHits += n; }
      const annot = processAnnotations(doc, i, targets, boxes, !!spec.signatures, hits, literals);
      totals.cleared += annot.cleared; totals.removed += annot.removed;
      boxes.push(...annot.boxes);
      // Anything whose centre sits inside a redaction goes, whether or not it matched a pattern.
      for (const g of pt.glyphs) if (!remove.has(g) && boxes.some(b => centerIn(g.box, b))) remove.add(g);
      for (const g of remove) if (g.text.trim().length > 3 || /\d/.test(g.text)) { /* the matched strings are recorded above */ }
      const touchesImage = pt.images.some(img => boxes.some(b => rectsOverlap(img.box, b)));
      if (remove.size || boxes.length) rewritePage(doc, i, pt, { remove, append: blackRects(boxes) });
      if (boxes.length) pageBoxes.set(i + 1, boxes);
      if (touchesImage) rasterPages.push(i);
      totals.glyphs += remove.size;
      perPage.push({ page: i + 1, hits: pageHits, boxes: boxes.length, glyphsRemoved: remove.size, rasterised: touchesImage });
    }

    // Pages whose pixels held redacted words: render them as they now look (boxes drawn, matched text gone) and
    // swap that render in for the originals, so the original pixels are not kept in the file.
    if (rasterPages.length) {
      const intermediate = await doc.save({ useObjectStreams: false });
      const js = await platform.loadPdf(intermediate);
      try {
        for (const i of rasterPages) {
          const jsPage = await js.getPage(i + 1);
          const dpi = options.rasterDpi ?? 200;
          const viewport = jsPage.getViewport({ scale: dpi / 72, rotation: 0 });
          const canvas = platform.createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
          const ctx2 = canvas.getContext('2d') as { fillStyle: string; fillRect(x: number, y: number, w: number, h: number): void };
          ctx2.fillStyle = '#FFFFFF';
          ctx2.fillRect(0, 0, canvas.width, canvas.height);
          await jsPage.render({ canvas: canvas as never, canvasContext: ctx2 as never, viewport }).promise;
          const png = await platform.canvasToPng(canvas);
          jsPage.cleanup();
          const image = await doc.embedPng(png);
          const page = doc.getPages()[i];
          const v = viewBox(page);
          // Put the render in the page's resources, then drop every other image from the content.
          const res = page.node.Resources() as PDFDict | undefined;
          const copy = doc.context.obj({}) as PDFDict;
          if (res) for (const [k, val] of res.entries()) copy.set(k, val);
          const xo = doc.context.obj({}) as PDFDict;
          const oldXo = res?.lookup(N('XObject'));
          if (oldXo instanceof PDFDict) for (const [k, val] of oldXo.entries()) xo.set(k, val);
          xo.set(N('RedactedPage'), image.ref);
          copy.set(N('XObject'), xo);
          page.node.set(N('Resources'), copy);
          const pt = await readPage(doc, i);
          rewritePage(doc, i, pt, { remove: new Set(), removeImages: new Set(pt.images), prepend: `${v.w} 0 0 ${v.h} ${v.x} ${v.y} cm /RedactedPage Do` });
        }
      } finally {
        await js.loadingTask.destroy();
      }
    }
  } finally {
    await pdfjsDoc?.loadingTask.destroy();
  }

  const scrubbed = scrub(doc, targets, options.keepMetadata ?? false);
  const pruned = pruneUnreachable(doc);
  const out = await doc.save({ useObjectStreams: false });

  const redactedPages = [...pageBoxes.keys()];
  let verification: VerifyReport;
  try {
    verification = await verifyRedaction(out, targets, literalVariants(literals), {
      platform, ocr: options.verifyOcr ?? 'matches', redactedPages, ocrService: service,
    });
  } finally {
    await service?.close();
  }
  const totalHits = Object.values(hits).reduce((s, n) => s + n, 0);
  const report: RedactReport = {
    hits, totalHits, pages: perPage, glyphsRemoved: totals.glyphs, formValuesCleared: totals.cleared, annotationsRemoved: totals.removed,
    stringsScrubbed: scrubbed.strings, metadataStripped: scrubbed.metadata, objectsDropped: pruned.dropped, verification,
  };
  return { bytes: verification.ok ? out : undefined, report };
}

export { rgb };
