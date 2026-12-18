/**
 * Words for one page, from the right source. Born-digital pages use the PDF's
 * own text layer. Scans (a page-sized image under the text, e.g. the hidden
 * Internet Archive or Google Books layer) are read by OCR: the old hidden
 * layer is never used for them. Pure TypeScript, no DOM.
 */
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { Box, Word } from '../doc/model';
import type { OcrService } from '../ocr/service';
import { extractTextLayerWords } from '../ocr/textLayer';
import type { Platform, PlatformCanvas } from '../platform/types';
import { renderRotatedCanvas } from './rotate';
import { canvasToGray, grayToCanvas } from '../imaging/gray';
import { rotateGray } from '../imaging/ops';
import { estimateSkew } from '../imaging/skew';
import { normalizeWords } from './normalizeWords';
import { rereadNumbers } from './numberReread';
import { detectNewspaperColumns, type NewspaperColumns } from '../layout/newspaper';
import { stripLeadersFromCanvas, stripRulingLines, stripUnderlines, type Rule } from './leaderStrip';

export type WordSourceMode = 'auto' | 'text' | 'ocr';

export interface PageWordsOptions {
  /** auto: text layer for born-digital pages, OCR for scans; text: always the text layer; ocr: always OCR. */
  source?: WordSourceMode;
  ocrService?: OcrService;
  dpi?: number;
  psm?: number;
  /** Lets OCR try a sideways page (needs the platform that made the OCR service). Without it, sideways pages are read as they are. */
  platform?: Platform;
  /** Erase dotted leaders from the page image before OCR (census tables, indexes, catalogs). Needs `platform`. */
  stripLeaders?: boolean;
  /** Erase long ruling lines before OCR and report them in `rules` (ruled tables). Needs `platform`. */
  stripRules?: boolean;
  /** With `stripLeaders`, also erase short typed underlines under figures (default true). */
  stripUnderlines?: boolean;
  /** Level a skewed scan before OCR and rule detection (projection-profile skew estimate). Default true when `platform` is given. */
  deskew?: boolean;
  /** Smallest skew (degrees) worth levelling. Default 0.25. Plain-text readers use a larger value: resampling a nearly level page blurs it and costs more OCR accuracy than the tilt does. */
  deskewMinAngle?: number;
  /** Read figures the page reading was unsure of a second time, cut out of the page at several sizes, and let the readings vote (index, listing, catalog). Needs `platform`. */
  rereadNumbers?: boolean;
  /** Look for the equal-width columns of a broadsheet scan (vertical rules and gutters) and report them in `newspaper`. Scans only. */
  newspaperColumns?: boolean;
}

export interface PageWords {
  pageNumber: number;
  width: number;
  height: number;
  words: Word[];
  /** What the words were read from. */
  source: 'textLayer' | 'ocr';
  /** True when the page is mostly one big image. */
  isScan: boolean;
  /** Ruling lines found (and erased) before OCR, in the rotated page frame, when `stripRules` was on. */
  rules?: { horizontal: Rule[]; vertical: Rule[] };
  /** Degrees the page image was levelled by before OCR (0 when it was straight or not touched). */
  skew?: number;
  /** Extra clockwise rotation (0, 90, 180, 270) applied to read a sideways scan. Word boxes are in the rotated page frame. */
  rotation: number;
  /** Column lattice of a newspaper-style page (gutter x positions in points), when `newspaperColumns` was on and the page looked like one. */
  newspaper?: NewspaperColumns;
}

type OpsTable = Record<string, number>;
let opsPromise: Promise<OpsTable> | undefined;

/** pdf.js operator numbers (they differ between versions, so read them from the library). */
export async function loadOps(): Promise<OpsTable> {
  // The Node platform registers the operators of the pdf.js build it loaded; otherwise this is the browser build. No Node global is read here.
  opsPromise ??= (async () => (await import('pdfjs-dist') as unknown as { OPS: OpsTable }).OPS)();
  return opsPromise;
}

/** Called by a platform that loads its own pdf.js build (the Node one), so operator numbers come from the build that made the pages. */
export function registerPdfOps(ops: OpsTable): void {
  opsPromise = Promise.resolve(ops);
}

/** Boxes (page points, origin top-left) of every image painted on the page. */
export async function imageBoxes(page: PDFPageProxy): Promise<Box[]> {
  const ops = await loadOps();
  const list = await page.getOperatorList();
  const vt = page.getViewport({ scale: 1 }).transform as number[];
  let ctm = [1, 0, 0, 1, 0, 0];
  const stack: number[][] = [];
  const boxes: Box[] = [];
  const imageOps = new Set([ops.paintImageXObject, ops.paintInlineImageXObject, ops.paintImageMaskXObject, ops.paintJpegXObject].filter(v => v !== undefined));
  for (let i = 0; i < list.fnArray.length; i++) {
    const fn = list.fnArray[i];
    if (fn === ops.save) stack.push(ctm);
    else if (fn === ops.restore) ctm = stack.pop() ?? ctm;
    else if (fn === ops.transform) ctm = mul(ctm, list.argsArray[i] as number[]);
    else if (imageOps.has(fn)) {
      // The image fills the unit square under the current matrix.
      const m = mul(vt, ctm);
      const xs = [m[4], m[4] + m[0], m[4] + m[2], m[4] + m[0] + m[2]];
      const ys = [m[5], m[5] + m[1], m[5] + m[3], m[5] + m[1] + m[3]];
      const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
      boxes.push({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
    }
  }
  return boxes;
}

/**
 * How much of the page's drawn text is invisible (render mode 3, the hidden layer under a scan).
 * `shown` counts text-showing operators, `invisible` those drawn invisibly.
 */
export async function textVisibility(page: PDFPageProxy): Promise<{ shown: number; invisible: number }> {
  const ops = await loadOps();
  const list = await page.getOperatorList();
  const show = new Set([ops.showText, ops.showSpacedText, ops.nextLineShowText, ops.nextLineSetSpacingShowText].filter(v => v !== undefined));
  let mode = 0;
  let shown = 0, invisible = 0;
  for (let i = 0; i < list.fnArray.length; i++) {
    const fn = list.fnArray[i];
    if (fn === ops.setTextRenderingMode) mode = list.argsArray[i] as unknown as number;
    else if (show.has(fn)) { shown++; if (mode === 3) invisible++; }
  }
  return { shown, invisible };
}

/** Fraction of the page covered by the largest painted image (0..1). */
export async function largestImageCoverage(page: PDFPageProxy): Promise<number> {
  const vp = page.getViewport({ scale: 1 });
  const boxes = await imageBoxes(page);
  return boxes.reduce((m, b) => Math.max(m, (b.w * b.h) / (vp.width * vp.height)), 0);
}

function mul(a: number[], b: number[]): number[] {
  return [
    a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}

/** Words for one page following the source rules above. */
export async function getPageWords(doc: PDFDocumentProxy, pageNumber: number, options: PageWordsOptions = {}): Promise<PageWords> {
  const mode = options.source ?? 'auto';
  const page = await doc.getPage(pageNumber);
  try {
    const vp = page.getViewport({ scale: 1 });
    const width = Math.round(vp.width * 100) / 100;
    const height = Math.round(vp.height * 100) / 100;
    const coverage = mode === 'text' ? 0 : await largestImageCoverage(page);
    const isScan = coverage >= 0.5; // measured: IA scans draw their hidden text in a visible mode, so text visibility cannot tell them from slides
    const useOcr = mode === 'ocr' || (mode === 'auto' && isScan);
    if (useOcr) {
      if (!options.ocrService) throw new Error('This page is a scan and needs OCR, but no OCR service was given.');
      const dpi = options.dpi ?? 300;
      let words: Word[];
      let rules: PageWords['rules'];
      // canvases for the second reading of figures: same levelling and leader erasing as the page reading, other resolutions
      const reread = async (ws: Word[], base: PlatformCanvas, rot: number, angle: number): Promise<Word[]> => {
        const platform = options.platform!;
        const canvasAt = async (d: number): Promise<PlatformCanvas> => {
          if (d === dpi) return base;
          let c = await renderRotatedCanvas(platform, page, d, rot);
          if (angle) c = grayToCanvas(platform, rotateGray(canvasToGray(platform, c, d), -angle));
          if (options.stripLeaders) { stripLeadersFromCanvas(platform, c, d); if (options.stripUnderlines !== false) stripUnderlines(c, platform.canvasToImage(c, d), d); }
          return c;
        };
        return (await rereadNumbers(ws, options.ocrService!, { canvasAt }, { dpis: [dpi, Math.round(dpi * 1.5), dpi * 2] })).words;
      };
      let skew = 0;
      let newspaper: NewspaperColumns | undefined;
      if (options.platform) {
        const raw = await renderRotatedCanvas(options.platform, page, dpi, 0);
        const lv = leveled(options.platform, raw, dpi, options.deskew !== false && isScan, options.deskewMinAngle);
        skew = lv.angle;
        const canvas = lv.canvas;
        const columnGray = options.newspaperColumns && isScan ? canvasToGray(options.platform, canvas, dpi) : undefined;
        if (options.stripRules) rules = stripRulingLines(canvas, options.platform.canvasToImage(canvas, dpi), dpi);
        if (options.stripLeaders) { stripLeadersFromCanvas(options.platform, canvas, dpi); if (options.stripUnderlines !== false) stripUnderlines(canvas, options.platform.canvasToImage(canvas, dpi), dpi); }
        words = await options.ocrService.recognizeCanvas(canvas, dpi, { psm: options.psm });
        if (options.rereadNumbers) words = await reread(words, canvas, 0, skew);
        if (columnGray) newspaper = detectNewspaperColumns(columnGray, words, width, height);
      } else {
        words = (await options.ocrService.ocrPage(page, { dpi, psm: options.psm })).words;
      }
      let rotation = 0;
      let outW = width, outH = height;
      if (options.platform && isScan && looksSideways(words)) {
        const trial = [90, 270];
        let best = { rotation: 0, score: qualityScore(words) };
        for (const rot of trial) {
          const canvas = await renderRotatedCanvas(options.platform, page, 150, rot);
          const w = await options.ocrService.recognizeCanvas(canvas, 150, { psm: options.psm });
          const score = qualityScore(w);
          if (score > best.score * 1.5 && score > 20) best = { rotation: rot, score };
        }
        if (best.rotation) {
          const lv = leveled(options.platform, await renderRotatedCanvas(options.platform, page, dpi, best.rotation), dpi, options.deskew !== false, options.deskewMinAngle);
          skew = lv.angle;
          const canvas = lv.canvas;
          if (options.stripRules) rules = stripRulingLines(canvas, options.platform.canvasToImage(canvas, dpi), dpi);
          if (options.stripLeaders) { stripLeadersFromCanvas(options.platform, canvas, dpi); if (options.stripUnderlines !== false) stripUnderlines(canvas, options.platform.canvasToImage(canvas, dpi), dpi); }
          words = await options.ocrService.recognizeCanvas(canvas, dpi, { psm: options.psm });
          if (options.rereadNumbers) words = await reread(words, canvas, best.rotation, skew);
          rotation = best.rotation;
          newspaper = undefined;
          if (rotation === 90 || rotation === 270) { outW = height; outH = width; }
        }
      }
      return { pageNumber, width: outW, height: outH, words, source: 'ocr', isScan, rotation, ...(skew ? { skew } : {}), ...(rules ? { rules } : {}), ...(newspaper ? { newspaper } : {}) };
    }
    const words = normalizeWords(await extractTextLayerWords(page));
    return { pageNumber, width, height, words, source: 'textLayer', isScan, rotation: 0 };
  } finally {
    page.cleanup();
  }
}

/** Levels the canvas when the text lines are measurably skewed. Returns the canvas to use and the angle removed. */
function leveled(platform: Platform, canvas: PlatformCanvas, dpi: number, enabled: boolean, minAngle = 0.25): { canvas: PlatformCanvas; angle: number } {
  if (!enabled) return { canvas, angle: 0 };
  const gray = canvasToGray(platform, canvas, dpi);
  const { angle, confidence } = estimateSkew(gray, 5);
  if (Math.abs(angle) < minAngle || confidence < 1.03) return { canvas, angle: 0 };
  return { canvas: grayToCanvas(platform, rotateGray(gray, -angle)), angle };
}

/** Words that look like real words: 3+ letters, confident. A sideways page scores low. */
function qualityScore(words: Word[]): number {
  return words.filter(w => w.confidence >= 75 && /^[A-Za-z]{3,}[.,;:]?$/.test(w.text)).length;
}

/** True when a first OCR pass found plenty of words but few of them read as words. */
function looksSideways(words: Word[]): boolean {
  if (words.length < 40) return false;
  return qualityScore(words) / words.length < 0.25;
}
