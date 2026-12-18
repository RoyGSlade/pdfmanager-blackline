import type { Box, DocumentAnalysis, PageAnalysis } from '../doc/model';

/** Bold/italic/size of a run of born-digital text, in page points (same frame as the document model). */
export interface StyleRun {
  box: Box;
  bold: boolean;
  italic: boolean;
  /** Font size in points. */
  size: number;
}

/** How a page's words were obtained. */
export type PageKind = 'digital' | 'scan' | 'blank';

/** A page plus what the structure tools need to know about where its words came from. */
export interface StructurePage extends PageAnalysis {
  /**
   * digital: words are the PDF's own text layer.
   * scan: the page is (mostly) one picture; words are from OCR only, any hidden text layer was ignored.
   * blank: no text at all.
   */
  kind: PageKind;
  /** Born-digital pages only: font style per text item. */
  styleRuns?: StyleRun[];
  /** Pictures on the page that do not cover most of it (logos, figures), page points. */
  imageBoxes?: Box[];
}

export interface StructureDoc extends Omit<DocumentAnalysis, 'pages'> {
  pages: StructurePage[];
}

/** One heading found in the document. */
export interface HeadingCandidate {
  /** 1-based physical page index in the PDF. */
  page: number;
  /** Heading text, cleaned (single spaces, no trailing dots or page numbers). */
  text: string;
  /** 1 = part or chapter, 2 = section, 3 = subsection. */
  level: number;
  /** Where it sits on the page, points, origin top-left. */
  box: Box;
  /** 0 to 1: how sure the detector is. */
  confidence: number;
  /** Which signals fired (stable names, for the notes and for debugging). */
  signals: string[];
}

/** Source of headings. The built-in one is a heuristic; WP2 blocks can replace it later. */
export interface HeadingSource {
  readonly name: string;
  detect(pages: readonly StructurePage[]): HeadingCandidate[];
}

/** A table-of-contents entry, nested. */
export interface TocEntry {
  title: string;
  level: number;
  /** 1-based physical page index. */
  page: number;
  /** Page number printed on the page itself, when it could be read (arabic number or roman text). */
  printedPage?: string;
  /** Distance from the page top in points to the heading's top edge (used for the bookmark destination). */
  y?: number;
  children: TocEntry[];
}
