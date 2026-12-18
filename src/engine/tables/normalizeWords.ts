/**
 * Text-layer word clean-up for table cells: math-italic letters become plain
 * letters ("𝑃𝑎" -> "Pa"), the asterisk operator and fraction slash become "*"
 * and "/", and raised small digits after a number or a unit ("10" + "5",
 * "ft" + "2") are glued on as real superscript characters ("10⁵", "ft²").
 */
import { unionBox, type Word } from '../doc/model';

const SUP: Record<string, string> = { '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹', '-': '⁻', '+': '⁺', '−': '⁻', '–': '⁻' };

export function normalizeText(text: string): string {
  let out = text;
  if (/[\u{1D400}-\u{1D7FF}]/u.test(out)) out = out.replace(/[\u{1D400}-\u{1D7FF}]/gu, c => c.normalize('NFKC'));
  return out
    .replace(/∗/g, '*')
    .replace(/⁄/g, '/')
    .replace(/℉/g, '°F')
    .replace(/℃/g, '°C');
}

const BASE = /^(?:[\d.,]+[*×]?\d*|[A-Za-z]{1,4}|[A-Za-z]{1,4}\/[A-Za-z]{1,4})$/;
const RAISED = /^[-+−–]?\d{1,3}$/;

/** Normalises text and merges raised digits into their base word. */
export function normalizeWords(words: Word[]): Word[] {
  const ws = words.map(w => {
    const text = normalizeText(w.text);
    return text === w.text ? w : { ...w, text };
  });
  const gone = new Set<number>();
  const merged = ws.map(w => ({ ...w }));
  ws.forEach((s, si) => {
    if (!RAISED.test(s.text)) return;
    let bi = -1;
    for (let k = 0; k < ws.length; k++) {
      if (k === si || gone.has(k)) continue;
      const b = ws[k];
      if (b.box.h < s.box.h * 1.2) continue;
      const gap = s.box.x - (b.box.x + b.box.w);
      if (gap < -1.5 || gap > b.box.h * 0.25) continue;
      // raised: the small word's middle sits clearly above the base word's middle
      const sc = s.box.y + s.box.h / 2, bc = b.box.y + b.box.h / 2;
      if (sc > bc - b.box.h * 0.12 || sc < b.box.y - b.box.h * 0.3) continue;
      if (!BASE.test(b.text)) continue;
      bi = k;
      break;
    }
    if (bi < 0) return;
    const sup = [...s.text].map(c => SUP[c] ?? c).join('');
    merged[bi] = { ...merged[bi], text: merged[bi].text + sup, box: unionBox([merged[bi].box, s.box]) };
    gone.add(si);
  });
  return merged.filter((_, i) => !gone.has(i));
}
