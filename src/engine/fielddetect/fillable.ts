/**
 * Flat PDF to fillable PDF: detect the slots, name them, write a valid
 * AcroForm (no XFA, no overlapping widgets). The input is never changed.
 */
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRef, type PDFField } from 'pdf-lib';
import type { Platform } from '../platform/types';
import { createOcrService, type OcrService } from '../ocr/service';
import type { DetectedField } from './detect';
import { detectPage, type DetectPageOptions, type PageDetection } from './page';

export interface MakeFillableOptions extends Omit<DetectPageOptions, 'ocrService'> {
  /** Only these 1-based pages (default all). */
  pages?: number[];
  /** Keep fields the file already has (default true). Detected slots overlapping them are dropped. */
  keepExisting?: boolean;
  /** Most OCR workers for pages without a text layer (default 2). */
  maxWorkers?: number;
}

export interface FillableReport {
  pages: number;
  fields: number;
  text: number;
  checkbox: number;
  comb: number;
  /** Existing widgets kept (when keepExisting). */
  kept: number;
  /** Detected slots dropped because they touched an existing widget. */
  droppedForExisting: number;
  /** True if an XFA copy of the form was removed. */
  xfaRemoved: boolean;
  perPage: { page: number; fields: number; lines: string; words: string }[];
}

export interface MakeFillableResult {
  bytes: Uint8Array;
  fields: DetectedField[];
  report: FillableReport;
}

const N = (n: string) => PDFName.of(n);

/** Field names: the printed label, cleaned (no dots: a dot means "child field" in PDF), unique, deterministic. */
export function nameFields(fields: DetectedField[], reserved: Iterable<string> = []): void {
  const used = new Set<string>(reserved);
  const counters = { text: 0, checkbox: 0, comb: 0 };
  // Lines of one answer stack share one stem (the first line's label) and carry a line number: "Explain 1", "Explain 2".
  const stemLabel = new Map<string, string>();
  for (const f of fields) if (f.group && !stemLabel.has(f.group)) stemLabel.set(f.group, f.label);
  for (const f of fields) {
    let base = (f.group ? stemLabel.get(f.group) ?? f.label : f.label)
      .replace(/[\u0000-\u001f.\\]/g, ' ')
      .replace(/[[\]{}()]+/g, m => (m.includes('(') || m.includes('[') ? ' (' : ') ')).replace(/\(\s*\)/g, ' ')
      .replace(/[:;,*?!"'`~^|<>=]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!/[\p{L}\p{N}]/u.test(base)) base = '';
    if (base.length > 60) base = base.slice(0, 60).replace(/\s+\S*$/, '').trim();
    counters[f.kind]++;
    if (!base) base = `${f.kind === 'checkbox' ? 'Check box' : f.kind === 'comb' ? 'Comb field' : 'Text field'} page ${f.page} no ${counters[f.kind]}`;
    else if (f.kind === 'checkbox') base = `Check ${base}`.slice(0, 66);
    let name = f.group && f.line && !/ page \d+ no \d+$/.test(base) ? `${base} ${f.line}` : base;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = f.group && f.line ? `${base} ${f.line} ${n}` : `${base} ${n}`;
    used.add(name.toLowerCase());
    f.name = name;
  }
}

function existingWidgets(doc: PDFDocument): { names: string[]; rects: { page: number; rect: number[] }[] } {
  const names: string[] = [];
  const rects: { page: number; rect: number[] }[] = [];
  try {
    if (doc.catalog.lookup(N('AcroForm')) instanceof PDFDict) names.push(...doc.getForm().getFields().map(f => f.getName()));
  } catch { /* an unreadable form keeps no names */ }
  doc.getPages().forEach((page, index) => {
    for (const ref of page.node.Annots()?.asArray() ?? []) {
      const dict = doc.context.lookup(ref);
      if (dict instanceof PDFDict && dict.get(N('Subtype')) === N('Widget')) {
        const r = dict.lookup(N('Rect'));
        if (r instanceof PDFArray) rects.push({ page: index + 1, rect: r.asArray().map(v => (doc.context.lookup(v) as PDFNumber)?.asNumber?.() ?? 0) });
      }
    }
  });
  return { names, rects };
}

/** Writes detected slots into the document as form fields. */
export function writeFields(doc: PDFDocument, fields: DetectedField[]): void {
  const form = doc.getForm();
  const pages = doc.getPages();
  for (const f of fields) {
    const page = pages[f.page - 1];
    if (!page || !f.pdfRect) continue;
    const [x1, y1, x2, y2] = f.pdfRect;
    const rect = { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
    let field: PDFField;
    if (f.kind === 'checkbox') {
      const box = form.createCheckBox(f.name);
      box.addToPage(page, { ...rect, borderWidth: 0 });
      field = box;
    } else {
      const text = form.createTextField(f.name);
      if (f.kind === 'comb' && f.maxLength) {
        text.setMaxLength(f.maxLength);
        text.enableCombing();
      }
      if (f.multiline) text.enableMultiline();
      text.addToPage(page, { ...rect, borderWidth: 0 });
      // One line: a size that fits the box; the box redraws smaller when an answer is longer.
      text.setFontSize(f.multiline ? 10 : Math.max(6, Math.min(11, rect.height - 3)));
      field = text;
    }
    if (f.label) field.acroField.dict.set(N('TU'), PDFHexString.fromText(f.label.slice(0, 200)));
  }
}

/** Overlap area of two PDF rects. */
function rectOverlap(a: number[], b: number[]): number {
  const w = Math.min(Math.max(a[0], a[2]), Math.max(b[0], b[2])) - Math.max(Math.min(a[0], a[2]), Math.min(b[0], b[2]));
  const h = Math.min(Math.max(a[1], a[3]), Math.max(b[1], b[3])) - Math.max(Math.min(a[1], a[3]), Math.min(b[1], b[3]));
  return w > 0.2 && h > 0.2 ? w * h : 0;
}

export async function makeFillable(platform: Platform, bytes: Uint8Array, options: MakeFillableOptions = {}): Promise<MakeFillableResult> {
  const keepExisting = options.keepExisting ?? true;
  const pdf = await platform.loadPdf(bytes);
  const service: OcrService | undefined = options.ocr === 'off' ? undefined : createOcrService(platform, { maxWorkers: options.maxWorkers ?? 2 });
  const detections: PageDetection[] = [];
  try {
    for (let p = 1; p <= pdf.numPages; p++) {
      if (options.pages && !options.pages.includes(p)) continue;
      const page = await pdf.getPage(p);
      detections.push(await detectPage(platform, page, p, { ...options, ocrService: service }));
      page.cleanup();
    }
  } finally {
    await service?.close();
    await pdf.loadingTask.destroy();
  }

  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const acro = doc.catalog.lookup(N('AcroForm'));
  const xfaRemoved = acro instanceof PDFDict && acro.has(N('XFA'));
  if (xfaRemoved) (acro as PDFDict).delete(N('XFA'));
  const existing = keepExisting ? existingWidgets(doc) : { names: [] as string[], rects: [] as { page: number; rect: number[] }[] };
  if (!keepExisting) stripWidgets(doc);

  let fields = detections.flatMap(d => d.fields);
  const before = fields.length;
  fields = fields.filter(f => !f.pdfRect || !existing.rects.some(e => e.page === f.page && rectOverlap(e.rect, f.pdfRect!) > 0));
  const droppedForExisting = before - fields.length;
  nameFields(fields, existing.names.map(n => n.toLowerCase()));
  writeFields(doc, fields);
  // Every widget now has an appearance; no XFA, no script hooks.
  doc.catalog.delete(N('OpenAction'));
  const out = await doc.save({ useObjectStreams: false });

  const report: FillableReport = {
    pages: detections.length,
    fields: fields.length,
    text: fields.filter(f => f.kind === 'text').length,
    checkbox: fields.filter(f => f.kind === 'checkbox').length,
    comb: fields.filter(f => f.kind === 'comb').length,
    kept: existing.rects.length,
    droppedForExisting,
    xfaRemoved,
    perPage: detections.map(d => ({ page: d.page, fields: d.fields.length, lines: d.lines, words: d.words })),
  };
  return { bytes: out, fields, report };
}

/** Removes every existing form widget and the AcroForm itself (used when replacing a form). */
function stripWidgets(doc: PDFDocument) {
  for (const page of doc.getPages()) {
    const annots = page.node.Annots();
    if (!annots) continue;
    const kept = annots.asArray().filter(ref => {
      const d = doc.context.lookup(ref);
      return !(d instanceof PDFDict && d.get(N('Subtype')) === N('Widget'));
    });
    page.node.set(N('Annots'), doc.context.obj(kept as PDFRef[]));
  }
  doc.catalog.delete(N('AcroForm'));
}
