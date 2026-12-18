/**
 * Display-type (headline) reading.
 *
 * Column blocks are read at a scale chosen from the BODY glyphs, so a headline
 * that sits in or across the columns arrives 3 to 5 times too large (or sliced
 * at a gutter) and comes out empty or fragmented. This pass finds lines of
 * large glyphs on the cleaned page, reads each line on its own at a scale
 * where its glyphs are in the reader's sweet spot (usually a DOWNscale), and
 * replaces whatever the column pass read inside those lines.
 *
 * Nothing here knows a document: sizes are relative to the page's own median
 * glyph height.
 */
import type { Box, Word } from '../doc/model';
import { groupWordsIntoLines } from '../doc/model';
import { canvasToGray as _unused } from '../imaging/gray';
import { cropGray, grayToCanvas, otsuThreshold, padGray, resizeGray, type GrayImage, type Rect } from '../imaging/gray';
import { connectedComponents, type Component } from '../imaging/ops';
import type { OcrBlock } from '../imaging/ocr';
import type { Platform } from '../platform/types';
import { splitToken, type Vocabulary } from './lexicon';
import { PSM, type OcrService } from './service';

void _unused;

export interface DisplayOptions {
  /** A column-pass reading at or above this mean confidence gets two extra votes. Default 90. */
  trustConfidence?: number;
  /** Votes the column pass's own reading of a line gets against each display read (1 vote each). Default 1.5. */
  bodyVotes?: number;
  /** A line is read here only when the column pass would render its glyphs this many times the target size or more. Default 1.25. */
  oversize?: number;
  /** Glyph height the column pass scales body text to (EnhancedOcrOptions.targetGlyphPx). Default 22. */
  bodyTargetGlyphPx?: number;
  /** A glyph counts as display type when it is at least this many times the page's median glyph height. Default 1.7. */
  minRatio?: number;
  /** Median glyph height (px) a display line is rescaled to before reading. Default 28 (measured best of 20/28/38/52 on a 200 dpi broadsheet). */
  targetGlyphPx?: number;
  /** Glyph heights (px) tried per line; the reading with the best confidence wins. Default [28, 21, 42]. */
  targets?: number[];
  /** A line is kept only when its mean word confidence reaches this. Default 55. */
  minConfidence?: number;
  /** Read the sizes of a line one at a time and stop when the vote is decided (default true; false reads every size). */
  staged?: boolean;
  /** Most display lines read per page (the largest first). Default 400. */
  maxLines?: number;
}

export interface DisplayLine {
  rect: Rect;
  /** Closing mark found after the last letter: '.' for a round dot, ',' for a tailed one. */
  tail?: '.' | ',';
  /** Median glyph height of the line, px. */
  glyph: number;
}

/**
 * How plausible a reading is: letters of words the document itself uses
 * count in full, other words count by their confidence. Used to choose between
 * two readings of the same ink.
 */
export function readingScore(words: readonly Word[], vocab?: Vocabulary): number {
  let s = 0;
  for (const w of words) {
    const t = splitToken(w.text);
    const conf = w.confidence / 100;
    if (t && vocab?.trusted.has(t.core.toLowerCase())) s += t.core.length * (0.6 + 0.4 * conf);
    else s += w.text.length * 0.4 * conf;
  }
  return s;
}

/** Mean word confidence weighted by word length. */
export function wordsConfidence(words: readonly Word[]): number {
  const chars = words.reduce((s, w) => s + w.text.length, 0);
  return words.reduce((s, w) => s + w.confidence * w.text.length, 0) / Math.max(1, chars);
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? 0;
}

/** Page binarised the way the column finder does it (ink 0, paper 255). */
function binarize(page: GrayImage): GrayImage {
  const thr = Math.min(185, otsuThreshold(page) + 10);
  const data = new Uint8Array(page.data.length);
  for (let i = 0; i < data.length; i++) data[i] = page.data[i] <= thr ? 0 : 255;
  return { ...page, data };
}

/**
 * Lines of display type: components at least `minRatio` times the median glyph
 * height, chained left to right while the gap stays under one glyph height.
 */
export function findDisplayLines(bin: GrayImage, options: DisplayOptions = {}, comps: Component[] = connectedComponents(bin, 128)): DisplayLine[] {
  const minRatio = options.minRatio ?? 1.7;
  const bodyTarget = options.bodyTargetGlyphPx ?? 22;
  const maxH = bin.height / 6;
  const hs: number[] = [];
  for (const c of comps) if (c.h >= 5 && c.h <= maxH && c.w <= maxH * 2 && c.area >= 8) hs.push(c.h);
  if (hs.length < 30) return [];
  const body = median(hs);
  const big = comps.filter(c => c.h >= body * minRatio && c.h <= body * 14 && c.w <= c.h * 8 && c.w >= c.h * 0.06 && c.area >= body * body * 0.3 && c.h <= bin.height / 5);
  if (big.length < 2) return [];
  big.sort((a, b) => a.x - b.x);
  const parent = big.map((_, i) => i);
  const find = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  for (let i = 0; i < big.length; i++) {
    const a = big[i];
    for (let j = i + 1; j < big.length; j++) {
      const b = big[j];
      const reach = Math.max(a.h, b.h) * 1.0;
      if (b.x - (a.x + a.w) > reach * 4 && b.x - a.x > reach * 12) break; // sorted by x: nothing further can join a
      const gap = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w));
      if (gap > reach) continue;
      const overlap = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      if (overlap < Math.min(a.h, b.h) * 0.4) continue;
      const hr = Math.max(a.h, b.h) / Math.min(a.h, b.h);
      if (hr > 3.2) continue;
      parent[find(i)] = find(j);
    }
  }
  const groups = new Map<number, Component[]>();
  big.forEach((c, i) => { const r = find(i); (groups.get(r) ?? groups.set(r, []).get(r)!).push(c); });
  const lines: DisplayLine[] = [];
  for (const g of groups.values()) {
    const x0 = Math.min(...g.map(c => c.x)), y0 = Math.min(...g.map(c => c.y));
    const x1 = Math.max(...g.map(c => c.x + c.w)), y1 = Math.max(...g.map(c => c.y + c.h));
    const w = x1 - x0, h = y1 - y0;
    const glyph = median(g.map(c => c.h));
    if (g.length < 2 && w < h * 1.6) continue; // a lone large glyph is a drop cap or a speck
    if (w < h * 1.2) continue;
    // a "line" taller than 3 glyphs is a merged blob (photo, border), not a line of type
    if (h > glyph * 3) continue;
    // The column pass scales body type up to `bodyTarget`; a line it would render near that size is read well
    // already. Only lines it would blow up (or that it cannot cut out of the columns) need this pass.
    const asRead = glyph * Math.min(2.5, Math.max(1, bodyTarget / body));
    if (asRead <= (options.targetGlyphPx ?? 28) * (options.oversize ?? 1.25)) continue;
    lines.push({ rect: { x: x0, y: y0, w, h }, glyph });
  }
  // Mixed-case type: the capitals and ascenders make the line, but its x-height letters (and a closing period)
  // lie outside the big boxes. Take in same-row components that are nearly the type's size, so a line is not cut mid-word.
  const rowComps = comps.filter(c => c.h >= 5 && c.area >= 6);
  for (const l of lines) {
    const r = l.rect;
    const base = r.y + r.h;
    for (let pass = 0; pass < 8; pass++) {
      let grew = false;
      for (const c of rowComps) {
        if (c.x >= r.x && c.x + c.w <= r.x + r.w) continue;
        const gap = Math.max(c.x - (r.x + r.w), r.x - (c.x + c.w));
        if (gap > l.glyph * 0.5) continue;
        const cy = c.y + c.h / 2;
        const letter = c.h >= l.glyph * 0.5 && c.h <= l.glyph * 1.3 && cy >= r.y && cy <= r.y + r.h;
        const stop = c.h < l.glyph * 0.5 && c.h >= l.glyph * 0.08 && Math.abs(c.y + c.h - base) <= l.glyph * 0.3 && c.w <= l.glyph * 0.5;
        if (!letter && !stop) continue;
        const nx0 = Math.min(r.x, c.x), nx1 = Math.max(r.x + r.w, c.x + c.w);
        r.x = nx0; r.w = nx1 - nx0;
        grew = true;
      }
      if (!grew) break;
    }
    // A closing period or comma is small and low-contrast at the scale a headline is read at; note it so it can be restored.
    const last = rowComps.filter(c => Math.abs(c.x + c.w - (r.x + r.w)) <= 1 && c.y + c.h >= r.y && c.y <= r.y + r.h).sort((a, b) => b.area - a.area)[0];
    if (last && last.h < l.glyph * 0.5 && last.h >= l.glyph * 0.08 && Math.abs(last.y + last.h - base) <= l.glyph * 0.3 && last.w <= l.glyph * 0.5) l.tail = last.h > last.w * 1.6 ? ',' : '.';
  }
  return lines;
}

function overlapFrac(a: Box | Rect, b: Box | Rect, of: 'min' | 'a'): number {
  const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  if (ox <= 0) return 0;
  return ox / (of === 'a' ? a.w : Math.min(a.w, b.w));
}

/** Rectangles (pixels, work frame) of headline blocks: display lines chained top to bottom into one block. */
function chainLines(lines: DisplayLine[]): DisplayLine[][] {
  const sorted = [...lines].sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);
  const chains: DisplayLine[][] = [];
  for (const l of sorted) {
    const prev = chains.find(ch => {
      const last = ch[ch.length - 1];
      const gap = l.rect.y - (last.rect.y + last.rect.h);
      const hr = Math.max(l.glyph, last.glyph) / Math.max(1, Math.min(l.glyph, last.glyph));
      return gap >= -l.rect.h * 0.3 && gap <= Math.max(l.rect.h, last.rect.h) * 0.8 && hr < 1.5 && overlapFrac(l.rect, last.rect, 'min') >= 0.35;
    });
    if (prev) prev.push(l); else chains.push([l]);
  }
  return chains;
}

export interface DisplayBlock extends OcrBlock {
  /** Rectangle in the original page frame (points) that the block replaces. */
  region: Box;
  /** One rectangle per line read; column words inside these (and only these) are replaced. */
  lineRegions: Box[];
}

/**
 * Reads the display lines of a cleaned page. `toOriginal` maps a point of the
 * work frame (points) back to the page frame; `k` is points per pixel.
 */
export async function readDisplayBlocks(
  service: OcrService,
  platform: Platform,
  work: GrayImage,
  toOriginal: (xPt: number, yPt: number) => [number, number],
  options: DisplayOptions = {},
  bodyWords: readonly Word[] = [],
  vocab?: Vocabulary,
): Promise<DisplayBlock[]> {
  const target = options.targetGlyphPx ?? 28;
  const targets = options.targets ?? [Math.round(target * 0.75), target, Math.round(target * 1.5), target * 2];
  const minConf = options.minConfidence ?? 55;
  const bodyVotes = options.bodyVotes ?? 1.5;
  const dpi = work.dpi;
  const k = 72 / dpi;
  const bin = binarize(work);
  const lines = findDisplayLines(bin, options)
    .sort((a, b) => b.rect.h * b.rect.w - a.rect.h * a.rect.w)
    .slice(0, options.maxLines ?? 400);
  if (!lines.length) return [];
  const chains = chainLines(lines);
  const psm = PSM.SINGLE_LINE;
  /** Rectangle (pixels of the work frame) as a box of the original page in points. */
  const regionOf = (r: { x0: number; y0: number; x1: number; y1: number }, pad: number): Box => {
    const corners = [toOriginal((r.x0 - pad) * k, (r.y0 - pad) * k), toOriginal((r.x1 + pad) * k, (r.y0 - pad) * k), toOriginal((r.x0 - pad) * k, (r.y1 + pad) * k), toOriginal((r.x1 + pad) * k, (r.y1 + pad) * k)];
    const xs = corners.map(c => c[0]), ys = corners.map(c => c[1]);
    return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
  };
  const key = (ws: readonly Word[]) => ws.map(w => w.text.toLowerCase().replace(/[^a-z0-9]/g, '')).join('');

  /** Reads one line at every target size and by vote (the column pass's own reading is one voter). */
  const readLine = async (l: DisplayLine): Promise<Word[] | undefined> => {
    // Room for what the big-glyph boxes leave out: a closing period or comma, a first letter that lies apart.
    const mx = Math.max(4, Math.round(l.glyph * 0.7));
    const my = Math.max(3, Math.round(l.glyph * 0.25));
    const rect = { x: Math.max(0, l.rect.x - mx), y: Math.max(0, l.rect.y - my), w: 0, h: 0 };
    rect.w = Math.min(work.width, l.rect.x + l.rect.w + mx) - rect.x;
    rect.h = Math.min(work.height, l.rect.y + l.rect.h + my) - rect.y;
    const crop = cropGray(work, rect);
    if (crop.width < 8 || crop.height < 8) return undefined;
    const cands: Array<{ words: Word[]; conf: number; key: string; body: boolean }> = [];
    // The column pass's reading of the same ink votes too.
    const area = regionOf({ x0: l.rect.x, y0: l.rect.y, x1: l.rect.x + l.rect.w, y1: l.rect.y + l.rect.h }, l.glyph * 0.15);
    const old = bodyWords.filter(w => { const cx = w.box.x + w.box.w / 2, cy = w.box.y + w.box.h / 2; return cx >= area.x && cx <= area.x + area.w && cy >= area.y && cy <= area.y + area.h; }).sort((a, b) => a.box.x - b.box.x);
    const oldCand = old.length ? { words: old, conf: wordsConfidence(old), key: key(old), body: true } : undefined;
    const tally = () => {
      const v = new Map<string, number>();
      for (const c of oldCand && !cands.includes(oldCand) ? [...cands, oldCand] : cands) v.set(c.key, (v.get(c.key) ?? 0) + (c.body ? (c.conf >= (options.trustConfidence ?? 90) ? bodyVotes + 2 : bodyVotes) : 1));
      return v;
    };
    for (let ti = 0; ti < targets.length; ti++) {
      // Sizes are read one after the other and the rest are skipped once the vote below cannot change: the leading reading is ahead of
      // every other by more than the reads still to come (a line the column pass read well, and the first sizes do not out-vote it).
      if (options.staged !== false && cands.length) {
        const t = [...tally().entries()].sort((a, b) => b[1] - a[1]);
        // only when the column reading leads: a display reading that leads still waits for its last sizes (they can improve which spelling of it is kept)
        if (oldCand && t[0][0] === oldCand.key && t[0][1] - (t[1]?.[1] ?? 0) > targets.length - ti) break;
      }
      const tgt = targets[ti];
      const scale = Math.min(2.5, Math.max(0.15, tgt / Math.max(4, l.glyph)));
      const scaled = Math.abs(scale - 1) < 0.04 ? crop : resizeGray(crop, scale);
      if (scaled.height < 10 || scaled.width < 10) continue;
      const pad = 24;
      const padded = padGray(scaled, pad);
      const effDpi = dpi * (scaled === crop ? 1 : scaled.dpi / dpi);
      const raw = await service.recognizeCanvas(grayToCanvas(platform, padded), effDpi, { psm });
      const offX = (rect.x * 72) / dpi - (pad * 72) / effDpi;
      const offY = (rect.y * 72) / dpi - (pad * 72) / effDpi;
      const lx0 = (l.rect.x - l.glyph * 0.5) * k, lx1 = (l.rect.x + l.rect.w + l.glyph * 0.5) * k;
      const words: Word[] = raw
        .filter(w => w.confidence >= 30 && /[A-Za-z0-9]/.test(w.text))
        .filter(w => { const c = w.box.x + w.box.w / 2 + offX; return c >= lx0 && c <= lx1; })
        .map(w => {
          const cx = w.box.x + w.box.w / 2 + offX;
          const cy = w.box.y + w.box.h / 2 + offY;
          const [ox, oy] = toOriginal(cx, cy);
          return { ...w, box: { x: r3(ox - w.box.w / 2), y: r3(oy - w.box.h / 2), w: w.box.w, h: w.box.h }, baseline: r3(oy + (w.baseline + offY - cy)) };
        });
      if (!words.length) continue;
      const alnum = words.reduce((s, w) => s + (w.text.match(/[A-Za-z0-9]/g)?.length ?? 0), 0) / Math.max(1, words.reduce((s, w) => s + w.text.length, 0));
      if (alnum < 0.75) continue;
      cands.push({ words, conf: wordsConfidence(words), key: key(words), body: false });
    }
    if (!cands.length) return undefined;
    if (oldCand) cands.push(oldCand);
    const votes = tally();
    const maxVotes = Math.max(...votes.values());
    let pool = cands;
    if (maxVotes >= 2) pool = cands.filter(c => votes.get(c.key) === maxVotes);
    const score = (c: { words: Word[]; conf: number }) => readingScore(c.words, vocab) + c.conf * 0.02;
    const best = pool.reduce((a, c) => (score(c) > score(a) ? c : a));
    if (best.body) return undefined; // the column pass read it as well as anything: leave it
    if (best.conf < minConf) return undefined;
    const ws = best.words.map(w => ({ ...w }));
    const lastW = ws[ws.length - 1];
    if (l.tail && lastW) {
      if (/[A-Za-z0-9]$/.test(lastW.text)) lastW.text += l.tail;
      else if (/[.,]$/.test(lastW.text) && l.tail === '.') lastW.text = lastW.text.slice(0, -1) + '.';
    }
    return ws;
  };

  const out = await Promise.all(
    chains.map(async (chain): Promise<DisplayBlock | undefined> => {
      const lineWords: Word[][] = [];
      const kept: DisplayLine[] = [];
      for (const l of [...chain].sort((a, b) => a.rect.y - b.rect.y)) {
        const w = await readLine(l);
        if (w) { lineWords.push(w); kept.push(l); }
      }
      if (!lineWords.length) return undefined;
      const words = lineWords.flat();
      const rectPx = kept.reduce((acc, l) => ({
        x0: Math.min(acc.x0, l.rect.x), y0: Math.min(acc.y0, l.rect.y), x1: Math.max(acc.x1, l.rect.x + l.rect.w), y1: Math.max(acc.y1, l.rect.y + l.rect.h),
      }), { x0: Infinity, y0: Infinity, x1: 0, y1: 0 });
      const region = regionOf(rectPx, median(kept.map(l => l.glyph)) * 0.2);
      const text = lineWords.map(ws => groupWordsIntoLines(ws).map(l => l.text).join(' ')).join('\n');
      const lineRegions = kept.map(l => regionOf({ x0: l.rect.x, y0: l.rect.y, x1: l.rect.x + l.rect.w, y1: l.rect.y + l.rect.h }, l.glyph * 0.15));
      return { box: region, region, lineRegions, words, text, psm, scale: target / Math.max(4, median(kept.map(l => l.glyph))) };
    }),
  );
  return out.filter((b): b is DisplayBlock => !!b);
}

/**
 * Replaces what the column pass read inside each display block and slots the
 * display block into reading order: words of the column blocks that fall in a
 * display region are dropped, and the block that holds the headline is split
 * at it (words above, headline, words below).
 */
export function mergeDisplayBlocks(blocks: OcrBlock[], display: DisplayBlock[]): OcrBlock[] {
  if (!display.length) return blocks;
  let out: OcrBlock[] = blocks.map(b => ({ ...b, words: [...b.words] }));
  const inside = (w: Word, r: Box) => {
    const cx = w.box.x + w.box.w / 2, cy = w.box.y + w.box.h / 2;
    return cx >= r.x && cx <= r.x + r.w && cy >= r.y && cy <= r.y + r.h;
  };
  const ordered = [...display].sort((a, b) => a.region.y - b.region.y || a.region.x - b.region.x);
  for (const d of ordered) {
    const r = d.region;
    const cy = r.y + r.h / 2;
    for (const b of out) b.words = b.words.filter(w => !d.lineRegions.some(lr => inside(w, lr)));
    // The block (in reading order) that holds the headline: first one that overlaps its columns and spans its row.
    let at = out.findIndex(b => overlapFrac(b.box, r, 'min') >= 0.3 && b.box.y <= cy && b.box.y + b.box.h >= cy);
    if (at < 0) at = out.findIndex(b => overlapFrac(b.box, r, 'min') >= 0.3 && b.box.y >= cy);
    if (at < 0) { out.push(d); continue; }
    const host = out[at];
    if (host.box.y <= cy && host.box.y + host.box.h >= cy) {
      // Same block: lines are laid out again by position, so a phrase that shares its row with column text stays in one piece.
      host.words = [...host.words, ...d.words];
    } else out.splice(at, 0, d);
  }
  out = out.map(b => ({ ...b, text: groupWordsIntoLines(b.words).map(l => l.text).join('\n') }));
  return out.filter(b => b.words.length > 0);
}

function r3(n: number): number {
  return Math.round(n * 1000) / 1000;
}
