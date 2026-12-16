// Choosing the signature tool on purpose, as opposed to the left rail's Sign
// button, which always switches to it. Sign mode should open on filling boxes
// (or text), so ContextStrip undoes a switch to the signature tool unless one
// of our own buttons asked for it here first, in the same update.

let requested: string | null = null;

/** Call right before switching to a stamp tool on purpose. Only when the tool actually changes. */
export function requestSignTool(tool: string): void {
  requested = tool;
}

/** True once if `tool` was asked for; clears the request either way. */
export function takeSignToolRequest(tool: string): boolean {
  const asked = requested === tool;
  requested = null;
  return asked;
}

/** One signature box to sign, from the form panel or the page. */
export interface SignBoxRequest {
  pageId: string;
  name: string;
  widgetIndex: number;
}

type Listener = (request: SignBoxRequest) => void;
const listeners = new Set<Listener>();

/** Asks the page view to put a signature in a signature box (it opens the dialog if none is ready). */
export function requestSignBox(request: SignBoxRequest) {
  for (const listener of listeners) listener(request);
}

export function onSignBoxRequest(listener: Listener) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
