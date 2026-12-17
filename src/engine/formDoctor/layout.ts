// Pure page-layout helpers for Form Doctor: everything here works on plain
// numbers so it can be tested without a browser.
//
// All coordinates are PDF user space of the unrotated page: points, origin at
// the bottom-left of the media box, y growing upwards.

export interface TextRun {
  text: string;
  /** Left edge of the run. */
  x: number;
  /** Baseline. */
  y: number;
  width: number;
  /** Font size (roughly the em height). */
  size: number;
  /** 0-100, only for text read from a scan. */
  confidence?: number;
}

export interface Rule {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  thickness: number;
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PageLayout {
  width: number;
  height: number;
  text: TextRun[];
  rules: Rule[];
}

/** A run split into the pieces that should be drawn as text, boxes or blanks. */
export type Piece =
  | { kind: 'text'; text: string; x: number; width: number }
  | { kind: 'box'; x: number; width: number }
  | { kind: 'blank'; x: number; width: number };

export interface Pixels {
  width: number;
  height: number;
  /** RGBA, as in ImageData. */
  data: Uint8ClampedArray | Uint8Array;
}

// "[ ]", "[]", "( ]", "I ]", "[J" and similar scanner readings of a tick box.
const BOX = /[[(|][\s1lIi|]{0,2}[\])J]|\[\s?[1lI|](?=\s|$)|\bI\s?\]/g;
export const BLANK_PATTERN = /_{2,}|-{4,}|\.{5,}|—{2,}/g;
const BLANK = /_{2,}|-{4,}|\.{5,}|—{2,}/g;
// Characters a scanner leaves behind for specks and smudges.
const NOISE = /[�·•¬¦§¤°^`~]+/g;

/**
 * Splits one text run into text, tick boxes and fill-in blanks. Positions are
 * estimated from character widths given by `measure` (any font works: only
 * proportions are used).
 */
export function splitRun(run: TextRun, measure: (text: string) => number): Piece[] {
  const source = run.text.replace(NOISE, ' ');
  const total = measure(source) || 1;
  const scale = run.width / total;
  const marks: { start: number; end: number; kind: 'box' | 'blank' }[] = [];
  for (const match of source.matchAll(BOX)) marks.push({ start: match.index!, end: match.index! + match[0].length, kind: 'box' });
  for (const match of source.matchAll(BLANK)) {
    const start = match.index!;
    const end = start + match[0].length;
    if (!marks.some(mark => start < mark.end && end > mark.start)) marks.push({ start, end, kind: 'blank' });
  }
  marks.sort((a, b) => a.start - b.start);

  // Text keeps its natural width; blanks soak up the rest. Scanners stretch
  // underscores far more than letters, so proportional spacing would drift.
  const spans: { start: number; end: number; kind: 'text' | 'box' | 'blank' }[] = [];
  let cursor = 0;
  for (const mark of marks) {
    if (mark.start > cursor) spans.push({ start: cursor, end: mark.start, kind: 'text' });
    spans.push(mark);
    cursor = mark.end;
  }
  if (cursor < source.length) spans.push({ start: cursor, end: source.length, kind: 'text' });
  const natural = spans.map(span => measure(source.slice(span.start, span.end)));
  const blankTotal = spans.reduce((sum, span, index) => sum + (span.kind === 'blank' ? natural[index] : 0), 0);
  const fixedTotal = total - blankTotal;
  const slack = run.width - fixedTotal;
  const stretch = blankTotal > 0 && slack > 0 ? 1 : scale;
  const blankScale = blankTotal > 0 && slack > 0 ? slack / blankTotal : scale;

  const pieces: Piece[] = [];
  let x = run.x;
  spans.forEach((span, index) => {
    const width = natural[index] * (span.kind === 'blank' ? blankScale : stretch);
    if (span.kind === 'text') {
      const raw = source.slice(span.start, span.end);
      const lead = raw.slice(0, raw.length - raw.trimStart().length);
      const text = cleanText(raw);
      if (text) pieces.push({ kind: 'text', text, x: x + measure(lead) * stretch, width: measure(text) * stretch });
    } else {
      pieces.push({ kind: span.kind, x, width });
    }
    x += width;
  });
  return pieces;
}

/** Tidies scanner text: collapses spaces and drops lone punctuation specks. */
export function cleanText(text: string) {
  const tidy = text.replace(NOISE, ' ').replace(/\s+/g, ' ').trim();
  if (!tidy) return '';
  // A lone mark like "." "," "'" or "-" is almost always a speck on a scan.
  if (/^[^\p{L}\p{N}]{1,2}$/u.test(tidy) && !/^[?*#$%&@]$/.test(tidy)) return '';
  return tidy;
}

/**
 * Finds straight horizontal and vertical lines in a rendered page. Short dark
 * runs (letters, specks) are ignored, so the result is only the form's lines.
 * `scale` is pixels per point; `pageHeight` converts back to PDF space.
 */
export function findRules(pixels: Pixels, scale: number, pageHeight: number, originX = 0, originY = 0): Rule[] {
  const { width, height, data } = pixels;
  const dark = new Uint8Array(width * height);
  for (let i = 0; i < width * height; i += 1) {
    dark[i] = data[i * 4] + data[i * 4 + 1] + data[i * 4 + 2] < 420 ? 1 : 0;
  }
  const minimum = Math.round(22 * scale);
  // Scanned underscores and dashes break up; bridge small gaps.
  const gap = Math.max(2, Math.round(1.6 * scale));
  const maxThick = Math.max(3, Math.round(3 * scale));

  type Run = { line: number; start: number; end: number };
  const scan = (vertical: boolean): Run[] => {
    const lines = vertical ? width : height;
    const length = vertical ? height : width;
    const runs: Run[] = [];
    for (let line = 0; line < lines; line += 1) {
      let start = -1;
      let lastDark = -1;
      for (let offset = 0; offset <= length; offset += 1) {
        const isDark = offset < length && dark[vertical ? offset * width + line : line * width + offset] === 1;
        if (isDark) {
          if (start < 0) start = offset;
          lastDark = offset;
        } else if (start >= 0 && offset - lastDark > gap) {
          if (lastDark - start + 1 >= minimum) runs.push({ line, start, end: lastDark + 1 });
          start = -1;
        }
      }
    }
    return runs;
  };

  const merge = (runs: Run[], vertical: boolean): Rule[] => {
    // Stack runs on neighbouring pixel lines into one thick line.
    const groups: { first: number; last: number; start: number; end: number; lines: Set<number> }[] = [];
    for (const run of runs) {
      const group = groups.find(item => run.line - item.last <= 1 && run.line > item.last - 1 &&
        Math.min(run.end, item.end) - Math.max(run.start, item.start) > 0.6 * Math.min(run.end - run.start, item.end - item.start));
      if (group) {
        group.last = run.line;
        group.start = Math.min(group.start, run.start);
        group.end = Math.max(group.end, run.end);
        group.lines.add(run.line);
      } else {
        groups.push({ first: run.line, last: run.line, start: run.start, end: run.end, lines: new Set([run.line]) });
      }
    }
    // A real line has paper on both sides. A row through a word (letters that
    // touch on a blurry scan) has strokes crossing it just above and below.
    const crossing = (group: { first: number; last: number; start: number; end: number }) => {
      const offset = Math.max(2, Math.round(1.5 * scale));
      const count = (line: number) => {
        if (line < 0 || line >= (vertical ? width : height)) return 0;
        let total = 0;
        for (let along = group.start; along < group.end; along += 1) {
          total += dark[vertical ? along * width + line : line * width + along];
        }
        return total / (group.end - group.start);
      };
      const near = Math.max(1, Math.round(0.8 * scale));
      const sides = [count(group.first - offset), count(group.last + offset), count(group.first - near), count(group.last + near)];
      return Math.max(...sides) > 0.22;
    };
    return groups.filter(group => group.last - group.first + 1 <= maxThick && !crossing(group)).map(group => {
      const center = (group.first + group.last + 1) / 2;
      const thickness = Math.max(0.5, (group.last - group.first + 1) / scale);
      if (vertical) {
        const x = originX + center / scale;
        return { x1: x, x2: x, y1: originY + pageHeight - group.end / scale, y2: originY + pageHeight - group.start / scale, thickness };
      }
      const y = originY + pageHeight - center / scale;
      return { x1: originX + group.start / scale, x2: originX + group.end / scale, y1: y, y2: y, thickness };
    });
  };

  return [...merge(scan(false), false), ...merge(scan(true), true)];
}

/** Baseline of a scanner text line at a given x (pixels). */
export function baselineAt(line: { baseline?: { x0: number; y0: number; x1: number; y1: number } }, x: number) {
  const base = line.baseline;
  if (!base || base.x1 === base.x0) return base?.y0;
  return base.y0 + (base.y1 - base.y0) * (x - base.x0) / (base.x1 - base.x0);
}

/** Groups text runs into lines that share a baseline, top to bottom. */
export function groupLines(runs: TextRun[]) {
  const sorted = [...runs].sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: TextRun[][] = [];
  for (const run of sorted) {
    const line = lines.find(item => Math.abs(item[0].y - run.y) <= Math.max(2, run.size * 0.3));
    if (line) line.push(run);
    else lines.push([run]);
  }
  return lines.map(line => line.sort((a, b) => a.x - b.x));
}

/** Joins word-by-word scanner output into phrases so spacing comes from the font. */
export function phrases(line: TextRun[]): TextRun[] {
  const out: TextRun[] = [];
  for (const run of line) {
    const last = out.at(-1);
    const gap = last ? run.x - (last.x + last.width) : Infinity;
    if (last && gap < Math.max(4, Math.min(last.size, run.size) * 0.75)) {
      last.text = `${last.text} ${run.text}`;
      last.width = run.x + run.width - last.x;
      last.size = Math.max(last.size, run.size);
      last.confidence = Math.min(last.confidence ?? 100, run.confidence ?? 100);
    } else {
      out.push({ ...run });
    }
  }
  return out;
}

export function median(values: number[]) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/** Turns a label like "Telephone: home." into a field name like "Telephone home". */
export function labelToName(label: string) {
  const name = label
    // Drop stray marks at either end: "L Name of employer", "state '--".
    .replace(/^(?:[^\p{L}\p{N}\s]*\p{L}?[^\p{L}\p{N}\s]*\s+)(?=\p{L}{2})/u, match => (/\p{L}{2}/u.test(match) ? match : ''))
    .replace(/(?:\s+[^\s]{0,1}[^\p{L}\s]+)+\s*$/u, '')
    .replace(/[[\]()_]+/g, ' ')
    .replace(/[:.,;?!*]+\s*$/g, '')
    .replace(/^\s*\d+\.\s*/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 70)
    .trim();
  // One or two stray letters ("L", "1") are scanner noise, not a label.
  return (name.match(/\p{L}/gu)?.length ?? 0) >= 3 ? name : '';
}

export interface OcrWord {
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  confidence: number;
  /** The text line's baseline height at this word, in pixels, when known. */
  baseline?: number;
}

/**
 * Turns OCR word boxes (pixels, top-left origin) into text runs in PDF space.
 * A word box spans from the tallest letter to the lowest descender, so the
 * font size and baseline are worked out from which kinds of letters it has.
 */
export function wordsToRuns(words: OcrWord[], scale: number, pageHeight: number, originX = 0, originY = 0): TextRun[] {
  return words.flatMap(word => {
    const text = word.text.trim();
    if (!text) return [];
    const tall = /[A-Zbdfhiklt0-9'"!?/()[\]{}|#$%&@]/.test(text);
    const deep = /[gjpqy,;()[\]{}|]/.test(text);
    const height = (word.y1 - word.y0) / scale;
    const size = height / ((tall ? 0.72 : 0.52) + (deep ? 0.21 : 0));
    const bottom = originY + pageHeight - word.y1 / scale;
    const baseline = word.baseline !== undefined && Math.abs(word.baseline - word.y1) < (word.y1 - word.y0)
      ? originY + pageHeight - word.baseline / scale
      : deep ? bottom + size * 0.21 : bottom;
    return [{
      text,
      x: originX + word.x0 / scale,
      y: baseline,
      width: (word.x1 - word.x0) / scale,
      size: Math.max(4, Math.min(40, size)),
      confidence: word.confidence,
    }];
  });
}
