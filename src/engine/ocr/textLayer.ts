import type { PDFPageProxy } from 'pdfjs-dist';
import type { Word } from '../doc/model';

// Helvetica advance widths (1/1000 em) for ASCII 32..126; other characters count as 556. Only the proportions matter:
// they place a word inside its item, whose total width is exact.
const HELV = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
export const glyphW = (ch: string): number => { const c = ch.charCodeAt(0); return c >= 32 && c <= 126 ? HELV[c - 32] : 556; };

/**
 * Words from the PDF's own text layer, in page points, origin top-left, after
 * page rotation. Confidence is 100 and source is 'textLayer'. Items are split
 * on whitespace; each word's width is its share of the item's width by
 * character count. Output is sorted top to bottom, left to right.
 */
/** Per font id: character -> advance (1/1000 em), read from the glyphs the page's own fonts paint. */
const widthCache = new WeakMap<object, Promise<Map<string, Map<string, number>>>>();
export function fontCharWidths(page: PDFPageProxy): Promise<Map<string, Map<string, number>>> {
  let hit = widthCache.get(page);
  if (!hit) {
    hit = (async () => {
      const fonts = new Map<string, Map<string, number>>();
      try {
        const list = await page.getOperatorList({ annotationMode: 0 } as never);
        let cur: Map<string, number> | undefined;
        const take = (v: unknown, depth = 0): void => {
          if (!v || depth > 3) return;
          if (Array.isArray(v)) { for (const e of v) take(e, depth + 1); return; }
          const g = v as { unicode?: unknown; width?: unknown };
          if (cur && typeof g.unicode === 'string' && g.unicode.length === 1 && typeof g.width === 'number' && g.width > 0 && !cur.has(g.unicode)) cur.set(g.unicode, g.width);
        };
        for (let i = 0; i < list.fnArray.length; i++) {
          const op = list.fnArray[i];
          if (op === 37) {
            const id = String((list.argsArray[i] as unknown[])[0]);
            cur = fonts.get(id) ?? fonts.set(id, new Map()).get(id)!;
          } else if (op === 44 || op === 45 || op === 46 || op === 47) take(list.argsArray[i]);
        }
      } catch { /* no operator list: fall back to Helvetica proportions */ }
      return fonts;
    })();
    widthCache.set(page, hit);
  }
  return hit;
}

export async function extractTextLayerWords(page: PDFPageProxy): Promise<Word[]> {
  const fontWidths = await fontCharWidths(page);
  const viewport = page.getViewport({ scale: 1 });
  const vt = viewport.transform as number[];
  const content = await page.getTextContent();
  const words: Word[] = [];
  for (const item of content.items as Array<{ str?: string; width: number; height: number; transform: number[]; fontName?: string }>) {
    const str = item.str;
    let symbolFont: string | undefined;
    if (item.fontName) {
      let name = String((content.styles as Record<string, { fontFamily?: string }> | undefined)?.[item.fontName]?.fontFamily ?? '');
      try { if (page.commonObjs.has(item.fontName)) name += ' ' + String((page.commonObjs.get(item.fontName) as { name?: string })?.name ?? ''); } catch { /* font not loaded: no name */ }
      if (/zapf|dingbat|wingding|symbol/i.test(name)) symbolFont = name.trim();
    }
    if (!str || !str.trim() || !item.transform) continue;
    // Item matrix in device space (points, y down).
    const m = multiply(vt, item.transform);
    const size = Math.hypot(m[2], m[3]) || item.height || 1;
    const dirLen = Math.hypot(m[0], m[1]) || 1;
    const ux = m[0] / dirLen, uy = m[1] / dirLen; // along the text
    const nx = m[2] / size, ny = m[3] / size; // up from the baseline (y-down, so usually ny < 0)
    const width = item.width * (dirLen / (Math.hypot(item.transform[0], item.transform[1]) || 1));
    // Cumulative advance at each character boundary, scaled so the whole string equals the item's width.
    const own = item.fontName ? fontWidths.get(item.fontName) : undefined;
    const cum: number[] = [0];
    for (let i = 0; i < str.length; i++) cum.push(cum[i] + (own?.get(str[i]) ?? glyphW(str[i])));
    const total = cum[str.length] || 1;
    const re = /\S+/g;
    let match: RegExpExecArray | null;
    while ((match = re.exec(str))) {
      const startFrac = cum[match.index] / total;
      const endFrac = cum[match.index + match[0].length] / total;
      const sx = m[4] + ux * width * startFrac;
      const sy = m[5] + uy * width * startFrac;
      const ex = m[4] + ux * width * endFrac;
      const ey = m[5] + uy * width * endFrac;
      // Corners: baseline start/end, and up by ascent (0.8 em) and down by descent (0.2 em).
      const xs = [sx + nx * size * 0.8, ex + nx * size * 0.8, sx - nx * size * 0.2, ex - nx * size * 0.2];
      const ys = [sy + ny * size * 0.8, ey + ny * size * 0.8, sy - ny * size * 0.2, ey - ny * size * 0.2];
      const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
      words.push({
        text: match[0],
        box: { x: r3(x0), y: r3(y0), w: r3(x1 - x0), h: r3(y1 - y0) },
        confidence: 100,
        baseline: r3((sy + ey) / 2),
        source: 'textLayer',
        ...(symbolFont ? { symbolFont } : {}),
        charFrac: Array.from({ length: match[0].length + 1 }, (_, k) => (cum[match!.index + k] - cum[match!.index]) / ((cum[match!.index + match[0].length] - cum[match!.index]) || 1)),
      });
    }
  }
  return words.sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
}

function multiply(a: number[], b: number[]): number[] {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}

/** Rounds to 0.001 pt so output is tidy and stable. */
function r3(n: number): number {
  return Math.round(n * 1000) / 1000;
}
