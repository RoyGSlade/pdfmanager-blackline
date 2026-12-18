/**
 * Second opinion on numbers. A page read as a whole often slips on small bold
 * figures (163 read as 368, 115 as "1s"). The same figure cut out of the page and
 * read as a single line or word, at a few sizes, is far more often right. The
 * readings vote; a figure is only changed when several readings agree on
 * something different from the page reading.
 */
import type { Word } from '../doc/model';
import type { OcrService } from '../ocr/service';
import type { PlatformCanvas } from '../platform/types';

/** Look-alike letters read in place of digits. */
const LOOKALIKE: Record<string, string> = { O: '0', o: '0', D: '0', Q: '0', l: '1', I: '1', '|': '1', i: '1', '!': '1', t: '1', S: '5', s: '5', B: '8', Z: '2', z: '2', g: '9', G: '6', '§': '5', '&': '8' };

export interface RereadOptions {
  /** Reads at these resolutions (the first canvas given is the page's own). */
  dpis?: number[];
  /** Only words below this confidence are re-read. Default 92. */
  maxConfidence?: number;
}

export interface RereadSource {
  /** Page canvas prepared (levelled, leaders erased) at this resolution. */
  canvasAt(dpi: number): Promise<PlatformCanvas>;
}

interface Core { lead: string; core: string; trail: string }

/** Splits "‘368," into leading junk, the figure and trailing stops. */
function splitCore(text: string): Core {
  const m = /^([^A-Za-z0-9$§&|!]*)(.*?)([^A-Za-z0-9§&|!]*)$/.exec(text);
  return m ? { lead: m[1], core: m[2], trail: m[3] } : { lead: '', core: text, trail: '' };
}

/** The figure as digits (look-alikes mapped), or undefined when it is not number-shaped. */
export function figureKey(core: string): string | undefined {
  const c = core.replace(/^[Ll](?=\d{2,})/, '');
  if (c.length < 1 || c.length > 12) return undefined;
  let digits = 0;
  let out = '';
  for (const ch of c) {
    if (/\d/.test(ch)) { digits++; out += ch; } else if (LOOKALIKE[ch] !== undefined) out += LOOKALIKE[ch];
    else if (/[,.\-–]/.test(ch)) out += ch;
    else return undefined;
  }
  if (digits === 0 && out.replace(/[,.\-–]/g, '').length < 2) return undefined;
  const body = out.replace(/[,.\-–]/g, '');
  return body.length >= 1 && /\d/.test(body) ? out : undefined;
}

/** True when a word is a figure candidate for a second reading. */
export function isFigureWord(w: Word): boolean {
  const { core } = splitCore(w.text);
  if (!/\d/.test(core) && !/^[Il|!SsOo§&]{2,4}$/.test(core)) return false;
  return figureKey(core) !== undefined;
}

/** One reading of a figure: what it said, how sure the engine was, and how much its way of reading is trusted (a single line is read better than a single word). */
export interface FigureReading { key: string; conf: number; weight?: number }

/**
 * Picks the figure the readings support. Each reading votes with its confidence times its weight, and the page
 * reading votes too; the figure with the most support wins, but a different figure has to beat the page reading by a clear margin.
 */
export function voteFigure(first: FigureReading, readings: FigureReading[]): string {
  const support = new Map<string, number>();
  const add = (r: FigureReading) => support.set(r.key, (support.get(r.key) ?? 0) + r.conf * (r.weight ?? 1));
  add(first);
  readings.forEach(add);
  let best = first.key;
  let bestScore = support.get(first.key) ?? 0;
  const margin = first.conf >= 85 ? 1.35 : 1.1;
  for (const [key, score] of support) {
    if (key === first.key) continue;
    if (score > bestScore * (best === first.key ? margin : 1)) { best = key; bestScore = score; }
  }
  return best;
}

/** Re-reads figures that the page reading was unsure of. Returns new words (others untouched). */
export async function rereadNumbers(words: Word[], ocr: OcrService, src: RereadSource, options: RereadOptions = {}): Promise<{ words: Word[]; changed: number; tried: number }> {
  const dpis = options.dpis ?? [300, 450, 600];
  const maxConf = options.maxConfidence ?? 101;
  const targets = words.map((w, i) => ({ w, i })).filter(({ w }) => w.confidence < maxConf && isFigureWord(w));
  if (!targets.length) return { words, changed: 0, tried: 0 };
  const canvases = new Map<number, PlatformCanvas>();
  for (const d of dpis) canvases.set(d, await src.canvasAt(d));
  const out = [...words];
  let changed = 0;
  for (const { w, i } of targets) {
    const { lead, core, trail } = splitCore(w.text);
    const firstKey = figureKey(core);
    if (firstKey === undefined) continue;
    const crop = { x: w.box.x - 4, y: w.box.y - 2.5, w: w.box.w + 10, h: w.box.h + 5 };
    const cx0 = w.box.x - 2, cx1 = w.box.x + w.box.w + 4;
    const readings: FigureReading[] = [];
    for (const d of dpis) {
      for (const psm of [7, 8]) {
        const r = await ocr.recognizeCanvas(canvases.get(d)!, d, { psm, crop });
        if (!r.length) continue;
        // only the word that sits on the original one; a neighbour caught by the crop is not a second opinion
        const mine = r.filter(x => x.box.x + x.box.w / 2 >= cx0 && x.box.x + x.box.w / 2 <= cx1);
        if (!mine.length) continue;
        const key = figureKey(splitCore(mine.map(x => x.text).join('')).core);
        if (key !== undefined && Math.abs(key.replace(/[,.\-–]/g, '').length - firstKey.replace(/[,.\-–]/g, '').length) <= 1) readings.push({ key, conf: Math.min(...mine.map(x => x.confidence)), weight: psm === 7 ? 1 : 0.6 });
      }
    }
    const pick = voteFigure({ key: firstKey, conf: w.confidence }, readings);
    if (pick !== firstKey) {
      out[i] = { ...w, text: `${lead}${pick}${trail}` };
      changed++;
    }
  }
  return { words: out, changed, tried: targets.length };
}
