/**
 * Alphabetical grouping of index / catalog entries into letter sections with
 * a duplicate and gap report. Order inside a letter is the sort key (articles
 * and punctuation ignored); the report also says where the SOURCE order broke
 * the alphabet (usually an OCR slip in the first letters).
 */
import type { IndexEntry, PageRef } from './indexEntries';

export interface GroupedEntry {
  heading: string;
  sortKey: string;
  pages: PageRef[];
  subEntries: GroupedEntry[];
  sourcePage: number;
  /** Set on the flat copy of a sub-entry (see flattenSubEntries): the parent heading it was printed under. */
  parent?: string;
}

export interface LetterGroup {
  /** "A".."Z", or "#" for entries that do not start with a letter. */
  letter: string;
  entries: GroupedEntry[];
}

export interface DuplicateReport {
  /** Same heading and the same page references. */
  exact: Array<{ heading: string; count: number; sourcePages: number[] }>;
  /** Same heading with different page references (possible merge). */
  sameHeading: Array<{ heading: string; count: number; pages: string[] }>;
}

export interface GroupReport {
  entryCount: number;
  letters: string[];
  /** Letters between the first and last letter present that have no entries. */
  missingLetters: string[];
  duplicates: DuplicateReport;
  /** Places where the source order went backwards inside one alphabetical run. */
  outOfOrder: Array<{ before: string; after: string; sourcePage: number }>;
  /** Number of alphabetical runs found in the source (1 for a plain index, 2 for authors + subjects). */
  runs: number;
  /** Entries without any page reference. */
  withoutPageRefs: number;
  /** Page refs outside [1, maxPage] when maxPage is given. */
  pageRefsOutOfRange: number;
}

export interface GroupedIndex {
  groups: LetterGroup[];
  report: GroupReport;
}

const ARTICLES = /^(?:the|a|an|le|la|les|der|die|das)\s+/i;

/** Sort key: lower case, no diacritics, no leading quote or article, letters and digits only. */
export function sortKey(heading: string): string {
  let t = heading.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  t = t.replace(/^[^a-z0-9]+/, '');
  t = t.replace(ARTICLES, '');
  return t.replace(/[^a-z0-9 ]+/g, '').replace(/\s+/g, ' ').trim();
}

function letterOf(key: string): string {
  const c = key.charAt(0).toUpperCase();
  return /[A-Z]/.test(c) ? c : '#';
}

function toGrouped(e: IndexEntry): GroupedEntry {
  return { heading: e.heading, sortKey: sortKey(e.heading), pages: e.pages, subEntries: e.subEntries.map(toGrouped), sourcePage: e.sourcePage };
}

const refsText = (e: { pages: PageRef[] }) => e.pages.map(p => p.text).join(',');

/** Groups entries A to Z. Input order is the source reading order. */
export function groupAlphabetically(entries: readonly IndexEntry[], options: { maxPage?: number; dedupe?: boolean } = {}): GroupedIndex {
  let items = entries.map(toGrouped).filter(e => e.sortKey.length > 0);

  // Source order check, before sorting.
  const outOfOrder: GroupReport['outOfOrder'] = [];
  let runs = items.length ? 1 : 0;
  for (let i = 1; i < items.length; i++) {
    const a = items[i - 1], b = items[i];
    const la = letterOf(a.sortKey), lb = letterOf(b.sortKey);
    if (la !== '#' && lb !== '#' && la.charCodeAt(0) - lb.charCodeAt(0) >= 8) {
      // A new alphabet starts only if the entries after the drop stay low (one stray OCR entry is just out of order).
      const next = items[i + 1] ? letterOf(items[i + 1].sortKey) : lb;
      if (next === '#' || Math.abs(next.charCodeAt(0) - lb.charCodeAt(0)) <= 4) { runs++; continue; }
      outOfOrder.push({ before: a.heading, after: b.heading, sourcePage: b.sourcePage });
      continue;
    }
    if (a.sortKey > b.sortKey && la !== lb) outOfOrder.push({ before: a.heading, after: b.heading, sourcePage: b.sourcePage });
  }

  // Duplicates.
  const byKey = new Map<string, GroupedEntry[]>();
  for (const e of items) {
    const list = byKey.get(e.sortKey) ?? [];
    list.push(e);
    byKey.set(e.sortKey, list);
  }
  const exact: DuplicateReport['exact'] = [];
  const same: DuplicateReport['sameHeading'] = [];
  const drop = new Set<GroupedEntry>();
  for (const list of byKey.values()) {
    if (list.length < 2) continue;
    const refSets = new Map<string, GroupedEntry[]>();
    for (const e of list) {
      const k = refsText(e);
      refSets.set(k, [...(refSets.get(k) ?? []), e]);
    }
    for (const group of refSets.values()) {
      if (group.length > 1) {
        exact.push({ heading: group[0].heading, count: group.length, sourcePages: group.map(g => g.sourcePage) });
        for (const extra of group.slice(1)) drop.add(extra);
      }
    }
    if (refSets.size > 1) same.push({ heading: list[0].heading, count: list.length, pages: [...refSets.keys()] });
  }
  if (options.dedupe) items = items.filter(e => !drop.has(e));

  // Group and sort.
  const buckets = new Map<string, GroupedEntry[]>();
  for (const e of items) {
    const l = letterOf(e.sortKey);
    buckets.set(l, [...(buckets.get(l) ?? []), e]);
  }
  const letters = [...buckets.keys()].filter(l => l !== '#').sort();
  const order = [...letters, ...(buckets.has('#') ? ['#'] : [])];
  const groups: LetterGroup[] = order.map(l => ({
    letter: l,
    entries: buckets.get(l)!.sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : (a.pages[0]?.from ?? 0) - (b.pages[0]?.from ?? 0))),
  }));

  const missing: string[] = [];
  if (letters.length) {
    for (let c = letters[0].charCodeAt(0); c <= letters[letters.length - 1].charCodeAt(0); c++) {
      const l = String.fromCharCode(c);
      if (!buckets.has(l)) missing.push(l);
    }
  }
  const all = items.flatMap(e => [e, ...e.subEntries]);
  return {
    groups,
    report: {
      entryCount: items.length,
      letters,
      missingLetters: missing,
      duplicates: { exact, sameHeading: same },
      outOfOrder,
      runs,
      withoutPageRefs: all.filter(e => e.pages.length === 0).length,
      pageRefsOutOfRange: options.maxPage ? all.reduce((s, e) => s + e.pages.filter(p => p.from < 1 || p.from > options.maxPage! || (p.to !== undefined && p.to > options.maxPage!)).length, 0) : 0,
    },
  };
}

/** Markdown view of a grouped index: "## A" sections, one bullet per entry. */
export function groupsToMarkdown(grouped: GroupedIndex): string {
  const lines: string[] = [];
  for (const g of grouped.groups) {
    lines.push(`## ${g.letter}`, '');
    for (const e of g.entries) {
      lines.push(`- ${e.heading}${e.pages.length ? ', ' + e.pages.map(p => p.text).join(', ') : ''}`);
      for (const s of e.subEntries) lines.push(`  - ${s.heading}${s.pages.length ? ', ' + s.pages.map(p => p.text).join(', ') : ''}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

/** The heading a sub-entry hangs from: the parent, or only the part before a colon ("Author: Title") or a dash ("Topic—Aspect"). */
function parentStem(heading: string): string {
  const colon = /^(.{3,}?):\s+\S/.exec(heading);
  const dash = /^([^—]{3,}?)\s*—\s*\S/.exec(heading);
  const stem = colon ? colon[1] : dash ? dash[1] : heading;
  return stem.replace(/[\s,;:.\-–—]+$/, '');
}

/**
 * Adds, right after each entry, a flat copy of every sub-entry as "Parent—Sub" (the way printed indexes
 * are quoted and searched). The nested `subEntries` stay on the parent; the flat copies carry `parent`
 * and no sub-entries of their own. Markdown and CSV keep the nested form.
 */
export function flattenSubEntries(grouped: GroupedIndex): GroupedIndex {
  const flat = (e: GroupedEntry): GroupedEntry[] => {
    const stem = parentStem(e.heading);
    const out: GroupedEntry[] = [e];
    for (const sub of e.subEntries) {
      const tail = sub.heading.replace(/^[\s—–~\-]+/, '').trim();
      if (!tail) continue;
      out.push({ heading: `${stem}—${tail}`, sortKey: sortKey(`${stem} ${tail}`), pages: sub.pages, subEntries: [], sourcePage: sub.sourcePage, parent: e.heading });
    }
    return out;
  };
  return { ...grouped, groups: grouped.groups.map(g => ({ ...g, entries: g.entries.flatMap(flat) })) };
}
