/**
 * Library, archive and printer boilerplate that is never a chapter heading, as ONE short list of general kinds of text.
 * This is the backup signal only: position, size, repetition and closeness to a figure decide first (see headings.ts and toc.ts).
 * Every entry says where that kind of text appears outside this project's corpus. Entries are kept only when removing them
 * changed a result on the held-out files (see NOTES-FIX-books4.md); add one only with such evidence.
 */

const CITY = '(?:new york|boston|london|chicago|philadelphia|cambridge|edinburgh|paris)';

export interface BoilerplateEntry {
  id: string;
  /** Regular-expression source, matched case-insensitively against one text line. */
  pattern: string;
  /** Where this kind of text appears in the wild. */
  where: string;
}

export const BOILERPLATE: BoilerplateEntry[] = [
  { id: 'copyright', pattern: '\\bcopyright\\b', where: 'Title-page verso of any book, report or pamphlet; copyright notices on forms.' },
  { id: 'printer-city', pattern: `\\b(?:publishers?|press|printers?)\\b[ ,.]*\\b${CITY}\\b|\\b${CITY}\\b[ ,.:]*.{0,40}\\b(?:publishers?|press|printers?)\\b`, where: 'Publisher/printer and place: the imprint at the foot of a title page, nineteenth century to today.' },
  { id: 'price', pattern: '\\d+\\s*cents?\\b', where: 'Cover price on pamphlets, circulars and bulletins ("10 cents a copy").' },
  { id: 'gpo', pattern: '\\b(?:government )?printing office\\b', where: 'Imprint of government publications in any country that has a state printer.' },
  { id: 'advance-copy', pattern: '\\badvance copy\\b', where: 'Pre-publication stamps on proofs and review copies.' },
  { id: 'library-slip', pattern: '\\bdate due\\b|\\buniversity libraries\\b', where: 'Borrowing slips and library ownership stamps pasted in or printed on scanned books.' },
  { id: 'archive-notice', pattern: '\\bhistoric[,.]?\\s+archive[d]?\\b|\\bdo not assume content\\b', where: 'Disclaimers that archives and agencies add to old documents they host.' },
  { id: 'microfilm-target', pattern: '\\bbibliographic irregularities\\b|\\bintentional second exposure\\b', where: 'Preservation microfilm targets photographed before and between volumes in library microfilming (the microfilm itself is a convention of national libraries and archives worldwide).' },
  { id: 'imprint-company', pattern: "^[\\p{L}.&' ]{2,40}\\b(?:corporation|company|co\\.|inc\\.?|ltd\\.?)\\W*$", where: 'Publisher or company name at the foot of a title page or letterhead ("ACME CORPORATION"); the name ends the line.' },
  { id: 'street-address', pattern: '\\b\\d{1,5}\\s+\\p{L}+\\s+(?:street|avenue|ave\\.?|road|boulevard)\\b', where: 'Street address in a letterhead, imprint or advertisement.' },
  { id: 'postal-zone', pattern: '\\b\\p{L}+\\s+\\d{1,3},?\\s*d\\.?\\s*c?\\b', where: 'City and postal zone of a letterhead ("Washington 25, D. C."), US federal documents.' },
  { id: 'library-stamp', pattern: '\\bpublic library\\b|\\breference department\\b', where: 'Ownership stamps of public libraries on scanned books.' },
];

let active = BOILERPLATE;

/** Test hook: use only these entries (used by the ablation check that decides which entries stay). */
export function useBoilerplate(entries: readonly BoilerplateEntry[]): void {
  active = [...entries];
  compiled = undefined;
}

let compiled: RegExp | undefined;

/** True when a line is library, archive or printer boilerplate. */
export function isBoilerplate(text: string): boolean {
  compiled ??= new RegExp(active.map(e => `(?:${e.pattern})`).join('|') || '(?!)', 'iu');
  return compiled.test(text);
}
