/**
 * Fields that a form draws as typed characters instead of lines: runs of "_" glued to a label ("Name:_____"), and
 * check boxes typed as "[ ]", "( )", "[_]" or a box glyph. Works on text-layer or OCR words; widths inside one
 * word are shared by character count (the text layer gives nothing finer).
 */
import type { Box, Word } from '../doc/model';

const GLYPH_BOX = /^[□☐❏❑◻▢⬜⬚]$/u;
const SINGLE_TOKEN = /^(\[\s?_?\s?\]|\(\s?_?\s?\)|\[\]|\{\s?\})$/;

function piece(w: Word, from: number, to: number): Word {
  const n = w.text.length;
  const x = w.box.x + (w.box.w * from) / n;
  return { ...w, text: w.text.slice(from, to), box: { x, y: w.box.y, w: (w.box.w * (to - from)) / n, h: w.box.h } };
}

/** Splits glued underscore runs out of words so each run is a word of its own. */
export function splitUnderscoreRuns(words: Word[]): Word[] {
  const out: Word[] = [];
  for (const w of words) {
    if (!/_{3,}/.test(w.text) || /^_+$/.test(w.text)) { out.push(w); continue; }
    let last = 0;
    const re = /_{3,}/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(w.text))) {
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
export function findTypedCheckboxes(words: Word[]): TypedBoxes {
  const boxes: Box[] = [];
  const drop = new Set<Word>();
  const add = (x0: number, x1: number, rowY: number, rowH: number) => {
    const w = x1 - x0;
    // The token's own box, slightly padded; never narrower than a tick box is tall.
    const side = Math.max(Math.min(rowH, 12), Math.min(w + 1, 14), 8);
    const cx = (x0 + x1) / 2;
    boxes.push({ x: cx - side / 2, y: rowY + rowH / 2 - side / 2 + 0.5, w: side, h: side });
  };
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (drop.has(w)) continue;
    // Symbol-font squares come out as plain letters: o p q r (ZapfDingbats) are empty boxes; Wingdings uses the same codes.
    if (GLYPH_BOX.test(w.text) || (w.symbolFont && /^[opqr\u00a8\u00a3]$/.test(w.text)) || SINGLE_TOKEN.test(w.text)) {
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
    for (let j = 0; j < words.length && end < 0; j++) {
      const o = words[j];
      if (o === w || drop.has(o) || Math.abs(o.box.y + o.box.h / 2 - cy) > 3 || o.box.x < x1 - 1.5 || o.box.x - x1 > 6) continue;
      if (o.text === open) end = j;
      else if (o.text === '_' && o.box.w < 10) x1 = o.box.x + o.box.w;
    }
    if (end < 0) continue;
    const c = words[end];
    // Bracketed text that is not a box ("[like this]") has letters between; here nothing is between.
    drop.add(w); drop.add(c);
    for (const o of words) if (o.text === '_' && o.box.x > w.box.x && o.box.x < c.box.x && Math.abs(o.box.y + o.box.h / 2 - cy) < 3) drop.add(o);
    add(w.box.x, c.box.x + c.box.w, Math.min(w.box.y, c.box.y), Math.max(w.box.h, c.box.h));
  }
  return { words: words.filter(w => !drop.has(w)), boxes };
}
