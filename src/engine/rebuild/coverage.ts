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
  /** Lines more than one block claims, or whose words a block prints a second time. */
  duplicated: { line: SourceLine; count: number }[];
  /**
   * Lines whose block no longer holds their words whole and in order, in words
   * of its own (edited, or the same words claimed by two lines).
   */
  changed: SourceLine[];
  /** Repeated page headers, footers and page numbers left out on purpose. */
  omitted: SourceLine[];
  /** Form fields from the original that no block uses. */
  missingFields: string[];
}

export function coverage(form: RebuiltForm, lines: SourceLine[]): CoverageReport {
  const blocks = allBlocks(form);
  const owners = new Map<string, Block[]>();
  for (const block of blocks) {
    for (const id of new Set(block.sourceIds)) owners.set(id, [...(owners.get(id) ?? []), block]);
  }
  const report: CoverageReport = { ok: true, total: 0, missing: [], duplicated: [], changed: [], omitted: [], missingFields: [] };
  const words = new Map<Block, BlockWords>();
  const wordsOfBlock = (block: Block) => {
    let found = words.get(block);
    if (!found) {
      found = new BlockWords(blockTexts(block));
      words.set(block, found);
    }
    return found;
  };

  const placed: SourceLine[] = [];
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
    // The line's words, whole and in order, in words of its block that no other line uses.
    else if (wordsOfBlock(found[0]).place(line.id, tokensOf(line.text)) >= 0) placed.push(line);
    else report.changed.push(line);
  }

  // Words no line accounts for that print a placed line a second time: the same sentence twice.
  const long = placed.filter(line => tokensOf(line.text).length >= 3);
  for (const block of blocks) {
    for (const run of wordsOfBlock(block).leftovers()) {
      for (const line of long) {
        if (indexOfRun(run.tokens, tokensOf(line.text)) < 0) continue;
        const seen = report.duplicated.find(item => item.line === line);
        if (seen) seen.count += 1;
        else report.duplicated.push({ line, count: 2 });
      }
    }
  }

  const used = new Set(blocks.flatMap(blockFieldNames));
  const expected = new Set(lines.flatMap(line => line.items.flatMap(item => (item.kind !== 'text' && item.fieldName ? [item.fieldName] : []))));
  report.missingFields = [...expected].filter(name => !used.has(name));
  report.ok = !report.missing.length && !report.duplicated.length && !report.changed.length;
  return report;
}

/**
 * Words for matching, split after a hyphen that joins two letters
 * ("employ-ment" -> "employ-", "ment"), so a word hyphenated across two
 * printed lines matches whether or not the lines were joined.
 */
export function tokensOf(text: string): string[] {
  return wordsOf(text).flatMap(word => word.split(/(?<=\p{L}-)(?=\p{L})/u));
}

/** Where `needle` starts inside `hay` as one unbroken run, or -1. */
export function indexOfRun(hay: string[], needle: string[], from = 0) {
  if (!needle.length) return -1;
  outer: for (let at = from; at + needle.length <= hay.length; at += 1) {
    for (let k = 0; k < needle.length; k += 1) if (hay[at + k] !== needle[k]) continue outer;
    return at;
  }
  return -1;
}

/** Words of a block that no line took, within one piece; `start`/`end` index the block's tokens. */
export interface Leftover {
  piece: number;
  start: number;
  end: number;
  /** The run is the whole piece. */
  whole: boolean;
  tokens: string[];
  text: string;
}

/**
 * A block's words, used up as lines are placed in them. Each line has to be
 * one unbroken run of words that no other line uses; it may run across the
 * block's pieces (a question and its options printed on one line). A line is
 * looked for after the previous one first, then anywhere, so lines may sit
 * in another order inside one block ("Date" printed before "Signature").
 */
export class BlockWords {
  readonly tokens: string[] = [];
  /** Which piece (blockTexts entry) each word comes from. */
  readonly piece: number[] = [];
  /** Which word of its piece each token is part of. */
  readonly word: number[] = [];
  /** Whether a space comes before each word in its piece. */
  private readonly spaced: boolean[] = [];
  private readonly starts: number[] = [];
  /** Id of the line each word went to. */
  private readonly owner: (string | undefined)[] = [];
  private cursor = 0;

  constructor(readonly texts: string[]) {
    texts.forEach((text, index) => {
      this.starts.push(this.tokens.length);
      wordsOf(text).forEach((word, at) => {
        word.split(/(?<=\p{L}-)(?=\p{L})/u).forEach((token, part) => {
          this.tokens.push(token);
          this.piece.push(index);
          this.word.push(at);
          this.spaced.push(part === 0);
          this.owner.push(undefined);
        });
      });
    });
    this.starts.push(this.tokens.length);
  }

  /** Where the run would go (see the class comment), without taking it; -1 if nowhere. */
  find(needle: string[]): number {
    if (!needle.length) return -1;
    const free = (at: number) => {
      for (let k = 0; k < needle.length; k += 1) if (this.owner[at + k] !== undefined || this.tokens[at + k] !== needle[k]) return false;
      return true;
    };
    // A run that is exactly whole pieces ("Date" as the date caption) beats the same words inside a longer piece.
    const whole = (at: number) => this.starts.includes(at) && this.starts.includes(at + needle.length);
    const last = this.tokens.length - needle.length;
    for (const [from, exact] of [[this.cursor, true], [this.cursor, false], [0, true], [0, false]] as const) {
      for (let at = from; at <= last; at += 1) if ((!exact || whole(at)) && free(at)) return at;
    }
    return -1;
  }

  /** Takes the line's run of words; returns where it starts, or -1 when it is not there whole. */
  place(id: string, needle: string[]): number {
    const at = this.find(needle);
    if (at < 0) return -1;
    for (let k = 0; k < needle.length; k += 1) this.owner[at + k] = id;
    this.cursor = at + needle.length;
    return at;
  }

  /** Words no line has taken yet. */
  unused(skip: (piece: number) => boolean = () => false) {
    return this.owner.some((id, index) => id === undefined && !skip(this.piece[index]));
  }

  /** Ids of the lines that have words in the given piece. */
  linesIn(piece: number): string[] {
    const ids = new Set<string>();
    for (let index = this.starts[piece]; index < this.starts[piece + 1]; index += 1) {
      const id = this.owner[index];
      if (id) ids.add(id);
    }
    return [...ids];
  }

  /** Runs of words no line took, never across two pieces. */
  leftovers(): Leftover[] {
    const runs: Leftover[] = [];
    let index = 0;
    while (index < this.tokens.length) {
      if (this.owner[index] !== undefined) {
        index += 1;
        continue;
      }
      const piece = this.piece[index];
      const start = index;
      while (index < this.tokens.length && this.owner[index] === undefined && this.piece[index] === piece) index += 1;
      const tokens = this.tokens.slice(start, index);
      const text = tokens.map((token, k) => (k && this.spaced[start + k] ? ` ${token}` : token)).join('');
      runs.push({ piece, start, end: index, whole: start === this.starts[piece] && index === this.starts[piece + 1], tokens, text });
    }
    return runs;
  }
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
