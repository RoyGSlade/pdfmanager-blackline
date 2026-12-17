/**
 * Recover pages from a cut-off or xref-less PDF.
 *
 * The parser reads every complete `N G obj ... endobj` in file order (object
 * streams included) and ignores the cross-reference table, which a truncated
 * file does not have. Pages are the leaf `/Type /Page` objects; a page is
 * kept when everything it needs (content, images, fonts, resources) is present
 * and every stream is complete. Inheritable attributes (MediaBox, Resources,
 * CropBox, Rotate) are copied from the old page tree before it is replaced
 * with a fresh one. Input bytes are never modified.
 */
import { PDFArray, PDFContext, PDFDict, PDFDocument, PDFName, PDFNumber, PDFParser, PDFRawStream, PDFRef, decodePDFRawStream, PDFStream, type PDFObject } from 'pdf-lib';
import { dropUnreachable } from '../searchable';
import { hasVisibleText } from '../searchable/contentStream';

export interface RecoverResult {
  /** The rebuilt PDF, or undefined when no complete page was found. */
  bytes?: Uint8Array;
  /** Page objects found in the file. */
  pagesFound: number;
  /** Pages kept. */
  pagesRecovered: number;
  /** 1-based positions (in file order) of pages that were dropped, with the reason. */
  dropped: Array<{ index: number; reason: string }>;
  /** Pages rebuilt from orphan page images when the page objects themselves were cut off (size is a guess, see notes). */
  pagesRebuilt: number;
  /** Optional references removed so a page could be kept (thumbnails, missing fonts, annotations). */
  repairs: number;
  /** Complete indirect objects read. */
  objectsParsed: number;
  /** True when the file had a usable trailer / page tree (it may not have been damaged at all). */
  hadCatalog: boolean;
  notes: string[];
}

const INHERITABLE = ['MediaBox', 'Resources', 'CropBox', 'Rotate'];

function name(n: string) { return PDFName.of(n); }

function isType(obj: PDFObject | undefined, type: string): obj is PDFDict {
  return obj instanceof PDFDict && obj.get(name('Type'))?.toString() === `/${type}`;
}

/** Page-level keys whose targets may be missing without hurting the page (thumbnail, structure, metadata...). */
const OPTIONAL_PAGE_KEYS = new Set(['Thumb', 'B', 'PieceInfo', 'Metadata', 'AA', 'LastModified', 'Group', 'StructParents', 'VP', 'Tabs']);

interface CheckState {
  seen: Set<string>;
  /** Image XObject refs the page uses. */
  images: Set<string>;
  repairs: number;
  /** Font entries that pointed at objects that are gone. */
  missingFonts: number;
  /** Removals to apply once the page is known to be kept (resource dictionaries can be shared between pages). */
  deferred: Array<() => void>;
}

function isMissingOk(key: string, path: string[]): boolean {
  if (path.length === 0 && OPTIONAL_PAGE_KEYS.has(key)) return true;
  // A font that is gone: its text cannot be drawn, the page survives. Optional-content groups: the layer is shown always.
  const last = path[path.length - 1];
  return last === 'Font' || last === 'Properties';
}

/**
 * Walks everything the page needs (except /Parent). Missing optional parts
 * (thumbnail, fonts, annotations) are removed from the page; a missing
 * content stream, image or resource makes the page incomplete. Returns the
 * first problem, or undefined.
 */
function checkComplete(ctx: PDFContext, node: PDFObject, state: CheckState, path: string[] = []): string | undefined {
  if (node instanceof PDFRef) {
    if (state.seen.has(node.tag)) return undefined;
    state.seen.add(node.tag);
    const target = ctx.lookup(node);
    if (!target) return `missing object ${node.objectNumber}`;
    return checkComplete(ctx, target, state, path);
  }
  if (node instanceof PDFStream) {
    const len = node.dict.get(name('Length'));
    let expected: number | undefined;
    if (len instanceof PDFNumber) expected = len.asNumber();
    else if (len instanceof PDFRef) { const l = ctx.lookup(len); if (l instanceof PDFNumber) expected = l.asNumber(); }
    if (node instanceof PDFRawStream && expected !== undefined && node.contents.length < expected) return `stream cut short (${node.contents.length} of ${expected} bytes)`;
    return checkComplete(ctx, node.dict, state, path);
  }
  if (node instanceof PDFDict) {
    for (const [k, v] of [...node.entries()]) {
      const key = k.toString().slice(1);
      if (key === 'Parent') continue;
      if (v instanceof PDFRef && !ctx.lookup(v) && isMissingOk(key, path)) { state.deferred.push(() => node.delete(k)); state.repairs++; if (path[path.length - 1] === 'Font') state.missingFonts++; continue; }
      if (path[path.length - 1] === 'XObject' && v instanceof PDFRef) state.images.add(v.tag);
      const problem = checkComplete(ctx, v, state, [...path, key]);
      if (problem) return problem;
    }
    return undefined;
  }
  if (node instanceof PDFArray) {
    const isAnnots = path[path.length - 1] === 'Annots';
    for (let i = node.size() - 1; i >= 0; i--) {
      const v = node.get(i);
      if (isAnnots && v instanceof PDFRef && !ctx.lookup(v)) { state.deferred.push(() => node.remove(i)); state.repairs++; continue; }
    }
    for (let i = 0; i < node.size(); i++) {
      const problem = checkComplete(ctx, node.get(i), state, path);
      if (problem) return problem;
    }
  }
  return undefined;
}

/** Looks an inheritable attribute up the old /Parent chain. */
function inherited(ctx: PDFContext, page: PDFDict, key: string): PDFObject | undefined {
  let node: PDFDict | undefined = page;
  for (let i = 0; node && i < 32; i++) {
    const v = node.get(name(key));
    if (v) return v;
    const parent = node.lookup(name('Parent'));
    node = parent instanceof PDFDict ? parent : undefined;
  }
  void ctx;
  return undefined;
}

/** True when the page's content stream shows text in a visible render mode. Undecodable content counts as visible (safe side). */
function drawsVisibleText(ctx: PDFContext, page: PDFDict): boolean {
  const parts: PDFObject[] = [];
  const c = page.get(name('Contents'));
  const target = c instanceof PDFRef ? ctx.lookup(c) : c;
  if (target instanceof PDFArray) for (let i = 0; i < target.size(); i++) parts.push(target.get(i)); else if (c) parts.push(c);
  try {
    for (const part of parts) {
      const st = part instanceof PDFRef ? ctx.lookup(part) : part;
      if (st instanceof PDFRawStream && hasVisibleText(decodePDFRawStream(st).decode())) return true;
    }
    return false;
  } catch {
    return true;
  }
}

/** Sorts `pages` in place by the original page tree when its nodes survived (file order is not always page order); others keep file order after them. */
function orderByPageTree(ctx: PDFContext, objects: Array<[PDFRef, PDFObject]>, pages: Array<{ ref: PDFRef; dict: PDFDict }>): void {
  const order = new Map<string, number>();
  let counter = 0;
  const visit = (ref: PDFRef, depth: number) => {
    if (depth > 40) return;
    const node = ctx.lookup(ref);
    if (!(node instanceof PDFDict)) return;
    const kids = node.get(name('Kids'));
    const arr = kids instanceof PDFRef ? ctx.lookup(kids) : kids;
    if (isType(node, 'Pages') && arr instanceof PDFArray) {
      for (let i = 0; i < arr.size(); i++) { const k = arr.get(i); if (k instanceof PDFRef) visit(k, depth + 1); }
    } else if (!order.has(ref.tag)) order.set(ref.tag, counter++);
  };
  for (const [ref, obj] of objects) {
    if (!isType(obj, 'Pages')) continue;
    const parent = obj.get(name('Parent'));
    if (!(parent instanceof PDFRef) || !ctx.lookup(parent)) visit(ref, 0);
  }
  if (order.size === 0) {
    // No page tree. A linearized file stores its first page last and names it in the /Linearized dictionary (/O = page object number).
    for (const [, obj] of objects) {
      if (!(obj instanceof PDFDict) || !obj.get(name('Linearized'))) continue;
      const first = numberOf(ctx, obj.get(name('O')));
      const at = pages.findIndex(p => p.ref.objectNumber === first);
      if (first !== undefined && at > 0) pages.unshift(...pages.splice(at, 1));
      break;
    }
    return;
  }
  const fileIndex = new Map(pages.map((p, i) => [p.ref.tag, i]));
  pages.sort((a, b) => {
    const oa = order.get(a.ref.tag);
    const ob = order.get(b.ref.tag);
    if (oa !== undefined && ob !== undefined) return oa - ob;
    if (oa !== undefined) return -1;
    if (ob !== undefined) return 1;
    return fileIndex.get(a.ref.tag)! - fileIndex.get(b.ref.tag)!;
  });
}

function filterNames(d: PDFDict): string[] {
  const f = d.get(name('Filter'));
  if (f instanceof PDFName) return [f.toString()];
  if (f instanceof PDFArray) return Array.from({ length: f.size() }, (_, i) => f.get(i)?.toString() ?? '');
  return [];
}

/** Resolution assumed for a page image whose page object is lost: Google Books JBIG2 scans are 600 dpi, everything else is taken as 300. */
function guessDpi(d: PDFDict): number {
  return filterNames(d).includes('/JBIG2Decode') ? 600 : 300;
}

function numberOf(ctx: PDFContext, o: PDFObject | undefined): number | undefined {
  const v = o instanceof PDFRef ? ctx.lookup(o) : o;
  return v instanceof PDFNumber ? v.asNumber() : undefined;
}

function rebuildFromImages(ctx: PDFContext, objects: Array<[PDFRef, PDFObject]>, used: Set<string>): Array<{ ref: PDFRef; dict: PDFDict }> {
  const masks = new Set<string>();
  for (const [, o] of objects) {
    if (o instanceof PDFStream) for (const k of ['SMask', 'Mask']) { const m = o.dict.get(name(k)); if (m instanceof PDFRef) masks.add(m.tag); }
  }
  const out: Array<{ ref: PDFRef; dict: PDFDict }> = [];
  for (const [ref, o] of objects) {
    if (!(o instanceof PDFStream) || o.dict.get(name('Subtype'))?.toString() !== '/Image') continue;
    if (used.has(ref.tag) || masks.has(ref.tag)) continue;
    const w = numberOf(ctx, o.dict.get(name('Width')));
    const h = numberOf(ctx, o.dict.get(name('Height')));
    if (!w || !h || Math.min(w, h) < 600 || Math.max(w, h) < 1000) continue;
    if (checkComplete(ctx, o, { seen: new Set(), images: new Set(), repairs: 0, missingFonts: 0, deferred: [] })) continue;
    const dpi = guessDpi(o.dict);
    const pw = (w * 72) / dpi;
    const ph = (h * 72) / dpi;
    const content = ctx.register(ctx.flateStream(`q ${pw.toFixed(2)} 0 0 ${ph.toFixed(2)} 0 0 cm /Im0 Do Q`));
    const dict = ctx.obj({ Type: 'Page', MediaBox: [0, 0, Math.round(pw * 100) / 100, Math.round(ph * 100) / 100], Contents: content, Resources: { XObject: { Im0: ref } } }) as PDFDict;
    out.push({ ref: ctx.register(dict), dict });
  }
  return out;
}

export async function recoverPdf(bytes: Uint8Array): Promise<RecoverResult> {
  const result: RecoverResult = { pagesFound: 0, pagesRecovered: 0, pagesRebuilt: 0, repairs: 0, dropped: [], objectsParsed: 0, hadCatalog: false, notes: [] };
  // The parser throws when it reaches the cut end, but every object read before that is already in its context.
  const parser = PDFParser.forBytesWithOptions(bytes, undefined, false);
  const warn = console.warn;
  console.warn = () => {};
  try {
    await parser.parseDocument();
  } catch (e) {
    result.notes.push(`file ends early or is damaged (${(e as Error).message.replace(/\(line.*?\):\s*/, '').slice(0, 80)})`);
  } finally {
    console.warn = warn;
  }
  const ctx = (parser as unknown as { context: PDFContext }).context;
  const objects = [...ctx.enumerateIndirectObjects()];
  result.objectsParsed = objects.length;
  result.hadCatalog = !!ctx.trailerInfo.Root && ctx.lookup(ctx.trailerInfo.Root) instanceof PDFDict;

  const pages: Array<{ ref: PDFRef; dict: PDFDict }> = [];
  for (const [ref, obj] of objects) {
    if (isType(obj, 'Page')) pages.push({ ref, dict: obj });
  }
  orderByPageTree(ctx, objects, pages);
  result.pagesFound = pages.length;

  const kept: Array<{ ref: PDFRef; dict: PDFDict }> = [];
  const usedImages = new Set<string>();
  const deferredAll: Array<() => void> = [];
  pages.forEach((p, i) => {
    for (const key of INHERITABLE) {
      if (!p.dict.get(name(key))) {
        const v = inherited(ctx, p.dict, key);
        if (v) p.dict.set(name(key), v);
      }
    }
    if (!p.dict.get(name('MediaBox'))) { result.dropped.push({ index: i + 1, reason: 'no MediaBox' }); return; }
    const state: CheckState = { seen: new Set(), images: new Set(), repairs: 0, missingFonts: 0, deferred: [] };
    const problem = checkComplete(ctx, p.dict, state);
    for (const t of state.images) usedImages.add(t);
    if (!problem && state.missingFonts > 0 && drawsVisibleText(ctx, p.dict)) { result.dropped.push({ index: i + 1, reason: 'its fonts were cut off, so its text could not be drawn' }); return; }
    result.repairs += state.repairs;
    if (problem) { result.dropped.push({ index: i + 1, reason: problem }); return; }
    deferredAll.push(...state.deferred);
    kept.push(p);
  });
  // Annotation removals shift indexes; run in reverse so earlier ones stay valid.
  for (const run of deferredAll.reverse()) run();
  // Page objects sit after the images in some producers (Google Books), so a cut file can hold scans whose page
  // objects are gone. Rebuild one page per orphan page-sized image; the page size is a guess (see guessDpi).
  const rebuilt = pages.length === 0 ? rebuildFromImages(ctx, objects, usedImages) : [];
  result.pagesRebuilt = rebuilt.length;
  if (rebuilt.length) result.notes.push(`${rebuilt.length} page(s) rebuilt from page images; page size guessed from pixel size (JBIG2 at 600 dpi, others at 300 dpi)`);
  if (rebuilt.length) kept.push(...rebuilt);
  if (kept.length === 0) { result.notes.push(pages.length ? 'every page was incomplete' : 'no page objects or page images found'); return result; }

  // Fresh catalog and flat page tree.
  const pagesRef = ctx.nextRef();
  const kids = ctx.obj(kept.map(k => k.ref));
  for (const k of kept) k.dict.set(name('Parent'), pagesRef);
  ctx.assign(pagesRef, ctx.obj({ Type: 'Pages', Kids: kids, Count: kept.length }));
  const catalogRef = ctx.register(ctx.obj({ Type: 'Catalog', Pages: pagesRef }));
  ctx.trailerInfo = { Root: catalogRef };

  const Ctor = PDFDocument as unknown as new (c: PDFContext, ignoreEncryption: boolean, updateMetadata: boolean) => PDFDocument;
  const doc = new Ctor(ctx, true, false);
  dropUnreachable(doc);
  result.bytes = await doc.save({ useObjectStreams: true, addDefaultPage: false });
  result.pagesRecovered = kept.length - rebuilt.length;
  return result;
}
