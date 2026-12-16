// Text auto-fit: picks the largest font size, never above the box's own, that
// lets an answer fit inside its box. Pure; the export passes pdf-lib's
// embedded Helvetica, the screen uses the same widths from a table.
import { measureText } from '../formDoctor/measure';

export interface TextMeasurer {
  widthOfTextAtSize(text: string, size: number): number;
}

/** Helvetica widths, as pdf-lib draws the answers. */
export const helveticaMetrics: TextMeasurer = {
  widthOfTextAtSize: (text, size) => measureText(text, size),
};

/** Space kept clear inside the box on the left/right and top/bottom, in points. */
export const FIT_PADDING_X = 2;
export const FIT_PADDING_Y = 1;
/** Helvetica's ascender minus descender, per point of font size. */
const GLYPH_HEIGHT = 0.925;
/** pdf-lib spaces multiline text at 1.2 × the glyph height. */
const LINE_SPACING = 1.2;
export const DEFAULT_FIT_SIZE = 10;
const STEP = 0.5;

export interface FitOptions {
  font?: TextMeasurer;
  /** The box's own size. 0 or missing means "auto", capped at 10. */
  maxSize?: number;
  minSize?: number;
  multiline?: boolean;
}

export interface FitResult {
  size: number;
  /** Even the smallest size doesn't fit: some text will be cut off. */
  overflow: boolean;
}

/** Splits text into lines the way pdf-lib does for multiline boxes. */
export function wrapText(text: string, width: number, size: number, font: TextMeasurer = helveticaMetrics) {
  const lines: string[] = [];
  let tooWide = false;
  for (const paragraph of text.replace(/\r\n?/g, '\n').split('\n')) {
    let rest: string | undefined = paragraph.trimStart();
    if (!rest) {
      lines.push('');
      continue;
    }
    while (rest !== undefined) {
      let end = rest.length;
      let line = rest;
      while (end > 0 && font.widthOfTextAtSize(line, size) >= width) {
        const space = line.slice(0, end).search(/\s\S*$/);
        end = space > 0 ? space : 0;
        line = rest.slice(0, end);
      }
      if (end === 0) {
        // One word wider than the box: pdf-lib prints it anyway, past the edge.
        const word = /^\S+/.exec(rest)?.[0] ?? rest;
        lines.push(word);
        tooWide = true;
        const remainder = rest.slice(word.length).trim();
        rest = remainder || undefined;
        continue;
      }
      lines.push(line);
      const remainder = rest.slice(end).trim();
      rest = remainder || undefined;
    }
  }
  return { lines, tooWide };
}

export function fitFontSize(text: string, widthPt: number, heightPt: number, options: FitOptions = {}): FitResult {
  const font = options.font ?? helveticaMetrics;
  const minSize = options.minSize ?? 6;
  const maxSize = options.maxSize && options.maxSize > 0 ? options.maxSize : DEFAULT_FIT_SIZE;
  const width = Math.max(0, widthPt - FIT_PADDING_X * 2);
  const height = Math.max(0, heightPt - FIT_PADDING_Y * 2);
  if (!text) return { size: maxSize, overflow: false };

  const fits = (size: number) => {
    if (options.multiline) {
      const { lines, tooWide } = wrapText(text, width, size, font);
      return !tooWide && lines.length * size * GLYPH_HEIGHT * LINE_SPACING <= height + 1e-6;
    }
    const line = text.replace(/\r\n?|\n/g, ' ');
    return font.widthOfTextAtSize(line, size) <= width + 1e-6 && size * GLYPH_HEIGHT <= height + 1e-6;
  };

  if (fits(maxSize)) return { size: maxSize, overflow: false };
  // Never enlarge: a box styled below the minimum stays at its own size.
  if (maxSize <= minSize) return { size: maxSize, overflow: true };
  for (let size = Math.floor((maxSize - 1e-6) / STEP) * STEP; size >= minSize; size -= STEP) {
    if (fits(size)) return { size, overflow: false };
  }
  return { size: minSize, overflow: true };
}

/** One answer shared by several boxes: the smallest size that fits all of them. */
export function fitAcrossBoxes(
  text: string,
  boxes: { width: number; height: number; maxSize?: number }[],
  options: Omit<FitOptions, 'maxSize'> = {},
): FitResult & { maxSize: number } {
  let result: FitResult = { size: Infinity, overflow: false };
  let maxSize = 0;
  for (const box of boxes) {
    const fit = fitFontSize(text, box.width, box.height, { ...options, maxSize: box.maxSize });
    maxSize = Math.max(maxSize, box.maxSize && box.maxSize > 0 ? box.maxSize : DEFAULT_FIT_SIZE);
    result = { size: Math.min(result.size, fit.size), overflow: result.overflow || fit.overflow };
  }
  if (!Number.isFinite(result.size)) return { size: DEFAULT_FIT_SIZE, overflow: false, maxSize: DEFAULT_FIT_SIZE };
  return { ...result, maxSize };
}

/** Reads the font size from a text style string such as "/Helv 10 Tf 0 g" (0 = auto). */
export function fontSizeFromStyle(style: string | undefined): number | undefined {
  if (!style) return undefined;
  const matches = [...style.matchAll(/\/[^\s/]+\s+(\d*\.?\d+)\s+Tf/g)];
  if (!matches.length) return undefined;
  const size = Number(matches[matches.length - 1][1]);
  return Number.isFinite(size) ? size : undefined;
}

/** Replaces the font size in a text style string, keeping the font and colour. */
export function withFontSize(style: string, size: number): string {
  const matches = [...style.matchAll(/(\/[^\s/]+\s+)(\d*\.?\d+)(\s+Tf)/g)];
  const last = matches[matches.length - 1];
  if (!last || last.index === undefined) return style;
  const rounded = Math.round(size * 100) / 100;
  return `${style.slice(0, last.index)}${last[1]}${rounded}${last[3]}${style.slice(last.index + last[0].length)}`;
}
