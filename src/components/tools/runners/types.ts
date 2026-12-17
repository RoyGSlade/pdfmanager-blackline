/** Shapes shared by every tool in the Tools hub. */
export interface ToolContext {
  signal: AbortSignal;
  /** Plain-words status, optionally with 0..1 progress. */
  progress(label: string, value?: number): void;
}

export interface ToolFile {
  name: string;
  data: Uint8Array | string;
  mime: string;
}

export interface ToolCheck {
  label: string;
  ok: boolean;
  detail?: string;
}

/** What a tool run proves: what changed, a download, a check result. */
export interface ToolResult {
  headline: string;
  checks: ToolCheck[];
  files: ToolFile[];
  /** Text shown in a scrollable box (first part of the output). */
  preview?: string;
  /** Small before and after numbers. */
  numbers?: { label: string; before?: string; after: string }[];
  /** A table of rows (first row is the header). */
  table?: string[][];
  /** True when the tool refused to write anything (e.g. a redaction that failed its own proof). */
  refused?: boolean;
}

export type OptionValue = string | boolean;
export type ToolOptions = Record<string, OptionValue>;

export class CancelledError extends Error {
  constructor() { super('Cancelled.'); this.name = 'CancelledError'; }
}

export function throwIfCancelled(signal: AbortSignal): void {
  if (signal.aborted) throw new CancelledError();
}

/** Resolves with the work, or rejects as soon as the signal aborts (the work is left to finish unseen). */
export function raceAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new CancelledError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new CancelledError());
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(v => { signal.removeEventListener('abort', onAbort); resolve(v); }, e => { signal.removeEventListener('abort', onAbort); reject(e); });
  });
}

export function stemOf(name: string): string {
  return name.replace(/\.pdf$/i, '');
}

export function parsePages(spec: string, max: number): number[] | undefined {
  const text = spec.trim();
  if (!text) return undefined;
  const set = new Set<number>();
  for (const part of text.split(',')) {
    const m = /^\s*(\d+)(?:\s*-\s*(\d+))?\s*$/.exec(part);
    if (!m) throw new Error('Pages look like 1-3,5.');
    const a = Number(m[1]);
    const b = m[2] === undefined ? a : Number(m[2]);
    if (a < 1 || b < a) throw new Error('Pages start at 1 and ranges go up.');
    for (let p = a; p <= Math.min(b, max); p++) set.add(p);
  }
  const list = [...set].sort((x, y) => x - y);
  if (!list.length) throw new Error(`This PDF has ${max} page(s); those pages are outside it.`);
  return list;
}
