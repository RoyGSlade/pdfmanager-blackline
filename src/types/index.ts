// PDFManager (Blackline Workbench) - Core Type Definitions
import type { DocumentInspection } from '../engine/pdfEngine';

export type WorkbenchMode = 'select' | 'form' | 'markup' | 'pages';

export type MarkupTool =
  | 'select'
  | 'text'
  | 'signature'
  | 'image'
  | 'highlight'
  | 'underline'
  | 'strikethrough'
  | 'freehand'
  | 'rectangle'
  | 'line'
  | 'arrow'
  | 'checkmark';

export type FormTool =
  | 'interact'
  | 'signature'
  | 'initials'
  | 'date'
  | 'checkmark'
  | 'crossmark';

export interface SourceDocument {
  sourceId: string;
  fileName: string;
  fileSize: number;
  /** SHA-256 of `bytes`, the working copy every export starts from. */
  sha256: string;
  /**
   * SHA-256 of the file as the user opened it. Differs from `sha256` once the
   * working copy carries box fixes (for example unlinked boxes).
   */
  originalSha256?: string;
  /** Structural box fixes in the working copy (unlinked boxes so far). */
  boxFixes?: number;
  bytes: Uint8Array;
  pageCount: number;
  encrypted: boolean;
  uploadedAt: number;
}

export interface PageNode {
  pageId: string;
  sourceId: string; // references SourceDocument.sourceId or 'blank'
  sourcePageIndex: number; // 0-indexed in source
  rotationDelta: 0 | 90 | 180 | 270;
  width: number; // PDF points (72 pt/in)
  height: number;
  isBlank?: boolean;
  customTitle?: string;
}

export type OverlayType =
  | 'text'
  | 'image'
  | 'signature'
  | 'freehand'
  | 'highlight'
  | 'underline'
  | 'strikethrough'
  | 'rectangle'
  | 'line'
  | 'arrow'
  | 'checkmark'
  | 'crossmark';

export interface Point {
  x: number;
  y: number;
}

export interface OverlayObject {
  id: string;
  pageId: string;
  type: OverlayType;
  // Points from the top-left of the page as displayed (after its own /Rotate
  // and any added rotation), so marks land where they were placed and read
  // upright. The exporter maps them back onto the page.
  x: number;
  y: number;
  width: number;
  height: number;
  rotation?: number;
  zIndex: number;
  
  // Type-specific properties
  text?: string;
  fontSize?: number;
  fontFamily?: string;
  fontColor?: string;
  fontWeight?: 'normal' | 'bold';
  fontStyle?: 'normal' | 'italic';
  textAlign?: 'left' | 'center' | 'right';
  
  fillColor?: string;
  strokeColor?: string;
  strokeWidth?: number;
  opacity?: number;
  
  // For freehand paths or complex vector shapes
  points?: Point[];
  
  // For image / signature
  imageDataUrl?: string;
  assetHash?: string;
  signatureType?: 'drawn' | 'typed' | 'imported';
  signerName?: string;
  signedAt?: number;
}

export interface FormFieldInfo {
  name: string;
  type: 'text' | 'checkbox' | 'radio' | 'dropdown' | 'option' | 'signature' | 'button';
  value: string | boolean;
  options?: string[];
  readOnly?: boolean;
  required?: boolean;
  pageIndex: number;
  rect?: { x: number; y: number; width: number; height: number };
  /** Every place the field shows up. Rects are PDF points, bottom-left origin. */
  widgets?: FormWidgetInfo[];
  /** The field's tooltip (/TU), often the clearest description of the box. */
  tooltip?: string;
  /** Text fields only: the multiline flag is set. */
  multiline?: boolean;
  /** Text fields only: /MaxLen, when set. */
  maxLength?: number;
  /** One name owns several non-radio boxes, so typing in one fills them all. */
  linked?: boolean;
}

/** How a field's current value came to be, for highlighting in the form panel and on the page. */
export type FieldMark =
  | 'proposed'  // auto-fill suggested this value; not applied yet
  | 'autofilled' // auto-fill applied this value; worth a second look
  | 'na';        // "Fill blanks with N/A" put this value here

export interface FormWidgetInfo {
  pageIndex: number;
  rect: { x: number; y: number; width: number; height: number };
  /** For radio buttons: the option this button picks. */
  option?: string;
}

export interface ProjectState {
  version: number;
  projectName: string;
  sources: SourceDocument[];
  pages: PageNode[];
  objects: OverlayObject[];
  formValues: Record<string, string | boolean>;
  selectedPageId: string | null;
  selectedObjectIds: string[];
  activeTool: MarkupTool | FormTool;
  activeMode: WorkbenchMode;
  zoom: number; // 0.5 to 3.0
  fitMode: 'custom' | 'fit-width' | 'fit-page';
  isDirty: boolean;
  lastSavedAt: number | null;
  editCount: number;
}

export interface HistoryEntry {
  pages: PageNode[];
  objects: OverlayObject[];
  formValues: Record<string, string | boolean>;
  /**
   * The working copies at this step. Sources are never mutated (a structural
   * edit such as unlinking swaps in a new SourceDocument), so entries share them.
   */
  sources: SourceDocument[];
  /** The inspection of each source at this step, so undoing an unlink relinks the boxes. */
  inspections: Map<string, DocumentInspection>;
  description: string;
  timestamp: number;
}

export interface ExportSettings {
  format: 'final';
  quality: 'balanced';
  /**
   * true: answers are burned into the page and no boxes remain (the default).
   * false: boxes stay fillable; only possible when the pages are exactly one
   * source's pages in order (see editableExportBlocker).
   */
  flattenForms: boolean;
  pageRange: 'all' | 'current' | 'custom';
  customPages?: number[];
  fileName: string;
}

export interface VerificationReport {
  isValid: boolean;
  pageCount: number;
  byteLength: number;
  sha256: string;
  verifiedAt: number;
  checks: {
    name: string;
    passed: boolean;
    detail: string;
  }[];
}

/** A signature or initials picked in the signature dialog, placed on each click in Sign mode. */
export interface ArmedStamp {
  kind: 'signature' | 'initials';
  dataUrl: string;
  /** Natural size of the image in pixels, for keeping its aspect ratio. */
  pixelWidth: number;
  pixelHeight: number;
  signatureType: 'drawn' | 'typed' | 'imported';
  signerName?: string;
}

export interface SavedSignature {
  id: string;
  title: string;
  dataUrl: string;
  type: 'drawn' | 'typed' | 'imported';
  createdAt: number;
}

export interface SearchMatch {
  pageIndex: number;
  pageId: string;
  text: string;
  matchIndex: number;
}
