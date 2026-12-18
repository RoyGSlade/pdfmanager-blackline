/**
 * "Clean" output: straighten and tidy scanned pages without damaging figures,
 * and leave everything else byte for byte as it was.
 *
 * Per page:
 *  - vector / born-digital page (visible text, or no image): untouched.
 *  - layered page (more than one image, e.g. MRC text mask + background): untouched.
 *  - single-image scan that is level (skew below `minSkewDeg`): untouched, original image bytes kept.
 *  - single-image scan that is skewed (or `force`): rendered at the scan's own
 *    resolution, speckle removed where the page measurably has it, rotated level
 *    (angle refined to ~0.02 degrees; dark edges, photos and seals are ignored when
 *    measuring), paper whitened if it is already light, and written back drawn over the
 *    whole page. A 1-bit source keeps its text and line art 1-bit, with photo / halftone
 *    boxes carried as gray JPEG images on top (never thresholded); every other source
 *    becomes one 8-bit JPEG image. Nothing is binarised unless the scan already was.
 */
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef, PDFStream } from 'pdf-lib';
import type { Platform, PlatformCanvas } from '../platform/types';
import { renderPageToCanvas } from '../platform/render';
import { pagesWithVisibleText } from '../searchable';
import { dropUnreachable } from '../searchable';
import { canvasToGray, cropGray, grayToCanvas, histogram, type GrayImage, type Rect } from './gray';
import { despeckle, impulseNoiseFraction, normalizeBackground, removeImpulseNoise, rotateGray, speckleLimit } from './ops';
import { estimateSkew, refineSkew } from './skew';

export interface CleanOptions {
  /** Render resolution of re-rastered pages. Default 300. */
  dpi?: number;
  /** Pages straighter than this many degrees are not rotated. Default 1 (under a degree is barely visible and within the natural tilt of most scans; every resample costs a little fidelity: measured 0.002 SSIM at 0.6 degrees). */
  minSkewDeg?: number;
  /** Largest skew searched, degrees. Default 6. */
  maxSkewDeg?: number;
  /** JPEG quality 1-100 for gray pages. Default 86. */
  quality?: number;
  /** Re-raster every single-image scan even when it is level, clean and compact (whitens paper). Default false: without it the page itself decides (measured skew, measured speckle, or a gray-looking JPEG scan that re-encodes at least `minSavingRatio` smaller). */
  force?: boolean;
  /** A level, speckle-free gray JPEG scan is re-written only when the new image is at most this share of the old image's bytes. Default 0.75. */
  minSavingRatio?: number;
  /** Restrict to these 1-based pages (others untouched). Default all. */
  pages?: number[];
  /** JPEG encoder (platform specific). Required only when a gray/color page needs re-rastering. */
  encodeJpeg?: (canvas: PlatformCanvas, quality: number) => Promise<Uint8Array>;
}

export type CleanAction = 'untouched-vector' | 'untouched-layered' | 'untouched-level' | 'untouched-skipped' | 'rerastered-bilevel' | 'rerastered-gray' | 'failed';

export interface CleanPageReport {
  pageNumber: number;
  action: CleanAction;
  skewDeg: number;
  /** Sharpness gain behind the skew estimate (1 = no evidence). */
  skewConfidence?: number;
  /** Figure / continuous-tone regions found (they are never thresholded). */
  figures: number;
  /** Why the page was re-written: skew, speckle, oversized. */
  reasons?: string[];
  note?: string;
}

export interface CleanResult {
  bytes: Uint8Array;
  pages: CleanPageReport[];
  bytesIn: number;
  bytesOut: number;
}

/**
 * Continuous-tone regions (photos, halftones, shaded plots): tiles whose pixels
 * are mostly mid-gray rather than black or white. Returned as merged boxes in pixels.
 */
export function findFigureRegions(g: GrayImage, minAreaIn = 0.6): Rect[] {
  const tile = Math.max(16, Math.round(g.dpi / 12));
  const tw = Math.ceil(g.width / tile);
  const th = Math.ceil(g.height / tile);
  const flag = new Uint8Array(tw * th);
  for (let ty = 0; ty < th; ty++) {
    for (let tx = 0; tx < tw; tx++) {
      let mid = 0, ink = 0, n = 0, flips = 0;
      for (let y = ty * tile; y < Math.min(g.height, (ty + 1) * tile); y++) {
        let prev = -1;
        for (let x = tx * tile; x < Math.min(g.width, (tx + 1) * tile); x++) {
          const v = g.data[y * g.width + x];
          n++;
          if (v < 200) ink++;
          if (v > 45 && v < 210) mid++;
          const dark = v < 128 ? 1 : 0;
          if (prev >= 0 && dark !== prev) flips++;
          prev = dark;
        }
      }
      // Continuous tone (mid grays) or a halftone (dense ink that flips black/white about every third pixel; text flips far less).
      if (n > 0 && ink / n > 0.25 && (mid / n > 0.3 || (ink / n < 0.9 && flips / n > 0.3))) flag[ty * tw + tx] = 1;
    }
  }
  // Connected tile groups -> boxes
  const seen = new Uint8Array(flag.length);
  const boxes: Rect[] = [];
  for (let i = 0; i < flag.length; i++) {
    if (!flag[i] || seen[i]) continue;
    const stack = [i];
    seen[i] = 1;
    let x0 = tw, y0 = th, x1 = 0, y1 = 0, count = 0;
    while (stack.length) {
      const p = stack.pop()!;
      const px = p % tw, py = (p - px) / tw;
      count++;
      x0 = Math.min(x0, px); x1 = Math.max(x1, px); y0 = Math.min(y0, py); y1 = Math.max(y1, py);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const nx = px + dx, ny = py + dy;
        if (nx < 0 || ny < 0 || nx >= tw || ny >= th) continue;
        const q = ny * tw + nx;
        if (flag[q] && !seen[q]) { seen[q] = 1; stack.push(q); }
      }
    }
    const area = (count * tile * tile) / (g.dpi * g.dpi);
    if (area >= minAreaIn) boxes.push({ x: x0 * tile, y: y0 * tile, w: (x1 - x0 + 1) * tile, h: (y1 - y0 + 1) * tile });
  }
  return boxes;
}

/** Share of the page's pixels that are specks (dark blobs under half the speckle limit): printed marks and dots of text are larger. */
export function speckleFraction(g: GrayImage, dpi: number): number {
  const copy: GrayImage = { ...g, data: g.data.slice() };
  despeckle(copy, speckleLimit(dpi) / 2);
  let changed = 0;
  for (let i = 0; i < g.data.length; i++) if (copy.data[i] !== g.data[i]) changed++;
  return changed / Math.max(1, g.data.length);
}
/**
 * A bilevel page counts as speckled above this share of its pixels (0.023%). Rule: the midpoint of the gap between the worst clean typeset
 * page and the mildest speckled page measured by the independent checker on newspapers, books and manuals (clean 0.000-0.017%, speckled
 * 0.029-0.097%): (0.017 + 0.029) / 2. A speckle-only rewrite is also kept only when it does not grow the file, so a page near the
 * line costs nothing when the rewrite does not pay.
 */
const SPECKLE_FRACTION = 0.00023;

/** True when (almost) no pixel carries colour: a gray scan stored as RGB still counts, a colour page does not (re-writing it as gray would drop its colour). */
function isColourFree(img: { width: number; height: number; getData(): Uint8ClampedArray | Uint8Array }): boolean {
  const d = img.getData();
  const n = img.width * img.height;
  let coloured = 0;
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const r = d[j], g = d[j + 1], b = d[j + 2];
    if (Math.abs(r - g) > 16 || Math.abs(g - b) > 16 || Math.abs(r - b) > 16) coloured++;
  }
  return coloured / Math.max(1, n) < 0.001;
}

function isNearlyBilevel(g: GrayImage): boolean {
  const h = histogram(g);
  let mid = 0;
  for (let i = 40; i < 215; i++) mid += h[i];
  return mid / g.data.length < 0.12;
}

function packBits(g: GrayImage, thr = 128, skip: Rect[] = []): Uint8Array {
  const rowBytes = Math.ceil(g.width / 8);
  const out = new Uint8Array(rowBytes * g.height);
  for (let y = 0; y < g.height; y++) {
    for (let x = 0; x < g.width; x++) {
      if (g.data[y * g.width + x] >= thr) out[y * rowBytes + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  // Figure boxes are drawn from their own gray image on top: leave them paper-white here.
  for (const r of skip) {
    for (let y = Math.max(0, r.y); y < Math.min(g.height, r.y + r.h); y++) {
      for (let x = Math.max(0, r.x); x < Math.min(g.width, r.x + r.w); x++) out[y * rowBytes + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  return out;
}

/** Colour components of a JPEG (1 gray, 3 colour), read from its SOF marker. Encoders that draw from an RGBA canvas write 3. */
export function jpegComponents(jpeg: Uint8Array): number {
  let i = 2;
  while (i + 9 < jpeg.length) {
    if (jpeg[i] !== 0xff) { i++; continue; }
    const m = jpeg[i + 1];
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return jpeg[i + 9];
    i += 2 + ((jpeg[i + 2] << 8) | jpeg[i + 3]);
  }
  return 3;
}

function padRect(r: Rect, g: GrayImage, pad: number): Rect {
  const x0 = Math.max(0, r.x - pad), y0 = Math.max(0, r.y - pad);
  const x1 = Math.min(g.width, r.x + r.w + pad), y1 = Math.min(g.height, r.y + r.h + pad);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

const N = (s: string) => PDFName.of(s);

interface ImageInfo { width: number; height: number; bilevel: boolean; /** JPEG (DCT) source */ jpeg: boolean; bytes: number; /** resource name of the image */ key: PDFName }

/** Images on a page: count (a form XObject counts as 2 so the page is treated as layered) and, for a single image, how it is stored. */
function pageImages(doc: PDFDocument, pageIndex: number): { count: number; info?: ImageInfo } {
  const page = doc.getPage(pageIndex);
  const res = page.node.Resources();
  const xo = res?.lookup(N('XObject'));
  if (!(xo instanceof PDFDict)) return { count: 0 };
  let n = 0;
  let info: ImageInfo | undefined;
  for (const [k, v] of xo.entries()) {
    const o = v instanceof PDFRef ? doc.context.lookup(v) : v;
    if (o instanceof PDFStream && o.dict.get(N('Subtype'))?.toString() === '/Image') {
      n++;
      const get = (k: string) => { const x = o.dict.get(N(k)); const r = x instanceof PDFRef ? doc.context.lookup(x) : x; return r?.toString() ?? ''; };
      const filter = get('Filter');
      info = {
        width: Number(get('Width')) || 0,
        height: Number(get('Height')) || 0,
        bilevel: get('BitsPerComponent') === '1' || get('ImageMask') === 'true' || /CCITT|JBIG2/.test(filter),
        jpeg: /DCTDecode/.test(filter),
        bytes: o instanceof PDFRawStream ? o.contents.length : 0,
        key: k,
      };
    } else if (o instanceof PDFStream) n += 2; // a form XObject: treat the page as layered
  }
  return { count: n, info };
}

export async function cleanPdf(platform: Platform, pdfBytes: Uint8Array, options: CleanOptions = {}): Promise<CleanResult> {
  const dpi = options.dpi ?? 300;
  const minSkew = options.minSkewDeg ?? 1.0;
  const minSaving = options.minSavingRatio ?? 0.75;
  const quality = options.quality ?? 86;
  const visible = await pagesWithVisibleText(pdfBytes);
  const doc = await PDFDocument.load(pdfBytes, { updateMetadata: false });
  const pdfjsDoc = await platform.loadPdf(pdfBytes);
  const reports: CleanPageReport[] = [];
  try {
    for (let i = 0; i < doc.getPageCount(); i++) {
      const n = i + 1;
      const rep: CleanPageReport = { pageNumber: n, action: 'untouched-skipped', skewDeg: 0, figures: 0 };
      reports.push(rep);
      if (options.pages && !options.pages.includes(n)) continue;
      try {
        const { count: images, info } = pageImages(doc, i);
        if (visible[i] || images === 0) { rep.action = 'untouched-vector'; continue; }
        if (images > 1) { rep.action = 'untouched-layered'; continue; }
        const cropBox = doc.getPage(i).getCropBox();
        // Render at the scan's own resolution when it is lower than `dpi`: no upsampling blur, less work, smaller output.
        const native = info && info.width > 0 ? info.width / (cropBox.width / 72) : 0;
        const pageDpi = native >= 72 && native < dpi * 0.97 ? native : dpi;
        const page = await pdfjsDoc.getPage(n);
        const hasText = (await page.getTextContent()).items.some(it => 'str' in it && it.str.trim().length > 0);
        const canvas = await renderPageToCanvas(platform, page, pageDpi);
        page.cleanup();
        const colourFree = isColourFree(platform.canvasToImage(canvas, pageDpi));
        let gray = canvasToGray(platform, canvas, pageDpi);
        const skew = estimateSkew(gray, options.maxSkewDeg ?? 6, { ink: 'local' });
        rep.skewDeg = Math.abs(skew.angle) >= 0.05 && skew.confidence > 1.3 ? skew.angle : 0;
        rep.skewConfidence = Math.round(skew.confidence * 100) / 100;
        rep.figures = findFigureRegions(gray).length;
        const sourceBilevel = info?.bilevel ?? isNearlyBilevel(gray);
        // The page decides: rewrite when it is measurably skewed or speckled; a level, clean gray JPEG scan is only a candidate
        // (re-written below when that saves real bytes); a level, clean, compact or bilevel scan is left exactly as it is.
        const reasons: string[] = [];
        if (Math.abs(rep.skewDeg) >= minSkew) reasons.push('skew');
        if (sourceBilevel ? speckleFraction(gray, pageDpi) > SPECKLE_FRACTION : impulseNoiseFraction(gray) > 0.001) reasons.push('speckle');
        const sizeTrial = reasons.length === 0 && !!info?.jpeg && info.bytes > 0 && colourFree;
        if (reasons.length === 0 && !options.force && !sizeTrial) { rep.action = 'untouched-level'; continue; }
        if (hasText && reasons.includes('skew')) { rep.action = 'untouched-skipped'; rep.skewDeg = 0; rep.note = 'has a text layer that rotating would misplace; run clean before searchable, or use clean on a copy without text'; continue; }
        if (doc.getPage(i).getRotation().angle !== 0) { rep.action = 'untouched-skipped'; rep.note = 'rotated page (/Rotate) is not re-rastered'; continue; }
        // Speckle first, at the resolution it was made at (before any resampling smears it).
        if (sourceBilevel) despeckle(gray, speckleLimit(pageDpi) / 2); else if (impulseNoiseFraction(gray) > 0.001) removeImpulseNoise(gray); // only pages that are measurably speckled: on a clean scan the filter eats real detail
        let angle = Math.abs(rep.skewDeg) < minSkew ? 0 : rep.skewDeg;
        if (angle !== 0) angle = refineSkew(gray, angle, 0.25, { ink: 'local' });
        rep.skewDeg = angle;
        if (angle !== 0) gray = rotateGray(gray, -angle, 255, true);
        if (!sourceBilevel) gray = normalizeBackground(gray, 64, 210);
        const { width, height } = gray;
        const figures = sourceBilevel ? findFigureRegions(gray).map(r => padRect(r, gray, Math.round(pageDpi / 50))) : [];
        const gimage = async (g: GrayImage): Promise<PDFRef> => {
          if (!options.encodeJpeg) throw new Error('a JPEG encoder is needed for gray pages');
          const jpeg = await options.encodeJpeg(grayToCanvas(platform, g), quality);
          newBytes += jpeg.length;
          return doc.context.register(PDFRawStream.of(doc.context.obj({ Type: 'XObject', Subtype: 'Image', Width: g.width, Height: g.height, ColorSpace: jpegComponents(jpeg) === 1 ? 'DeviceGray' : 'DeviceRGB', BitsPerComponent: 8, Filter: 'DCTDecode', Length: jpeg.length }) as PDFDict, jpeg));
        };
        let newBytes = 0;
        const xobjects: Record<string, PDFRef> = {};
        const draws: string[] = [];
        const pw = cropBox.width;
        const ph = cropBox.height;
        if (sourceBilevel) {
          // Text and line art stay bilevel; photo / halftone boxes are kept as gray JPEG on top.
          const stream = doc.context.flateStream(packBits(gray, 128, figures), { Type: 'XObject', Subtype: 'Image', Width: width, Height: height, ColorSpace: 'DeviceGray', BitsPerComponent: 1 });
          xobjects.ImClean = doc.context.register(stream);
          newBytes += stream.getContentsSize();
          draws.push(`q ${pw.toFixed(3)} 0 0 ${ph.toFixed(3)} ${cropBox.x.toFixed(3)} ${cropBox.y.toFixed(3)} cm /ImClean Do Q`);
          for (let k = 0; k < figures.length; k++) {
            const r = figures[k];
            xobjects[`ImFig${k}`] = await gimage(normalizeBackground(cropGray(gray, r), 64, 210));
            const sx = pw / width, sy = ph / height;
            draws.push(`q ${(r.w * sx).toFixed(3)} 0 0 ${(r.h * sy).toFixed(3)} ${(cropBox.x + r.x * sx).toFixed(3)} ${(cropBox.y + (height - r.y - r.h) * sy).toFixed(3)} cm /ImFig${k} Do Q`);
          }
          rep.action = 'rerastered-bilevel';
          if (reasons.length === 1 && reasons[0] === 'speckle' && !options.force && info && info.bytes > 0 && newBytes > info.bytes) {
            rep.action = 'untouched-level'; rep.note = `despeckling would grow the page (${newBytes} > ${info.bytes} bytes)`; continue;
          }
        } else {
          xobjects.ImClean = await gimage(gray);
          if (sizeTrial && !options.force) {
            if (newBytes > info!.bytes * minSaving) { rep.action = 'untouched-level'; rep.skewDeg = 0; rep.note = `re-encoding saves only ${Math.round((1 - newBytes / info!.bytes) * 100)}%`; continue; }
            reasons.push('oversized');
          }
          draws.push(`q ${pw.toFixed(3)} 0 0 ${ph.toFixed(3)} ${cropBox.x.toFixed(3)} ${cropBox.y.toFixed(3)} cm /ImClean Do Q`);
          rep.action = 'rerastered-gray';
          if (reasons.length === 1 && reasons[0] === 'speckle' && !options.force && info && info.bytes > 0 && newBytes > info.bytes) {
            rep.action = 'untouched-level'; rep.note = `despeckling would grow the page (${newBytes} > ${info.bytes} bytes)`; continue;
          }
        }
        rep.reasons = reasons;
        const target = doc.getPage(i);
        if (hasText && info) {
          // Keep the page's own content (its hidden text layer, in its place). Our new images are drawn first, underneath;
          // the old image name now points to an empty mask so the old picture no longer shows. No rotation happens on this path.
          const res = target.node.Resources()!;
          const oldXo = res.lookup(N('XObject'), PDFDict) as PDFDict;
          const newXo = oldXo.clone(doc.context);
          newXo.set(info.key, doc.context.register(doc.context.flateStream(new Uint8Array([0x80]), { Type: 'XObject', Subtype: 'Image', Width: 1, Height: 1, ImageMask: true, BitsPerComponent: 1 })));
          for (const [name, ref] of Object.entries(xobjects)) newXo.set(N(name), ref);
          const newRes = res.clone(doc.context);
          newRes.set(N('XObject'), newXo);
          const orig = target.node.get(N('Contents'));
          const origObj = orig instanceof PDFRef ? doc.context.lookup(orig) : orig;
          const parts: unknown[] = [doc.context.register(doc.context.flateStream(draws.join('\n')))];
          if (origObj instanceof PDFArray) for (let k = 0; k < origObj.size(); k++) parts.push(origObj.get(k)); else if (orig) parts.push(orig);
          target.node.set(N('Contents'), doc.context.obj(parts as never));
          target.node.set(N('Resources'), newRes);
          rep.note = 'text layer kept in place';
        } else {
          target.node.set(N('Contents'), doc.context.register(doc.context.flateStream(draws.join('\n'))));
          target.node.set(N('Resources'), doc.context.obj({ XObject: xobjects, ProcSet: ['PDF', 'ImageB', 'ImageC'] }));
        }
      } catch (e) {
        rep.action = 'failed';
        rep.note = (e as Error).message;
      }
    }
  } finally {
    await pdfjsDoc.loadingTask.destroy();
  }
  dropUnreachable(doc);
  const bytes = await doc.save({ useObjectStreams: true, addDefaultPage: false });
  return { bytes, pages: reports, bytesIn: pdfBytes.length, bytesOut: bytes.length };
}
