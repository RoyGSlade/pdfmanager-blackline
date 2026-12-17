// Keeps the form panel and the page in step: focusing a box on one side
// scrolls the other to it. `focusedField` in the editor context says which
// field is active; this also says which of its boxes and who asked.

export interface FieldFocus {
  name: string;
  /** Which of the field's boxes (index into its widgets). */
  widgetIndex: number;
  origin: 'panel' | 'page';
}

type Listener = (focus: FieldFocus) => void;
const listeners = new Set<Listener>();

export function announceFieldFocus(focus: FieldFocus) {
  for (const listener of listeners) listener(focus);
}

export function onFieldFocus(listener: Listener) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function boxKey(name: string, widgetIndex: number) {
  return `${name}::${widgetIndex}`;
}

function findByAttribute(attribute: string, value: string): HTMLElement | null {
  // Field names can hold any character, so compare values instead of building a selector.
  for (const element of document.querySelectorAll<HTMLElement>(`[${attribute}]`)) {
    if (element.getAttribute(attribute) === value) return element;
  }
  return null;
}

function scrollParent(element: HTMLElement): HTMLElement | null {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const { overflowY, overflowX } = getComputedStyle(parent);
    if (/(auto|scroll)/.test(overflowY + overflowX)) return parent;
  }
  return null;
}

// Element.scrollIntoView also scrolls overflow-hidden ancestors, which shifts
// the whole workbench. Scroll only the nearest scrolling container instead.
function scrollIntoView(element: HTMLElement | null) {
  if (!element) return;
  const container = scrollParent(element);
  if (!container || typeof container.scrollTo !== 'function') return;
  const box = element.getBoundingClientRect();
  const view = container.getBoundingClientRect();
  const top = container.scrollTop + (box.top - view.top) - (view.height - box.height) / 2;
  const fitsAcross = box.left >= view.left && box.right <= view.right;
  const left = fitsAcross
    ? container.scrollLeft
    : container.scrollLeft + (box.left - view.left) - (view.width - box.width) / 2;
  container.scrollTo({ top: Math.max(0, top), left: Math.max(0, left), behavior: 'smooth' });
}

/** Scrolls the page view to one box. Returns false when the box isn't on screen anywhere. */
export function scrollToBox(name: string, widgetIndex: number) {
  const element = findByAttribute('data-field-box', boxKey(name, widgetIndex));
  scrollIntoView(element);
  return !!element;
}

/** Scrolls the form panel to a box's entry (or the field's first entry). */
export function scrollToEntry(name: string, widgetIndex: number) {
  const element = findByAttribute('data-field-entry', boxKey(name, widgetIndex))
    ?? findByAttribute('data-field-name', name);
  scrollIntoView(element);
  return !!element;
}
