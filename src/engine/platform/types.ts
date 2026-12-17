import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { PageImage } from '../doc/model';

/** A drawable surface. Concrete type differs per platform; engine code treats it as opaque except width/height. */
export interface PlatformCanvas {
  width: number;
  height: number;
  /** 2D context usable by PDF.js `page.render`. */
  getContext(type: '2d'): unknown;
}

/** One recognised line as Tesseract reports it, in pixels of the image given. */
export interface RawOcrLine {
  words: { text: string; x0: number; y0: number; x1: number; y1: number; confidence: number }[];
  /** Baseline segment in image pixels, absent when Tesseract found none. */
  baseline?: { x0: number; y0: number; x1: number; y1: number };
}

export interface RecognizeOptions {
  /** Tesseract page segmentation mode number (0-13). Default 3 (auto). */
  psm?: number;
}

/** One Tesseract worker, English model bundled. */
export interface OcrWorker {
  recognize(canvas: PlatformCanvas, options?: RecognizeOptions): Promise<RawOcrLine[]>;
  terminate(): Promise<void>;
}

export interface OcrWorkerOptions {
  /** Called with a status string and 0-1 progress while loading or reading. */
  onProgress?: (status: string, progress: number) => void;
  /** Recogniser: 'tesseract' (default) or 'paddle' (Node only; models from local files). The PDFM_OCR_ENGINE variable sets the default. */
  engine?: 'tesseract' | 'paddle';
}

/**
 * Everything the engine needs from its host: a canvas, PDF.js, Tesseract.
 * The React app uses `browserPlatform`; the CLI and tests use `nodePlatform`.
 * No network: all assets are bundled.
 */
export interface Platform {
  readonly name: 'browser' | 'node';
  /** Creates a blank canvas of the given pixel size. */
  createCanvas(width: number, height: number): PlatformCanvas;
  /** Copies a pixel rectangle of `canvas` into a new canvas of that size. */
  cropCanvas(canvas: PlatformCanvas, rect: { x: number; y: number; w: number; h: number }): PlatformCanvas;
  /** Wraps a canvas as a PageImage at the dpi it was rendered with (lazy pixel access). */
  canvasToImage(canvas: PlatformCanvas, dpi: number): PageImage;
  /** Encodes the canvas as PNG bytes. */
  canvasToPng(canvas: PlatformCanvas): Promise<Uint8Array>;
  /** Opens a PDF from bytes. Throws PdfOpenError for damaged or unreadable files. */
  loadPdf(bytes: Uint8Array): Promise<PDFDocumentProxy>;
  /** Starts a Tesseract worker with the bundled English model. */
  createOcrWorker(options?: OcrWorkerOptions): Promise<OcrWorker>;
}

/** Clean error for unreadable PDFs (no stack noise for the CLI). */
export class PdfOpenError extends Error {
  readonly kind: 'damaged' | 'encrypted' | 'unreadable';
  constructor(kind: 'damaged' | 'encrypted' | 'unreadable', message: string) {
    super(message);
    this.name = 'PdfOpenError';
    this.kind = kind;
  }
}

/** Maps a PDF.js loading error to a PdfOpenError. */
export function toPdfOpenError(error: unknown): PdfOpenError {
  const name = (error as { name?: string })?.name ?? '';
  const message = (error as { message?: string })?.message ?? String(error);
  if (name === 'PasswordException') return new PdfOpenError('encrypted', 'The PDF is password protected.');
  if (name === 'InvalidPDFException' || name === 'FormatError' || name === 'MissingPDFException' || /Invalid PDF|XRef|trailer|end of file|Missing/i.test(message)) {
    return new PdfOpenError('damaged', `The PDF is damaged or cut off (${message}).`);
  }
  return new PdfOpenError('unreadable', `The PDF could not be opened (${message}).`);
}

export type { PDFDocumentProxy, PDFPageProxy };
