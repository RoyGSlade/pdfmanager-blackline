/**
 * Minimal PDF content-stream scanner, just enough to find text objects
 * (BT ... ET) and their render mode so an earlier hidden OCR layer (render
 * mode 3, as written by Internet Archive, Google Books, Acrobat) can be cut
 * out byte for byte while everything else stays untouched.
 */

const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set([0x28, 0x29, 0x3c, 0x3e, 0x5b, 0x5d, 0x7b, 0x7d, 0x2f, 0x25]);

export interface ScanResult {
  /** Content with hidden text objects removed. */
  bytes: Uint8Array;
  /** Text objects removed (every shown string was invisible, render mode 3). */
  removedHidden: number;
  /** Text objects kept because something visible is drawn in them. */
  visibleText: number;
  /** Net q/Q depth at the end (> 0 means unbalanced saves that a following stream must close). */
  graphicsDepth: number;
}

interface Token {
  start: number;
  end: number;
  /** 'op' for operators and keywords, 'num', or 'other' (names, strings, arrays, dicts). */
  kind: 'op' | 'num' | 'other';
  text: string;
}

function isWs(c: number) { return WS.has(c); }

/** Tokeniser; yields operators with their start/end offsets. Skips inline image data. */
function* tokens(b: Uint8Array): Generator<Token> {
  let i = 0;
  const n = b.length;
  while (i < n) {
    const c = b[i];
    if (isWs(c)) { i++; continue; }
    if (c === 0x25) { while (i < n && b[i] !== 10 && b[i] !== 13) i++; continue; }
    const start = i;
    if (c === 0x28) { // string
      let depth = 0;
      while (i < n) {
        const ch = b[i];
        if (ch === 0x5c) { i += 2; continue; }
        if (ch === 0x28) depth++;
        else if (ch === 0x29) { depth--; if (depth === 0) { i++; break; } }
        i++;
      }
      yield { start, end: i, kind: 'other', text: '(' };
      continue;
    }
    if (c === 0x3c && b[i + 1] !== 0x3c) { // hex string
      while (i < n && b[i] !== 0x3e) i++;
      i++;
      yield { start, end: i, kind: 'other', text: '<' };
      continue;
    }
    if (DELIM.has(c)) {
      // [ ] << >> { } and names
      if (c === 0x2f) { i++; while (i < n && !isWs(b[i]) && !DELIM.has(b[i])) i++; yield { start, end: i, kind: 'other', text: '/' }; continue; }
      if ((c === 0x3c || c === 0x3e) && b[i + 1] === c) i += 2; else i++;
      yield { start, end: i, kind: 'other', text: String.fromCharCode(c) };
      continue;
    }
    while (i < n && !isWs(b[i]) && !DELIM.has(b[i])) i++;
    const text = String.fromCharCode(...b.subarray(start, Math.min(i, start + 24)));
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(text)) { yield { start, end: i, kind: 'num', text }; continue; }
    yield { start, end: i, kind: 'op', text };
    if (text === 'BI') {
      // Inline image: skip to "EI" surrounded by whitespace after the ID keyword.
      let j = i;
      while (j < n - 1 && !(b[j] === 0x49 && b[j + 1] === 0x44 && isWs(b[j - 1]))) j++;
      j += 2;
      while (j < n - 2 && !(b[j] === 0x45 && b[j + 1] === 0x49 && isWs(b[j - 1]) && (j + 2 >= n || isWs(b[j + 2])))) j++;
      i = Math.min(n, j + 2);
      yield { start: j, end: i, kind: 'op', text: 'EI' };
    }
  }
}

const SHOW_OPS = new Set(['Tj', 'TJ', "'", '"']);

/**
 * Removes every text object whose strings are all drawn in render mode 3
 * (invisible). `mode: 'all'` removes every text object (for pages known to
 * carry only an unwanted text layer). The rest of the stream is copied as is.
 */
export function stripTextObjects(content: Uint8Array, mode: 'hidden' | 'all' = 'hidden'): ScanResult {
  const cuts: Array<[number, number]> = [];
  let removed = 0;
  let visible = 0;
  let renderMode = 0;
  const stack: number[] = [];
  let depth = 0;
  let inText = false;
  let btStart = 0;
  let shownVisible = false;
  let shownAny = false;
  let prev: Token | undefined;
  for (const t of tokens(content)) {
    if (t.kind === 'op') {
      switch (t.text) {
        case 'q': stack.push(renderMode); depth++; break;
        case 'Q': if (stack.length) renderMode = stack.pop()!; depth--; break;
        case 'BT': inText = true; btStart = t.start; shownVisible = false; shownAny = false; break;
        case 'Tr': if (prev?.kind === 'num') renderMode = Number(prev.text); break;
        case 'ET':
          if (inText) {
            inText = false;
            if (mode === 'all' || (shownAny && !shownVisible)) { cuts.push([btStart, t.end]); removed++; }
            else if (shownVisible) visible++;
          }
          break;
        default:
          if (inText && SHOW_OPS.has(t.text)) { shownAny = true; if (renderMode !== 3) shownVisible = true; }
      }
    }
    prev = t;
  }
  if (cuts.length === 0) return { bytes: content, removedHidden: 0, visibleText: visible, graphicsDepth: depth };
  let pos = 0;
  const chunks: Uint8Array[] = [];
  for (const [s, e] of cuts) {
    chunks.push(content.subarray(pos, s));
    chunks.push(new Uint8Array([10]));
    pos = e;
  }
  chunks.push(content.subarray(pos));
  const total = chunks.reduce((a, c) => a + c.length, 0);
  const bytes = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) { bytes.set(c, o); o += c.length; }
  return { bytes, removedHidden: removed, visibleText: visible, graphicsDepth: depth };
}

/** True if the stream draws any visible text (a text object showing a string in a mode other than 3). */
export function hasVisibleText(content: Uint8Array): boolean {
  return stripTextObjects(content, 'hidden').visibleText > 0;
}
