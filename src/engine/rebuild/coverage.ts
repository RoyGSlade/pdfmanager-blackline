// Proves the rebuilt form still holds every line of the original's text.
import type { SourceLine } from './extract';
import { allBlocks, blockFieldNames, blockTexts, normalizeText, type Block, type RebuiltForm } from './model';

export interface CoverageReport {
  /** True when every text line is in exactly one block, unchanged. */
  ok: boolean;
  /** Text lines checked (repeated page headers not included). */
  total: number;
  /** Lines no block holds. */
  missing: SourceLine[];
  /** Lines more than one block claims. */
  duplicated: { line: SourceLine; count: number }[];
  /** Lines whose block no longer contains their words (edited). */
  changed: SourceLine[];
  /** Repeated page headers, footers and page numbers left out on purpose. */
  omitted: SourceLine[];
  /** Form fields from the original that no block uses. */
  missingFields: string[];
}

export function coverage(form: RebuiltForm, lines: SourceLine[]): CoverageReport {
  const owners = new Map<string, Block[]>();
  for (const block of allBlocks(form)) {
    for (const id of new Set(block.sourceIds)) owners.set(id, [...(owners.get(id) ?? []), block]);
  }
  const report: CoverageReport = { ok: true, total: 0, missing: [], duplicated: [], changed: [], omitted: [], missingFields: [] };
  const blockText = new Map<Block, string>();
  const textOf = (block: Block) => {
    let text = blockText.get(block);
    if (text === undefined) {
      text = normalizeText(blockTexts(block).join(' '));
      blockText.set(block, text);
    }
    return text;
  };

  for (const line of lines) {
    if (!line.text.trim()) continue;
    const found = owners.get(line.id) ?? [];
    if (line.repeat && !found.length) {
      report.omitted.push(line);
      continue;
    }
    report.total += 1;
    if (!found.length) report.missing.push(line);
    else if (found.length > 1) report.duplicated.push({ line, count: found.length });
    else if (!containsLine(textOf(found[0]), line.text)) report.changed.push(line);
  }

  const used = new Set(allBlocks(form).flatMap(blockFieldNames));
  const expected = new Set(lines.flatMap(line => line.items.flatMap(item => (item.kind !== 'text' && item.fieldName ? [item.fieldName] : []))));
  report.missingFields = [...expected].filter(name => !used.has(name));
  report.ok = !report.missing.length && !report.duplicated.length && !report.changed.length;
  return report;
}

/**
 * True when a block's text holds every word of the line, in order. Words the
 * block adds in between (an option name the page never printed) are allowed;
 * a word left out or changed is not.
 */
export function containsLine(blockText: string, lineText: string) {
  return matchWords(wordsOf(blockText), wordsOf(lineText)) >= 0;
}

export const wordsOf = (text: string) => normalizeText(text).split(' ').filter(Boolean);

/**
 * Finds the line's words, in order, in the block's words from `start` on.
 * Returns the index just past the last matched word, or -1.
 */
export function matchWords(hay: string[], needle: string[], start = 0) {
  let at = start;
  for (const word of needle) {
    while (at < hay.length && !sameWord(hay[at], word)) at += 1;
    if (at >= hay.length) return -1;
    at += 1;
  }
  return at;
}

/** Equal, or one half of a word hyphenated across two lines ("employ-" + "ment"). */
function sameWord(blockWord: string, lineWord: string) {
  if (blockWord === lineWord) return true;
  if (lineWord.endsWith('-') && blockWord.startsWith(lineWord)) return true;
  const cut = blockWord.length - lineWord.length - 1;
  return cut > 0 && blockWord[cut] === '-' && blockWord.endsWith(lineWord);
}
