// Page rebuild: replaces a scanned page with clean, typeset text and crisp
// lines at the same positions, then repairs the form on top of it. The result
// prints sharply and stays fillable.
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRef, PDFStream, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { BLANK_PATTERN, cleanText, groupLines, median, phrases, splitRun, type PageLayout, type Rule, type TextRun } from './layout';
import { repairDocument, type RepairOptions, type RepairReport } from './formRepair';

export interface RebuildOptions extends RepairOptions {
  font?: 'serif' | 'sans';
}

export interface RebuildReport extends RepairReport {
  pagesRebuilt: number;
  pagesKept: number;
  uncertainWords: number;
}

export async function rebuildPdf(
  bytes: Uint8Array, layouts: (PageLayout | undefined)[], options: RebuildOptions = {},
): Promise<{ bytes: Uint8Array; report: RebuildReport }> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const repair = await repairDocument(doc, layouts, options);
  const font = await doc.embedFont(options.font === 'sans' ? StandardFonts.Helvetica : StandardFonts.TimesRoman);
  const report: RebuildReport = { ...repair, pagesRebuilt: 0, pagesKept: 0, uncertainWords: 0 };
  const pages = doc.getPages();
  const dropped = new Set<PDFRef>();

  pages.forEach((page, index) => {
    const layout = layouts[index];
    if (!layout || layout.text.length === 0) {
      report.pagesKept += 1;
      return;
    }
    collectOldContent(page, dropped);
    page.node.set(PDFName.of('Contents'), doc.context.obj([]));
    page.node.set(PDFName.of('Resources'), doc.context.obj({ Font: {}, XObject: {}, ExtGState: {} }));
    report.uncertainWords += drawLayout(page, layout, font);
    report.pagesRebuilt += 1;
  });

  // Drop the old scan images, fonts and content nothing points to any more.
  if (dropped.size) removeUnreachable(doc);

  doc.setProducer('PDFManager Form Doctor');
  return { bytes: await doc.save({ useObjectStreams: true }), report };
}

/** Deletes every object that can't be reached from the catalog or info. */
function removeUnreachable(doc: PDFDocument) {
  const { context } = doc;
  const seen = new Set<PDFRef>();
  const stack: unknown[] = [context.trailerInfo.Root, context.trailerInfo.Info];
  while (stack.length) {
    const value = stack.pop();
    if (value instanceof PDFRef) {
      if (seen.has(value)) continue;
      seen.add(value);
      stack.push(context.lookup(value));
    } else if (value instanceof PDFDict) {
      stack.push(...value.values());
    } else if (value instanceof PDFArray) {
      stack.push(...value.asArray());
    } else if (value instanceof PDFStream) {
      stack.push(value.dict);
    }
  }
  for (const [ref] of context.enumerateIndirectObjects()) if (!seen.has(ref)) context.delete(ref);
}

function collectOldContent(page: PDFPage, into: Set<PDFRef>) {
  const contents = page.node.get(PDFName.of('Contents'));
  const walk = (value: unknown) => {
    if (value instanceof PDFRef) into.add(value);
  };
  if (contents instanceof PDFRef) walk(contents);
  else if (contents instanceof PDFArray) contents.asArray().forEach(walk);
  const resources = page.node.Resources();
  const xobjects = resources?.lookup(PDFName.of('XObject'));
  if (xobjects instanceof PDFDict) for (const value of xobjects.values()) walk(value);
}

const safeChars = new WeakMap<PDFFont, Map<string, boolean>>();

/** Keeps only characters the standard font can print. */
function printable(text: string, font: PDFFont) {
  let cache = safeChars.get(font);
  if (!cache) safeChars.set(font, cache = new Map());
  let out = '';
  for (const char of text.normalize('NFKC')) {
    let ok = cache.get(char);
    if (ok === undefined) {
      try { font.encodeText(char); ok = true; } catch { ok = false; }
      cache.set(char, ok);
    }
    if (ok) out += char;
  }
  return out;
}

/** Fixes the commonest scanner misreads inside words: rel!gion, co11ege, h0spital. */
export function fixMisreads(text: string) {
  return text.replace(/\p{L}[!1|0]{1,2}\p{L}/gu, word => word
    .replace(/!/g, 'i').replace(/[1|]/g, 'l').replace(/0/g, 'o'));
}

function drawLayout(page: PDFPage, layout: PageLayout, font: PDFFont) {
  const ink = rgb(0.08, 0.08, 0.1);
  let uncertain = 0;
  const lines = groupLines(layout.text.filter(run => (run.confidence ?? 100) >= 20)).map(phrases);
  const widgetBoxes = widgetRects(page);
  const rules = tidyRules(layout.rules).filter(rule => !throughWords(rule, lines.flat()));

  // Line starts that are nearly aligned get the same left edge.
  const starts = lines.map(line => line[0].x);
  const snap = (x: number) => {
    const near = starts.filter(start => Math.abs(start - x) <= 3.5);
    return near.length >= 2 ? median(near) : x;
  };

  // Width is what a scan measures best, so sizes come from it; the longest
  // phrase on a line decides, and outliers are pulled back to the page norm.
  const lineSizes = lines.map(line => {
    const longest = [...line].sort((a, b) => b.width - a.width)[0];
    return fitSize(longest, font);
  });
  const usual = median(lineSizes.filter(Boolean));
  const sizes = lines.map((line, index) => {
    const raw = lineSizes[index] || usual;
    const longest = Math.max(...line.map(run => cleanText(run.text.replace(BLANK_PATTERN, ' ')).length));
    const [low, high] = longest < 10 ? [0.85, 1.15] : [0.6, 1.7];
    return Math.round(Math.min(usual * high, Math.max(usual * low, raw)) * 2) / 2;
  });
  // Body text should be one size: lines close to the commonest size take it.
  const common = mostCommon(sizes);
  for (const [index, line] of lines.entries()) {
    const size = Math.abs(sizes[index] - common) <= common * 0.22 ? common : sizes[index];
    if (!size) continue;
    const shift = snap(line[0].x) - line[0].x;
    const items = line.flatMap(run => splitRun(run, text => font.widthOfTextAtSize(printable(text, font), size))
      .map(piece => ({ piece, run })));
    items.forEach(({ piece, run }, position) => {
      const x = piece.x + shift;
      const baseline = run.y;
      if (piece.kind === 'text') {
        const text = printable(fixMisreads(cleanText(piece.text)), font);
        if (!text) return;
        if ((run.confidence ?? 100) < 60) uncertain += 1;
        const next = items.slice(position + 1).find(item => item.piece.x > piece.x + 1);
        const room = next ? next.piece.x + shift - x - 2 : layout.width - x;
        const natural = font.widthOfTextAtSize(text, size);
        const drawSize = natural > room && room > 0 ? Math.max(size * 0.75, size * room / natural) : size;
        page.drawText(text, { x, y: baseline, size: drawSize, font, color: ink });
      } else if (piece.kind === 'box') {
        const side = Math.max(7, Math.min(12, size * 0.75));
        const bx = x + piece.width / 2 - side / 2;
        const by = baseline - size * 0.1;
        const covered = widgetBoxes.some(box => Math.abs(box.x + box.width / 2 - (bx + side / 2)) < side &&
          Math.abs(box.y + box.height / 2 - (by + side / 2)) < side);
        if (!covered) page.drawRectangle({ x: bx, y: by, width: side, height: side, borderColor: ink, borderWidth: 0.75 });
      } else {
        // Underscore blanks the image didn't show as a line still need one.
        const matched = rules.some(rule => rule.y1 === rule.y2 && Math.abs(rule.y1 - baseline) < 5 &&
          Math.min(rule.x2, x + piece.width) - Math.max(rule.x1, x) > piece.width * 0.5);
        if (!matched && piece.width > 8) {
          page.drawLine({ start: { x, y: baseline - 1 }, end: { x: x + piece.width, y: baseline - 1 }, thickness: 0.6, color: ink });
        }
      }
    });
  }

  // Every one-line text box gets a clean writing line under it, joined with
  // any broken scanned line that was there.
  const drawn = [...rules];
  for (const box of widgetRects(page, 'Tx')) {
    if (box.height > 24) continue;
    const near = drawn.filter(rule => rule.y1 === rule.y2 && Math.abs(rule.y1 - box.y) < 4 &&
      Math.min(rule.x2, box.x + box.width) - Math.max(rule.x1, box.x) > 0);
    const covered = near.reduce((sum, rule) => sum + Math.min(rule.x2, box.x + box.width) - Math.max(rule.x1, box.x), 0);
    if (covered >= box.width * 0.9) continue;
    const y = near.length ? median(near.map(rule => rule.y1)) : box.y - 0.5;
    near.forEach(rule => { rule.x1 = Math.min(rule.x1, box.x); rule.x2 = Math.max(rule.x2, box.x + box.width); rule.y1 = rule.y2 = y; });
    if (!near.length) drawn.push({ x1: box.x, x2: box.x + box.width, y1: y, y2: y, thickness: 0.6 });
  }

  for (const rule of drawn) {
    page.drawLine({ start: { x: rule.x1, y: rule.y1 }, end: { x: rule.x2, y: rule.y2 }, thickness: rule.thickness, color: ink });
  }
  return uncertain;
}

function mostCommon(values: number[]) {
  const counts = new Map<number, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? 0;
}

/** True for a "line" that is really a row of touching letters. */
function throughWords(rule: Rule, runs: TextRun[]) {
  if (rule.y1 !== rule.y2) return false;
  const length = rule.x2 - rule.x1;
  const crossed = runs.filter(run => rule.y1 > run.y - run.size * 0.02 && rule.y1 < run.y + run.size * 0.8)
    .reduce((sum, run) => sum + Math.max(0, Math.min(rule.x2, run.x + run.width) - Math.max(rule.x1, run.x)), 0);
  return crossed > length * 0.4;
}

/** The font size that makes a run's text as wide as it was on the original. */
function fitSize(run: TextRun, font: PDFFont) {
  // Blanks and boxes are stretched on the page, so only plain text can be fitted.
  if (/_{2,}|-{4,}|\.{5,}|[[(|]\s{0,2}[\])J]/.test(run.text)) return run.size;
  const text = printable(cleanText(run.text), font);
  if (!text || run.size <= 0) return 0;
  const natural = font.widthOfTextAtSize(text, run.size);
  if (!natural || run.width <= 0) return run.size;
  // Short words measure badly; trust their height more.
  const trust = Math.min(1, text.length / 12);
  const fromWidth = run.size * run.width / natural;
  return run.size * (1 - trust) + fromWidth * trust;
}

/** Even line weights and joins nearly-touching pieces of the same line. */
function tidyRules(rules: Rule[]): Rule[] {
  const weight = (thickness: number) => (thickness >= 1.6 ? 1.5 : thickness >= 1.1 ? 1 : 0.6);
  const horizontal = rules.filter(rule => rule.y1 === rule.y2).sort((a, b) => a.y1 - b.y1 || a.x1 - b.x1);
  const vertical = rules.filter(rule => rule.x1 === rule.x2).sort((a, b) => a.x1 - b.x1 || a.y1 - b.y1);
  const joined: Rule[] = [];
  for (const rule of horizontal) {
    const last = joined.at(-1);
    if (last && last.y1 === last.y2 && Math.abs(last.y1 - rule.y1) < 1.5 && rule.x1 - last.x2 < 3) {
      last.x2 = Math.max(last.x2, rule.x2);
    } else joined.push({ ...rule });
  }
  for (const rule of vertical) {
    const last = joined.at(-1);
    if (last && last.x1 === last.x2 && Math.abs(last.x1 - rule.x1) < 1.5 && rule.y1 - last.y2 < 3) {
      last.y2 = Math.max(last.y2, rule.y2);
    } else joined.push({ ...rule });
  }
  return joined.map(rule => ({ ...rule, thickness: weight(rule.thickness) }));
}

function widgetRects(page: PDFPage, type?: 'Tx' | 'Btn') {
  const rects: { x: number; y: number; width: number; height: number }[] = [];
  for (const ref of page.node.Annots()?.asArray() ?? []) {
    const dict = page.doc.context.lookup(ref);
    if (!(dict instanceof PDFDict)) continue;
    if (type) {
      const parent = dict.lookup(PDFName.of('Parent'));
      const kind = dict.lookup(PDFName.of('FT')) ?? (parent instanceof PDFDict ? parent.lookup(PDFName.of('FT')) : undefined);
      if (kind !== PDFName.of(type)) continue;
    }
    const rect = dict.lookup(PDFName.of('Rect'));
    if (!rect || !('asRectangle' in rect)) continue;
    rects.push((rect as unknown as { asRectangle(): { x: number; y: number; width: number; height: number } }).asRectangle());
  }
  return rects;
}
