// Form inventory: every fillable box grouped by page in reading order. Pure.
import type { FormFieldInfo, FormWidgetInfo } from '../../types';

type Rect = FormWidgetInfo['rect'];

export interface InventoryEntry {
  /** Unique per box: field name plus which of its boxes this is. */
  key: string;
  field: FormFieldInfo;
  name: string;
  /** Index into field.widgets, or -1 when the field has no placeable box. */
  widgetIndex: number;
  /** 0-based page of the source document, or null for the "Other" group. */
  pageIndex: number | null;
  rect?: Rect;
  /** One name owns several boxes: typing in one fills them all. */
  linked: boolean;
  /** How many boxes share the name (1 when not linked). */
  linkedCount: number;
}

export interface InventoryGroup {
  key: string;
  /** 0-based source page, or null for boxes that can't be placed on a page. */
  pageIndex: number | null;
  entries: InventoryEntry[];
}

/** Same row when tops are within this share of the smaller box's height. */
const ROW_TOLERANCE = 0.6;

export function entryKey(name: string, widgetIndex: number) {
  return `${name}::${widgetIndex}`;
}

function placeable(widget: FormWidgetInfo | undefined): widget is FormWidgetInfo {
  return !!widget && widget.pageIndex >= 0 && widget.rect.width > 0 && widget.rect.height > 0;
}

/**
 * Sorts boxes top-to-bottom, then left-to-right. Boxes whose tops are close
 * (within 60% of the smaller height) count as one row. Rects are PDF points,
 * bottom-left origin, so a higher top means higher on the page.
 */
export function readingOrder<T>(items: T[], rectOf: (item: T) => Rect): T[] {
  const sorted = [...items].sort((a, b) => {
    const ra = rectOf(a);
    const rb = rectOf(b);
    return (rb.y + rb.height) - (ra.y + ra.height) || ra.x - rb.x;
  });
  const rows: { top: number; height: number; items: T[] }[] = [];
  for (const item of sorted) {
    const rect = rectOf(item);
    const top = rect.y + rect.height;
    const row = rows[rows.length - 1];
    if (row && Math.abs(row.top - top) <= ROW_TOLERANCE * Math.min(row.height, rect.height)) {
      row.items.push(item);
      row.height = Math.min(row.height, rect.height);
    } else {
      rows.push({ top, height: rect.height, items: [item] });
    }
  }
  return rows.flatMap(row => row.items.sort((a, b) => rectOf(a).x - rectOf(b).x));
}

/**
 * Builds page groups in page order, plus an "Other" group (pageIndex null)
 * for fields without a placeable box. Linked fields appear once per box;
 * a radio group appears once, at its first box. Push buttons are left out.
 */
export function buildInventory(fields: FormFieldInfo[]): InventoryGroup[] {
  const byPage = new Map<number, InventoryEntry[]>();
  const other: InventoryEntry[] = [];
  for (const field of fields) {
    if (field.type === 'button') continue;
    const widgets = field.widgets ?? [];
    const boxes = widgets.map((widget, index) => ({ widget, index })).filter(({ widget }) => placeable(widget));
    const linkedCount = field.type === 'radio' ? 1 : Math.max(1, widgets.length);
    const linked = field.type !== 'radio' && (field.linked ?? widgets.length > 1);
    if (boxes.length === 0) {
      other.push({ key: entryKey(field.name, -1), field, name: field.name, widgetIndex: -1, pageIndex: null, linked, linkedCount });
      continue;
    }
    const shown = field.type === 'radio' ? [readingOrder(boxes, box => box.widget.rect)[0]] : boxes;
    for (const { widget, index } of shown) {
      const entry: InventoryEntry = {
        key: entryKey(field.name, index), field, name: field.name, widgetIndex: index,
        pageIndex: widget.pageIndex, rect: widget.rect, linked, linkedCount,
      };
      byPage.set(widget.pageIndex, [...(byPage.get(widget.pageIndex) ?? []), entry]);
    }
  }
  const groups: InventoryGroup[] = [...byPage.entries()]
    .sort(([a], [b]) => a - b)
    .map(([pageIndex, entries]) => ({
      key: `page-${pageIndex}`,
      pageIndex,
      entries: readingOrder(entries, entry => entry.rect!),
    }));
  if (other.length) groups.push({ key: 'other', pageIndex: null, entries: other });
  return groups;
}

/** True when the box holds an answer. */
export function isFilled(value: string | boolean | undefined) {
  return typeof value === 'boolean' ? value : typeof value === 'string' && value.trim() !== '';
}

/**
 * A readable label from a raw field name: "topmostSubform[0].Page1[0].home_phone[0]"
 * becomes "Home phone", "applicantName" becomes "Applicant name".
 */
export function humanizeFieldName(name: string): string {
  const last = name.split('.').filter(Boolean).pop() ?? name;
  const words = last
    .replace(/\[\d+\]/g, '')
    .replace(/([a-z])([A-Z])/g, (_, lower: string, upper: string) => `${lower} ${upper.toLowerCase()}`)
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!words) return name;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * The tooltip as a label, or undefined when it says nothing. Some form tools
 * write the text "undefined" or "null" into every box's tooltip.
 */
export function usefulTooltip(tooltip: string | undefined): string | undefined {
  const text = tooltip?.trim();
  return text && !/^(undefined|null|none)$/i.test(text) ? text : undefined;
}

export function fieldLabel(field: Pick<FormFieldInfo, 'name' | 'tooltip'>) {
  return usefulTooltip(field.tooltip) || humanizeFieldName(field.name);
}
