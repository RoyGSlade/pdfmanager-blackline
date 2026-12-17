/**
 * The document-kind choice shared by every tool whose engine takes a kind (Read as text, Page layout, Read aloud, Batch).
 * "Auto" is the engine's own guess (guessKind, called once with its existing signature); the person can pick another kind and the run uses it.
 */
import { guessKind, layoutPages, relayout, type LaidOutPage } from '../../../engine/layout/document';
import type { PageKind } from '../../../engine/layout/page';
import * as documentModule from '../../../engine/layout/document';
import { openPdf, platform } from './shared';
import type { OptionDef, InputFile } from './tools';
import type { ToolOptions } from './types';

export type ChosenKind = PageKind;

export const KIND_WORDS: Record<string, string> = {
  newspaper: 'a newspaper', book: 'a book', paper: 'a paper or report', manual: 'a manual or instructions',
};

export const KIND_OPTION: OptionDef = {
  id: 'kind', label: 'What kind of document is it?', kind: 'select', default: 'auto',
  choices: [
    { value: 'auto', label: 'Auto' },
    { value: 'newspaper', label: 'Newspaper' },
    { value: 'book', label: 'Book' },
    { value: 'paper', label: 'Paper or report' },
    { value: 'manual', label: 'Manual or instructions' },
  ],
  help: 'Auto looks at the pages and decides. If it gets it wrong, pick the kind yourself and the tool will use it.',
};

export function chosenKind(options: ToolOptions): ChosenKind {
  const v = typeof options.kind === 'string' ? options.kind : 'auto';
  return (['newspaper', 'book', 'paper', 'manual'] as const).includes(v as 'book') ? (v as ChosenKind) : 'auto';
}

/** An optional reason from the engine, when its guesser offers one (tolerates it being absent). */
function guessReason(pages: readonly LaidOutPage[]): string | undefined {
  const fn = (documentModule as unknown as Record<string, unknown>).guessKindReason;
  if (typeof fn !== 'function') return undefined;
  try { const r = (fn as (p: readonly LaidOutPage[]) => unknown)(pages); return typeof r === 'string' && r ? r : undefined; } catch { return undefined; }
}

export interface KindDecision {
  kind: Exclude<PageKind, 'auto'>;
  /** What Auto would have picked. */
  guess: Exclude<PageKind, 'auto'>;
  /** Plain words for the result page. */
  note: string;
  pages: LaidOutPage[];
}

/** Lays the pages out again with the chosen kind, or with the guess when the choice is Auto. */
export function decideKind(laid: LaidOutPage[], choice: ChosenKind, extra: { columnGrid?: boolean } = {}): KindDecision {
  const guess = guessKind(laid);
  const kind = choice === 'auto' ? guess : choice;
  const reason = choice === 'auto' ? guessReason(laid) : undefined;
  const note = choice === 'auto' ? `Auto: looks like ${KIND_WORDS[guess]}${reason ? ` (${reason})` : ''}` : `You chose ${KIND_WORDS[kind]}${kind === guess ? '' : `; Auto would have said ${KIND_WORDS[guess]}`}`;
  return { kind, guess, note, pages: relayout(laid, kind, extra) };
}

/** Quick look for the picker: guess from the text layer of up to three pages. Scans are not read here (that needs OCR), so they say so. */
export async function previewKind(files: InputFile[], signal: AbortSignal): Promise<Record<string, string>> {
  if (files.length !== 1) return {};
  const doc = await openPdf(files[0].bytes);
  try {
    const n = doc.numPages;
    const pick = [...new Set([1, Math.ceil(n / 2), n])].filter(x => x >= 1 && x <= n);
    const laid = await layoutPages(doc, platform, { pages: pick, ocr: 'off', imageEvidence: false });
    if (signal.aborted) return {};
    if (laid.some(p => p.analysis.words.length < 10)) return { kind: 'decided when it is read (some pages are scans)' };
    return { kind: `looks like ${KIND_WORDS[guessKind(laid)]}` };
  } finally { await doc.loadingTask.destroy(); }
}
