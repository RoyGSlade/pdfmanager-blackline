/**
 * Fields that a form draws as typed characters instead of lines: runs of "_" glued to a label ("Name:_____"), and
 * check boxes typed as "[ ]", "( )", "[_]" or a box glyph. Works on text-layer or OCR words; widths inside one
 * word are shared by character count (the text layer gives nothing finer).
 */
import type { Box, Word } from '../doc/model';
import { glyphW } from '../ocr/textLayer';

const GLYPH_BOX = /^[□☐❏❑◻▢⬜⬚]$/u;
const SINGLE_TOKEN = /^(\[\s?_?\s?\]|\(\s?_?\s?\)|\[\]|\{\s?\})$/;

function piece(w: Word, from: number, to: number): Word {
  if (w.charFrac && w.charFrac.length === w.text.length + 1) {
    const f = w.charFrac;
    return { ...w, text: w.text.slice(from, to), charFrac: undefined, box: { x: w.box.x + w.box.w * f[from], y: w.box.y, w: w.box.w * (f[to] - f[from]), h: w.box.h } };
  }
  const adv = (a: number, b: number) => [...w.text.slice(a, b)].reduce((t, c) => t + glyphW(c), 0);
  const all = adv(0, w.text.length) || 1;
  return { ...w, text: w.text.slice(from, to), box: { x: w.box.x + (w.box.w * adv(0, from)) / all, y: w.box.y, w: (w.box.w * adv(from, to)) / all, h: w.box.h } };
}

/** Splits glued underscore runs out of words so each run is a word of its own. */
export function splitUnderscoreRuns(words: Word[]): Word[] {
  const out: Word[] = [];
  for (const w of words) {
    if (!/_{3,}/.test(w.text) || /^_+$/.test(w.text)) { out.push(w); continue; }
    let last = 0;
    // A date written as parts ("___-___-____", "__/__/____") is one run.
    const re = /_+(?:[-/]_+)*/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(w.text))) {
      if (m[0].replace(/[^_]/g, '').length < 3) continue;
      if (m.index > last) out.push(piece(w, last, m.index));
      out.push(piece(w, m.index, m.index + m[0].length));
      last = m.index + m[0].length;
    }
    if (last < w.text.length) out.push(piece(w, last, w.text.length));
  }
  return out;
}

export interface TypedBoxes { words: Word[]; boxes: Box[] }

/** Check boxes typed into the text. Returns the words with the box tokens removed, and one square box per token. */
export function findTypedCheckboxes(words: Word[], pageWidth?: number): TypedBoxes {
  const boxes: Box[] = [];
  const drop = new Set<Word>();
  const add = (x0: number, x1: number, rowY: number, rowH: number) => {
    // The token's own advance width and the glyph's ascent and descent (0.73 / 0.21 em, one em = the word box height), padded 1.5 pt.
    const base = rowY + 0.8 * rowH;
    boxes.push({ x: x0 - 1.5, y: base - 0.73 * rowH - 1.5, w: x1 - x0 + 3, h: 0.94 * rowH + 3 });
  };
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (drop.has(w)) continue;
    // Symbol-font squares come out as plain letters: o p q r (ZapfDingbats) are empty boxes; Wingdings uses the same codes.
    if (GLYPH_BOX.test(w.text) || (w.symbolFont && /zapf|dingbat|wingding/i.test(w.symbolFont) && /^[opqr\u00a8\u00a3]$/.test(w.text)) || SINGLE_TOKEN.test(w.text)) {
      drop.add(w);
      add(w.box.x, w.box.x + w.box.w, w.box.y, w.box.h);
      continue;
    }
    // "[" then "]" (or "(" then ")", or "[" "_" "]") as separate words on one row, touching.
    const open = w.text === '[' ? ']' : w.text === '(' ? ')' : '';
    if (!open) continue;
    const cy = w.box.y + w.box.h / 2;
    let end = -1;
    let x1 = w.box.x + w.box.w;
    // The group may hold only spaces or one underscore: walk the words to its right on this row in order; anything else ends the search.
    const row = words.filter(o => o !== w && !drop.has(o) && Math.abs(o.box.y + o.box.h / 2 - cy) <= 3 && o.box.x >= x1 - 1.5).sort((a, b) => a.box.x - b.box.x);
    let underscores = 0;
    for (const o of row) {
      if (o.box.x - x1 > 1.3 * w.box.h) break;
      if (o.text === open) { end = words.indexOf(o); break; }
      if (o.text === '_' && o.box.w < 10 && underscores++ === 0) x1 = o.box.x + o.box.w;
      else break;
    }
    if (end < 0) continue;
    const c = words[end];
    // An equation number whose digits are not in the text layer: a pair of brackets alone at the far right end of a row.
    if (pageWidth && c.box.x + c.box.w > 0.82 * pageWidth && !words.some(o => o !== w && o !== c && !drop.has(o) && o.box.x > c.box.x + c.box.w - 1 && Math.abs(o.box.y + o.box.h / 2 - cy) <= 3)) continue;
    // Bracketed text that is not a box ("[like this]") has letters between; here nothing is between.
    drop.add(w); drop.add(c);
    for (const o of words) if (o.text === '_' && o.box.x > w.box.x && o.box.x < c.box.x && Math.abs(o.box.y + o.box.h / 2 - cy) < 3) drop.add(o);
    add(w.box.x, c.box.x + c.box.w, Math.min(w.box.y, c.box.y), Math.max(w.box.h, c.box.h));
  }
  return { words: words.filter(w => !drop.has(w)), boxes };
}

/** Underscore runs joined by a lone "/" or "-" ("____ / ____ / ________", a written date) become one run. */
export function mergeDateRuns(words: Word[]): Word[] {
  const isRun = (w: Word) => /^_{2,}$/.test(w.text) || /^_+(?:[-/]_+)+$/.test(w.text);
  const sep = (w: Word) => w.text === '/' || w.text === '-' || w.text === '–';
  const drop = new Set<Word>();
  const out: Word[] = [];
  for (const a of words) {
    if (drop.has(a)) continue;
    if (!isRun(a)) { out.push(a); continue; }
    let cur = a;
    for (;;) {
      const cy = cur.box.y + cur.box.h / 2;
      const s = words.find(o => !drop.has(o) && sep(o) && o.box.x >= cur.box.x + cur.box.w - 1 && o.box.x - (cur.box.x + cur.box.w) < 8 && Math.abs(o.box.y + o.box.h / 2 - cy) < 3);
      const n = s && words.find(o => !drop.has(o) && isRun(o) && o !== cur && o.box.x >= s.box.x + s.box.w - 1 && o.box.x - (s.box.x + s.box.w) < 8 && Math.abs(o.box.y + o.box.h / 2 - cy) < 3);
      if (!s || !n) break;
      drop.add(s); drop.add(n);
      const x1 = n.box.x + n.box.w;
      cur = { ...cur, text: cur.text + s.text + n.text, box: { x: cur.box.x, y: Math.min(cur.box.y, n.box.y), w: x1 - cur.box.x, h: cur.box.h } };
    }
    out.push(cur);
  }
  return out;
}
