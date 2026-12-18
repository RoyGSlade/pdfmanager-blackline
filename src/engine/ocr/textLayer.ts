import type { PDFPageProxy } from 'pdfjs-dist';
import type { Word } from '../doc/model';

/**
 * Words from the PDF's own text layer, in page points, origin top-left, after
 * page rotation. Confidence is 100 and source is 'textLayer'. Items are split
 * on whitespace; each word's width is its share of the item's width by
 * character count. Output is sorted top to bottom, left to right.
 */
export async function extractTextLayerWords(page: PDFPageProxy): Promise<Word[]> {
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
    const total = str.length;
    const re = /\S+/g;
    let match: RegExpExecArray | null;
    while ((match = re.exec(str))) {
      const startFrac = match.index / total;
      const endFrac = (match.index + match[0].length) / total;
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
