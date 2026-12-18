import type { PDFPageProxy } from 'pdfjs-dist';
import type { Word } from '../doc/model';
import type { PageVectors, Rect } from './vector';
import { createOcrService, type OcrService } from '../ocr/service';
import { extractTextLayerWords } from '../ocr/textLayer';
import type { Platform } from '../platform/types';
import { detectFields, type DetectedField, type DetectOptions } from './detect';
import { looksScanned, rasterStructure, ringRules } from './raster';
import type { LevelFrame } from './rasterstruct';
import { extractVectors, mergeRules, type Rule } from './vector';

export interface PageDetection {
  /** 1-based page number. */
  page: number;
  /** Page size in points after rotation. */
  width: number;
  height: number;
  /** 'vector' when the page's own lines were used, 'raster' when they were read from pixels. */
  lines: 'vector' | 'raster';
  /** 'textLayer' or 'ocr'. */
  words: 'textLayer' | 'ocr';
  fields: DetectedField[];
}

export interface DetectPageOptions extends DetectOptions {
  /** OCR for pages without a text layer: 'auto' (default) or 'off'. */
  ocr?: 'auto' | 'off';
  ocrService?: OcrService;
  /** OCR resolution (default 200). */
  ocrDpi?: number;
}

/** PDF user-space rectangle [x1, y1, x2, y2] (origin bottom-left, unrotated) for a top-left page box. */
export function toPdfRect(page: PDFPageProxy, box: { x: number; y: number; w: number; h: number }): [number, number, number, number] {
  const viewport = page.getViewport({ scale: 1 });
  const [ax, ay] = viewport.convertToPdfPoint(box.x, box.y) as [number, number];
  const [bx, by] = viewport.convertToPdfPoint(box.x + box.w, box.y + box.h) as [number, number];
  return [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)];
}

/**
 * OCR reads ruled lines and comb walls as letters ("|", "l", "HENNE"). A word a ruled line runs through, or a bare
 * line-like mark lying on a rule, is the rule's own ink, not printed text.
 */
export function dropRuleNoise(words: Word[], vec: PageVectors): Word[] {
  return words.filter(w => {
    const b = w.box;
    const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
    const crossed = vec.rules.some(r => r.dir === 'v'
      ? r.at > b.x + 1.5 && r.at < b.x + b.w - 1.5 && r.from < cy && r.to > cy && r.to - r.from >= 6
      : Math.abs(r.at - cy) < b.h * 0.2 && r.from < cx && r.to > cx && r.to - r.from >= 12 && b.w >= 8);
    if (crossed) return false;
    const mark = /^[|\[\]()_.\-!lI1/\\]{1,4}$/.test(w.text);
    return !(mark && vec.rules.some(r => (r.dir === 'v' ? Math.abs(r.at - cx) <= 3 && r.from - 2 <= cy && r.to + 2 >= cy : Math.abs(r.at - cy) <= 3 && r.from - 2 <= cx && r.to + 2 >= cx)));
  });
}

/** A box found in the levelled frame, as the axis-aligned bounds of its corners in the stored scan. */
function boxToPage(frame: LevelFrame, b: { x: number; y: number; w: number; h: number }) {
  const pts = [frame.toPage(b.x, b.y), frame.toPage(b.x + b.w, b.y), frame.toPage(b.x, b.y + b.h), frame.toPage(b.x + b.w, b.y + b.h)];
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

export interface PageRead {
  vec: PageVectors;
  words: Word[];
  linesFrom: PageDetection['lines'];
  wordsFrom: PageDetection['words'];
  /** Set when the scan was tilted: `vec` and `words` are in the levelled frame. */
  frame?: LevelFrame;
}

/** Reads what a page shows: its lines and boxes (from the drawing, or from the pixels of a scan) and its words. */
export async function readPage(platform: Platform, page: PDFPageProxy, options: DetectPageOptions = {}): Promise<PageRead> {
  const vec = await extractVectors(page);
  let linesFrom: PageDetection['lines'] = 'vector';
  let frame: LevelFrame | undefined;
  let rings: Rect[] = [];
  let slashes: { x: number; y: number; w: number; h: number }[] = [];
  // A page with its own text and only pictures of part of its area (a pasted strip of ruled lines) is a text page, not a scan.
  const pageArea = vec.width * vec.height;
  const biggestPic = Math.max(0, ...(vec.imageRects ?? []).map(r => r.w * r.h));
  const textLayer: Word[] = await extractTextLayerWords(page);
  const isScan = looksScanned(vec) && (biggestPic >= 0.4 * pageArea || textLayer.length < 20);
  if (isScan) {
    const st = await rasterStructure(platform, page);
    vec.rules = mergeRules([...vec.rules, ...st.rules]);
    rings = st.rings;
    slashes = st.slashes;
    vec.shade = st.shade;
    frame = st.frame.angle === 0 ? undefined : st.frame;
    linesFrom = 'raster';
  }
  else if (!(options.plainForms === false)) {
    // A text page with pasted pictures (a scanned strip of ruled lines, tick boxes): read the picture's pixels like a scan
    // region. Rules and small boxes inside a picture join the page's own lines; nothing outside a picture is taken from pixels.
    // Any picture 12 pt wide or more, however thin (a rule stored as its own picture); specks and slivers under 3 pt both ways are ignored.
    const pics = (vec.imageRects ?? []).filter(r => (r.w >= 12 || r.h >= 12) && (r.w >= 3 || r.h >= 3));
    if (pics.length) {
      const st = await rasterStructure(platform, page, 200, pics);
      {
        // A page placed slightly rotated (a 0.17 degree scan) is read in its levelled frame: bring the finds back to page coordinates.
        const fr = st.frame.angle === 0 ? undefined : st.frame;
        const rules = fr ? st.rules.map(r => {
          const a = r.dir === 'h' ? fr.toPage(r.from, r.at) : fr.toPage(r.at, r.from), b = r.dir === 'h' ? fr.toPage(r.to, r.at) : fr.toPage(r.at, r.to);
          return r.dir === 'h' ? { ...r, at: (a[1] + b[1]) / 2, from: Math.min(a[0], b[0]), to: Math.max(a[0], b[0]) } : { ...r, at: (a[0] + b[0]) / 2, from: Math.min(a[1], b[1]), to: Math.max(a[1], b[1]) };
        }) : st.rules;
        const rings = fr ? st.rings.map(r => ({ ...r, ...boxToPage(fr, r) })) : st.rings;
        const inRect = (p: { x: number; y: number; w: number; h: number }, x0: number, x1: number, y0: number, y1: number) => x0 >= p.x - 3 && x1 <= p.x + p.w + 3 && y0 >= p.y - 3 && y1 <= p.y + p.h + 3;
        // A rule inside a picture, cut at the picture's edge (typed print drawn over the picture can extend a rendered rule beyond it).
        const clip = (p: { x: number; y: number; w: number; h: number }, r: Rule): Rule | undefined => {
          if (r.dir === 'h') {
            if (r.at < p.y - 3 || r.at > p.y + p.h + 3) return undefined;
            const from = Math.max(r.from, p.x), to = Math.min(r.to, p.x + p.w);
            return to - from >= 12 && to - from >= 0.4 * (r.to - r.from) ? { ...r, from, to } : undefined;
          }
          if (r.at < p.x - 3 || r.at > p.x + p.w + 3) return undefined;
          const from = Math.max(r.from, p.y), to = Math.min(r.to, p.y + p.h);
          return to - from >= 12 && to - from >= 0.4 * (r.to - r.from) ? { ...r, from, to } : undefined;
        };
        const allRules = rules.filter(r => r.to - r.from >= 12).map(r => (r.width <= 2.5 ? { ...r, width: 0.6 } : r));
        const found: Rule[] = [];
        const boxes: Rect[] = [];
        for (const pic of pics) {
          const rs = allRules.map(r => clip(pic, r)).filter((r): r is Rule => !!r);
          const bs = rings.filter(r => inRect(pic, r.x, r.x + r.w, r.y, r.y + r.h));
          // A figure (a CFD mesh, hatching, a plot grid) is a dense texture of crossing lines and regular cells, not a strip of answer lines.
          const nh = rs.filter(r => r.dir === 'h').length, nv = rs.length - nh;
          if (bs.length >= 8 || (nh >= 4 && nv >= 4) || rs.length > 40) continue;
          // An answer line or tick box in a picture has printed text to its left or above (or, for a tick, beside it).
          const labelled = (r: Rule) => textLayer.some(w => {
            const cy = w.box.y + w.box.h / 2;
            return (cy >= r.at - 40 && cy <= r.at + 3 && w.box.x + w.box.w <= r.from + 3 && r.from - (w.box.x + w.box.w) <= 250) ||
              (w.box.y + w.box.h <= r.at - 1 && w.box.y + w.box.h >= r.at - 32 && w.box.x < r.to && w.box.x + w.box.w > r.from);
          });
          const tickLabelled = (b: Rect) => textLayer.some(w => Math.abs(w.box.y + w.box.h / 2 - (b.y + b.h / 2)) <= 9 && ((w.box.x >= b.x + b.w - 1 && w.box.x - (b.x + b.w) <= 45) || (w.box.x + w.box.w <= b.x + 1 && b.x - (w.box.x + w.box.w) <= 45)));
          // Lines under a labelled line (a stack: the prompt sits over the first line only) belong to it.
          const hs = rs.filter(r => r.dir === 'h').sort((a, b) => a.at - b.at).reduce((acc: Rule[], r) => {
            if (labelled(r) || acc.some(o => r.at - o.at >= 8 && r.at - o.at <= 40 && Math.min(r.to, o.to) - Math.max(r.from, o.from) >= 0.5 * (r.to - r.from))) acc.push(r);
            return acc;
          }, []);
          found.push(...hs, ...(hs.length ? rs.filter(r => r.dir === 'v') : []));
          boxes.push(...bs.filter(tickLabelled));
        }
        // A picture's rule that lies on the same line as one the page draws itself (a few tenths of a point apart, overlapping or nearly touching) extends that rule.
        const lone = found.filter(r => {
          if (r.dir !== 'h') return true;
          const mate = vec.rules.find(o => o.dir === 'h' && Math.abs(o.at - r.at) <= 2.5 && r.from <= o.to + 8 && r.to >= o.from - 8);
          if (!mate) return true;
          mate.from = Math.min(mate.from, r.from);
          mate.to = Math.max(mate.to, r.to);
          return false;
        });
        if (lone.length || boxes.length) {
          vec.rules = mergeRules([...vec.rules, ...lone, ...boxes.flatMap(ringRules)]);
          vec.rects.push(...boxes);
        }
      }
    }
  }
  let words: Word[] = textLayer;
  let wordsFrom: PageDetection['words'] = 'textLayer';
  if (words.length < 3 && (options.ocr ?? 'auto') === 'auto') {
    const service = options.ocrService ?? createOcrService(platform, { maxWorkers: 2 });
    try {
      words = (await service.ocrPage(page, { dpi: options.ocrDpi ?? 200, psm: 11 })).words;
      wordsFrom = 'ocr';
    } finally {
      if (!options.ocrService) await service.close();
    }
  }
  // A tilted scan is read in its levelled frame; the words move with it.
  if (frame) words = words.map(w => { const [x, y] = frame!.toLevel(w.box.x + w.box.w / 2, w.box.y + w.box.h / 2); return { ...w, box: { x: x - w.box.w / 2, y: y - w.box.h / 2, w: w.box.w, h: w.box.h } }; });
  if (linesFrom === 'raster') {
    // A big round letter of a heading ("o" in "Members") is not a rating circle: a ring inside a longer printed word is a letter.
    const inWord = (w: Word, r: Rect) => w.box.x < r.x + r.w / 2 && w.box.x + w.box.w > r.x + r.w / 2 && w.box.y < r.y + r.h / 2 && w.box.y + w.box.h > r.y + r.h / 2;
    rings = rings.filter(r => !words.some(w => /^\p{L}{4,}$/u.test(w.text) && r.w <= 0.6 * w.box.w && inWord(w, r) && rings.filter(o => inWord(w, o)).length < 2));
    vec.rects.push(...rings);
    vec.rules = mergeRules([...vec.rules, ...rings.flatMap(ringRules)]);
    // OCR reads an empty tick box or circle as stray letters ("o", "oOo"); rings are found empty, so a word centred in one is noise.
    words = words.filter(w => !rings.some(r => w.box.x + w.box.w / 2 > r.x - 2 && w.box.x + w.box.w / 2 < r.x + r.w + 2 && w.box.y + w.box.h / 2 > r.y - 2 && w.box.y + w.box.h / 2 < r.y + r.h + 2));
    // Slashes read from the ink (OCR often drops them) stand in as words, so written dates can be found.
    words = [...words.filter(w => !slashes.some(sl => Math.abs(w.box.x + w.box.w / 2 - sl.x - sl.w / 2) < 4 && Math.abs(w.box.y + w.box.h / 2 - sl.y - sl.h / 2) < 5)), ...slashes.map(sl => ({ text: '/', box: { x: sl.x, y: sl.y, w: sl.w, h: sl.h }, confidence: 60, baseline: sl.y + sl.h, source: 'ocr' as const }))];
  }
  if (linesFrom === 'raster') words = dropRuleNoise(words, vec);
  return { vec, words, linesFrom, wordsFrom, frame };
}

/**
 * Bounds of tilted slots can overlap their neighbours (a stacked pair of long lines). Trim each overlapping pair back
 * to the middle of the shared strip, along the axis where they overlap least, so no two widgets touch.
 */
export function separateBoxes(fields: DetectedField[]): void {
  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    for (let i = 0; i < fields.length; i++) for (let j = i + 1; j < fields.length; j++) {
      const a = fields[i].box, b = fields[j].box;
      const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      if (ox <= 0.1 || oy <= 0.1) continue;
      changed = true;
      const gap = 0.15;
      if (oy <= ox) {
        const [up, down] = a.y <= b.y ? [a, b] : [b, a];
        const mid = (Math.max(up.y, down.y) + Math.min(up.y + up.h, down.y + down.h)) / 2;
        up.h = Math.max(1, mid - gap - up.y); const bottom = down.y + down.h; down.y = mid + gap; down.h = Math.max(1, bottom - down.y);
      } else {
        const [l, r] = a.x <= b.x ? [a, b] : [b, a];
        const mid = (Math.max(l.x, r.x) + Math.min(l.x + l.w, r.x + r.w)) / 2;
        l.w = Math.max(1, mid - gap - l.x); const right = r.x + r.w; r.x = mid + gap; r.w = Math.max(1, right - r.x);
      }
    }
    if (!changed) break;
  }
}

/** Finds the slots on one page. Works from the page's drawing and text only. */
export async function detectPage(platform: Platform, page: PDFPageProxy, pageNumber: number, options: DetectPageOptions = {}): Promise<PageDetection> {
  const { vec, words, linesFrom, wordsFrom, frame } = await readPage(platform, page, options);
  const fields = detectFields(vec, words, pageNumber, options);
  if (frame) {
    for (const f of fields) { f.box = boxToPage(frame, f.box); if (f.cell) f.cell = boxToPage(frame, f.cell); }
    separateBoxes(fields);
  }
  for (const f of fields) f.pdfRect = toPdfRect(page, f.box);
  return { page: pageNumber, width: vec.width, height: vec.height, lines: linesFrom, words: wordsFrom, fields };
}
