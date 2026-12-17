/** Checks a fillable PDF for the things the rubric asks of an AcroForm. Pure pdf-lib. */
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRef } from 'pdf-lib';

export interface WidgetInfo {
  page: number;
  name: string;
  type: 'text' | 'checkbox' | 'radio' | 'choice' | 'signature' | 'other';
  /** [x1, y1, x2, y2] in PDF user space, normalised so x1<x2 and y1<y2. */
  rect: [number, number, number, number];
  comb: boolean;
  maxLength?: number;
}

export interface FormCheck {
  hasAcroForm: boolean;
  hasXfa: boolean;
  fieldCount: number;
  widgets: WidgetInfo[];
  /** Pairs of widgets on one page whose rectangles overlap (by more than 0.2 pt in both directions). */
  overlaps: [string, string][];
  /** Widgets that stick out of their page. */
  outOfBounds: string[];
  /** Plain-words problems. Empty means valid. */
  issues: string[];
  valid: boolean;
}

const N = (n: string) => PDFName.of(n);

function inherited(dict: PDFDict, key: string): unknown {
  let cur: PDFDict | undefined = dict;
  for (let i = 0; cur && i < 12; i++) {
    const v = cur.lookup(N(key));
    if (v !== undefined) return v;
    const parent = cur.lookup(N('Parent'));
    cur = parent instanceof PDFDict ? parent : undefined;
  }
  return undefined;
}

function fullName(dict: PDFDict): string {
  const parts: string[] = [];
  let cur: PDFDict | undefined = dict;
  for (let i = 0; cur && i < 12; i++) {
    const t = cur.lookup(N('T'));
    if (t && 'decodeText' in (t as object)) parts.unshift((t as unknown as { decodeText(): string }).decodeText());
    const parent = cur.lookup(N('Parent'));
    cur = parent instanceof PDFDict ? parent : undefined;
  }
  return parts.join('.');
}

export async function checkFillable(bytes: Uint8Array): Promise<FormCheck> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const acro = doc.catalog.lookup(N('AcroForm'));
  const issues: string[] = [];
  const widgets: WidgetInfo[] = [];
  const outOfBounds: string[] = [];
  const hasAcroForm = acro instanceof PDFDict;
  const hasXfa = hasAcroForm && (acro as PDFDict).has(N('XFA'));
  if (!hasAcroForm) issues.push('The file has no AcroForm.');
  if (hasXfa) issues.push('The form still carries an XFA copy.');
  let fieldCount = 0;
  if (hasAcroForm) {
    const fields = (acro as PDFDict).lookup(N('Fields'));
    if (!(fields instanceof PDFArray)) issues.push('The AcroForm has no /Fields array.');
    else fieldCount = fields.size();
  }
  doc.getPages().forEach((page, index) => {
    const media = page.getMediaBox();
    for (const ref of page.node.Annots()?.asArray() ?? []) {
      const d = doc.context.lookup(ref);
      if (!(d instanceof PDFDict) || d.get(N('Subtype')) !== N('Widget')) continue;
      const r = d.lookup(N('Rect'));
      if (!(r instanceof PDFArray) || r.size() < 4) { issues.push(`A widget on page ${index + 1} has no rectangle.`); continue; }
      const nums = r.asArray().map(v => (doc.context.lookup(v) as PDFNumber).asNumber());
      const rect: [number, number, number, number] = [Math.min(nums[0], nums[2]), Math.min(nums[1], nums[3]), Math.max(nums[0], nums[2]), Math.max(nums[1], nums[3])];
      const ft = inherited(d, 'FT');
      const ff = Number((inherited(d, 'Ff') as PDFNumber | undefined)?.asNumber?.() ?? 0);
      const kind: WidgetInfo['type'] = ft === N('Tx') ? 'text' : ft === N('Btn') ? ((ff & (1 << 15)) ? 'radio' : (ff & (1 << 16)) ? 'other' : 'checkbox') : ft === N('Ch') ? 'choice' : ft === N('Sig') ? 'signature' : 'other';
      const max = inherited(d, 'MaxLen');
      const info: WidgetInfo = { page: index + 1, name: fullName(d), type: kind, rect, comb: kind === 'text' && !!(ff & (1 << 24)), maxLength: max instanceof PDFNumber ? max.asNumber() : undefined };
      widgets.push(info);
      if (rect[0] < media.x - 0.5 || rect[1] < media.y - 0.5 || rect[2] > media.x + media.width + 0.5 || rect[3] > media.y + media.height + 0.5) outOfBounds.push(info.name);
      if (!(d.get(N('P')) instanceof PDFRef)) issues.push(`Widget "${info.name}" has no /P page link.`);
    }
  });
  const overlaps: [string, string][] = [];
  for (let i = 0; i < widgets.length; i++) {
    for (let j = i + 1; j < widgets.length; j++) {
      const a = widgets[i], b = widgets[j];
      if (a.page !== b.page) continue;
      const w = Math.min(a.rect[2], b.rect[2]) - Math.max(a.rect[0], b.rect[0]);
      const h = Math.min(a.rect[3], b.rect[3]) - Math.max(a.rect[1], b.rect[1]);
      if (w > 0.2 && h > 0.2) overlaps.push([a.name, b.name]);
    }
  }
  if (overlaps.length) issues.push(`${overlaps.length} pair(s) of widgets overlap.`);
  if (outOfBounds.length) issues.push(`${outOfBounds.length} widget(s) leave the page.`);
  const names = widgets.map(w => w.name.toLowerCase());
  if (new Set(names).size !== names.length && widgets.some(w => w.type !== 'radio')) {
    const seen = new Set<string>();
    const dup = names.find(n => (seen.has(n) ? true : (seen.add(n), false)));
    if (dup) issues.push(`Two widgets share the name "${dup}".`);
  }
  return { hasAcroForm, hasXfa, fieldCount, widgets, overlaps, outOfBounds, issues, valid: issues.length === 0 };
}
