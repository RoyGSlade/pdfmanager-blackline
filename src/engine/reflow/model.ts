/** Reflowed document: what the Markdown, HTML, text and speech outputs are made from. */

export type CalloutLabel = 'WARNING' | 'CAUTION' | 'NOTE' | 'DANGER' | 'IMPORTANT' | 'NOTICE';

export interface StepItem {
  /** Marker as printed, e.g. "3." or "(a)". */
  marker: string;
  /** Numbering family: how nesting is decided. */
  family: 'num.' | 'alpha.' | '(num)' | '(alpha)';
  /** Parsed value of the marker (1 for "a."/"1."). */
  value: number;
  text: string;
  /** Nesting depth, 0 = top. */
  depth: number;
  /** Page of the first line. */
  page: number;
}

export type Element =
  | { kind: 'heading'; level: 1 | 2 | 3 | 4; text: string; page: number }
  | { kind: 'paragraph'; text: string; page: number; blockType: 'body' | 'classified' | 'ad' }
  | { kind: 'step'; item: StepItem }
  | { kind: 'callout'; label: CalloutLabel | null; text: string; page: number }
  | { kind: 'caption'; text: string; page: number }
  | { kind: 'footnote'; text: string; page: number }
  | { kind: 'table'; text: string; page: number }
  | { kind: 'ad'; text: string; page: number }
  | { kind: 'figure'; page: number }
  | { kind: 'pageBreak'; page: number };

export interface ReflowStats {
  pages: number;
  runningLinesDropped: number;
  pageNumbersDropped: number;
  runningHeads: Array<{ zone: 'top' | 'bottom'; key: string; pages: number }>;
  paragraphsJoinedAcrossBreaks: number;
  hyphensJoined: number;
  hyphensKept: number;
  stepsFound: number;
  stepSequenceIssues: string[];
  callouts: number;
}

export interface ReflowDocument {
  elements: Element[];
  stats: ReflowStats;
}
