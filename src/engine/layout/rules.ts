/**
 * Ruled lines and ink regions from a rendered page image: thin dark horizontal
 * and vertical lines (column rules, article separators, box frames) and big
 * non-text ink areas (figures). Works on any PageImage; 100 dpi is plenty.
 */
import type { Box, PageImage, Word } from '../doc/model';

export interface Rule {
  orientation: 'h' | 'v';
  /** Bounding box in page points; the thin side is the rule's thickness. */
  box: Box;
}

export interface RuleOptions {
  /** Shortest rule, as a fraction of the page's short side. Default 0.04. */
  minLengthFraction?: number;
  /** Thickest rule in points. Default 5. */
  maxThickness?: number;
  /** Dark threshold on luminance 0-255. Default 140. */
  threshold?: number;
}

function darkMask(image: PageImage, threshold: number): Uint8Array {
  const data = image.getData();
  const n = image.width * image.height;
  const mask = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    // integer luminance
    const lum = (data[o] * 77 + data[o + 1] * 150 + data[o + 2] * 29) >> 8;
    mask[i] = lum < threshold && data[o + 3] > 0 ? 1 : 0;
  }
  return mask;
}

/** Finds long thin dark runs. Gaps of up to 2 pixels inside a run are bridged. */
export function detectRules(image: PageImage, options: RuleOptions = {}): Rule[] {
  const { width: W, height: H, dpi } = image;
  const k = 72 / dpi;
  const mask = darkMask(image, options.threshold ?? 140);
  const minLen = Math.max(8, Math.round(Math.min(W, H) * (options.minLengthFraction ?? 0.04)));
  const maxThick = Math.max(1, Math.round((options.maxThickness ?? 5) / k));
  const out: Rule[] = [];

  const scan = (horizontal: boolean) => {
    const major = horizontal ? W : H;
    const minor = horizontal ? H : W;
    const at = (a: number, b: number) => (horizontal ? mask[b * W + a] : mask[a * W + b]);
    interface Run { a0: number; a1: number; b0: number; b1: number }
    let open: Run[] = [];
    const done: Run[] = [];
    for (let b = 0; b < minor; b++) {
      const runs: { a0: number; a1: number }[] = [];
      let a = 0;
      while (a < major) {
        if (!at(a, b)) { a++; continue; }
        const start = a;
        let end = a;
        let gap = 0;
        while (a < major) {
          if (at(a, b)) { end = a; gap = 0; } else if (++gap > 2) break;
          a++;
        }
        if (end - start + 1 >= minLen) runs.push({ a0: start, a1: end });
        a = end + 1;
      }
      const next: Run[] = [];
      for (const r of runs) {
        const match = open.find(o => Math.min(o.a1, r.a1) - Math.max(o.a0, r.a0) >= 0.8 * Math.min(o.a1 - o.a0, r.a1 - r.a0) && o.b1 === b - 1);
        if (match) {
          match.a0 = Math.min(match.a0, r.a0);
          match.a1 = Math.max(match.a1, r.a1);
          match.b1 = b;
          next.push(match);
        } else next.push({ a0: r.a0, a1: r.a1, b0: b, b1: b });
      }
      for (const o of open) if (!next.includes(o)) done.push(o);
      open = next;
    }
    done.push(...open);
    for (const r of done) {
      const thick = r.b1 - r.b0 + 1;
      if (thick > maxThick) continue;
      const len = r.a1 - r.a0 + 1;
      if (len < minLen || len < thick * 8) continue;
      const box: Box = horizontal
        ? { x: r.a0 * k, y: r.b0 * k, w: len * k, h: thick * k }
        : { x: r.b0 * k, y: r.a0 * k, w: thick * k, h: len * k };
      out.push({ orientation: horizontal ? 'h' : 'v', box });
    }
  };
  scan(true);
  scan(false);
  return out.sort((p, q) => p.box.y - q.box.y || p.box.x - q.box.x || (p.orientation < q.orientation ? -1 : 1));
}

/**
 * Rules that are really text. On small type at the evidence resolution, a line of words blurs into a long thin dark run and is
 * reported as a rule; a real rule lies between lines, so no word centre sits on it. A "rule" whose length is mostly covered by
 * the centres of words is dropped.
 */
export function dropTextRules(rules: readonly Rule[], words: readonly Word[]): Rule[] {
  const hs = words.map(w => w.box.h).sort((p, q) => p - q);
  const typical = hs.length ? hs[hs.length >> 1] : 0;
  return rules.filter(r => {
    // a stroke shorter than a few lines' worth of type is a letter stroke or a speck, not a separator
    if (Math.max(r.box.w, r.box.h) < typical * 5) return false;
    const horizontal = r.orientation === 'h';
    const a0 = horizontal ? r.box.x : r.box.y;
    const a1 = a0 + (horizontal ? r.box.w : r.box.h);
    const mid = horizontal ? r.box.y + r.box.h / 2 : r.box.x + r.box.w / 2;
    const spans: Array<[number, number]> = [];
    for (const w of words) {
      const lo = horizontal ? w.box.y : w.box.x, size = horizontal ? w.box.h : w.box.w;
      // through the middle of a word, not under it (an underline) and not beside it
      if (mid < lo + size * 0.15 || mid > lo + size * 0.85) continue;
      const s0 = horizontal ? w.box.x : w.box.y, s1 = s0 + (horizontal ? w.box.w : w.box.h);
      if (s1 > a0 && s0 < a1) spans.push([s0, s1]);
    }
    spans.sort((p, q) => p[0] - q[0]);
    let covered = 0;
    let end = -Infinity;
    for (const [s0, s1] of spans) {
      const lo = Math.max(s0, a0, end), hi = Math.min(s1, a1);
      if (hi > lo) covered += hi - lo;
      end = Math.max(end, s1);
    }
    return covered < 0.4 * (a1 - a0);
  });
}

export interface Frame {
  /** Outer box of a closed rectangle drawn from rules, page points. */
  box: Box;
}

/** Closed rectangles made by two horizontal and two vertical rules (boxed ads, call-outs). */
export function findFrames(rules: Rule[], pageWidth: number, pageHeight: number): Frame[] {
  const tol = 4;
  const hs = rules.filter(r => r.orientation === 'h');
  const vs = rules.filter(r => r.orientation === 'v');
  const frames: Frame[] = [];
  for (let i = 0; i < hs.length; i++) {
    for (let j = i + 1; j < hs.length; j++) {
      const top = hs[i];
      const bot = hs[j];
      if (bot.box.y - top.box.y < 24) continue;
      const x0 = Math.max(top.box.x, bot.box.x);
      const x1 = Math.min(top.box.x + top.box.w, bot.box.x + bot.box.w);
      if (x1 - x0 < 30) continue;
      // each side must be mostly covered by a vertical rule
      const leftV = vs.find(v => Math.abs(v.box.x - x0) < tol * 2 && v.box.y <= top.box.y + tol && v.box.y + v.box.h >= bot.box.y - tol);
      const rightV = vs.find(v => Math.abs(v.box.x - x1) < tol * 2 && v.box.y <= top.box.y + tol && v.box.y + v.box.h >= bot.box.y - tol);
      if (!leftV || !rightV) continue;
      const box = { x: x0, y: top.box.y, w: x1 - x0, h: bot.box.y + bot.box.h - top.box.y };
      if (box.w > pageWidth * 0.95 && box.h > pageHeight * 0.9) continue; // the page border
      frames.push({ box });
    }
  }
  // keep innermost frames only when nested duplicates exist, and drop near duplicates
  const unique: Frame[] = [];
  for (const f of frames.sort((a, b) => a.box.w * a.box.h - b.box.w * b.box.h)) {
    if (!unique.some(u => Math.abs(u.box.x - f.box.x) < 8 && Math.abs(u.box.y - f.box.y) < 8 && Math.abs(u.box.w - f.box.w) < 8 && Math.abs(u.box.h - f.box.h) < 8)) unique.push(f);
  }
  return unique;
}

/**
 * Big areas of ink that are not text: halftone pictures, maps, drawings.
 * Returns boxes in points. A coarse grid keeps it fast.
 */
export function findInkRegions(image: PageImage, words: readonly Word[], options: { threshold?: number; minAreaFraction?: number } = {}): Box[] {
  const { width: W, height: H, dpi } = image;
  const k = 72 / dpi;
  const mask = darkMask(image, options.threshold ?? 160);
  const cell = Math.max(4, Math.round(dpi / 12)); // about 6 pt
  const gw = Math.ceil(W / cell);
  const gh = Math.ceil(H / cell);
  const ink = new Uint8Array(gw * gh);
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      let dark = 0;
      let total = 0;
      for (let y = gy * cell; y < Math.min(H, (gy + 1) * cell); y++) {
        for (let x = gx * cell; x < Math.min(W, (gx + 1) * cell); x++) {
          dark += mask[y * W + x];
          total++;
        }
      }
      ink[gy * gw + gx] = total && dark / total > 0.18 ? 1 : 0;
    }
  }
  // cells covered by words are text, not picture
  for (const w of words) {
    const x0 = Math.max(0, Math.floor(w.box.x / k / cell));
    const x1 = Math.min(gw - 1, Math.floor((w.box.x + w.box.w) / k / cell));
    const y0 = Math.max(0, Math.floor(w.box.y / k / cell));
    const y1 = Math.min(gh - 1, Math.floor((w.box.y + w.box.h) / k / cell));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) ink[y * gw + x] = 0;
  }
  const seen = new Uint8Array(gw * gh);
  const regions: Box[] = [];
  const minArea = (options.minAreaFraction ?? 0.02) * gw * gh;
  for (let s = 0; s < ink.length; s++) {
    if (!ink[s] || seen[s]) continue;
    const stack = [s];
    seen[s] = 1;
    let x0 = gw, y0 = gh, x1 = 0, y1 = 0, count = 0;
    while (stack.length) {
      const c = stack.pop() as number;
      const x = c % gw;
      const y = (c / gw) | 0;
      count++;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
        const ni = ny * gw + nx;
        if (ink[ni] && !seen[ni]) { seen[ni] = 1; stack.push(ni); }
      }
    }
    const bw = x1 - x0 + 1;
    const bh = y1 - y0 + 1;
    // pictures are chunky; rules and borders are thin
    if (bw >= 4 && bh >= 4 && count >= minArea && count / (bw * bh) > 0.35) {
      regions.push({ x: x0 * cell * k, y: y0 * cell * k, w: bw * cell * k, h: bh * cell * k });
    }
  }
  return regions.sort((a, b) => a.y - b.y || a.x - b.x);
}
