import type { PDFPageProxy } from 'pdfjs-dist';
import { fromPixelBox, meanConfidence, toPixelBox, type Box, type Word } from '../doc/model';
import { renderPageToCanvas } from '../platform/render';
import type { OcrWorker, OcrWorkerOptions, Platform, PlatformCanvas, RawOcrLine } from '../platform/types';

/** Tesseract page segmentation modes worth naming. Any number 0-13 is accepted. */
export const PSM = {
  OSD_ONLY: 0,
  AUTO_OSD: 1,
  AUTO_NO_OSD: 2,
  AUTO: 3,
  SINGLE_COLUMN: 4,
  SINGLE_BLOCK_VERTICAL: 5,
  SINGLE_BLOCK: 6,
  SINGLE_LINE: 7,
  SINGLE_WORD: 8,
  CIRCLE_WORD: 9,
  SINGLE_CHAR: 10,
  SPARSE_TEXT: 11,
  SPARSE_TEXT_OSD: 12,
  RAW_LINE: 13,
} as const;

export interface OcrServiceOptions {
  /** Most workers to run at once. Default min(cores - 1, 4), at least 1. */
  maxWorkers?: number;
  /** Forwarded to each worker for progress messages. */
  onProgress?: OcrWorkerOptions['onProgress'];
  /** Number of CPU cores, for tests; defaults to the host's. */
  cores?: number;
}

export interface OcrRequest {
  /** Tesseract page segmentation mode (0-13). Default 3. */
  psm?: number;
  /** Only read this rectangle (page points, origin top-left). Words keep full-page coordinates. */
  crop?: Box;
}

export interface OcrPageRequest extends OcrRequest {
  /** Render resolution. Default 300. */
  dpi?: number;
}

export interface OcrPageResult {
  /** Words in page points, origin top-left, source 'ocr'. */
  words: Word[];
  /** Resolution the page was rendered and read at. */
  dpi: number;
  /** Page segmentation mode used. */
  psm: number;
  /** Mean word confidence 0-100 (0 when no words). */
  meanConfidence: number;
}

export interface OcrService {
  /** Number of workers allowed. */
  readonly maxWorkers: number;
  /** Reads a canvas rendered at `dpi`; returns words in page points. */
  recognizeCanvas(canvas: PlatformCanvas, dpi: number, request?: OcrRequest): Promise<Word[]>;
  /** Renders a PDF.js page at the chosen DPI and reads it. */
  ocrPage(page: PDFPageProxy, request?: OcrPageRequest): Promise<OcrPageResult>;
  /** Stops every worker. The service can be used again afterwards (workers restart on demand). */
  close(): Promise<void>;
}

/** Default pool cap: one less than the cores, never more than 4, never less than 1. */
export function defaultWorkerCount(cores: number): number {
  return Math.max(1, Math.min(cores - 1, 4));
}

/** Converts Tesseract lines (pixels) to Words (points). Exported for tests and other packages. */
export function linesToWords(lines: RawOcrLine[], dpi: number): Word[] {
  const words: Word[] = [];
  for (const line of lines) {
    for (const w of line.words) {
      const x = (w.x0 + w.x1) / 2;
      let baselinePx = w.y1;
      const b = line.baseline;
      if (b) {
        baselinePx = b.x1 === b.x0 ? b.y0 : b.y0 + ((b.y1 - b.y0) * (x - b.x0)) / (b.x1 - b.x0);
      }
      const box = fromPixelBox({ x: w.x0, y: w.y0, w: w.x1 - w.x0, h: w.y1 - w.y0 }, dpi);
      words.push({
        text: w.text,
        box: { x: r3(box.x), y: r3(box.y), w: r3(box.w), h: r3(box.h) },
        confidence: Math.max(0, Math.min(100, w.confidence)),
        baseline: r3((baselinePx * 72) / dpi),
        source: 'ocr',
      });
    }
  }
  return words;
}

/** Creates the OCR service. Workers start on first use and are reused. */
export function createOcrService(platform: Platform, options: OcrServiceOptions = {}): OcrService {
  const cores = options.cores ?? (typeof navigator !== 'undefined' && navigator.hardwareConcurrency ? navigator.hardwareConcurrency : 4);
  const max = Math.max(1, options.maxWorkers ?? defaultWorkerCount(cores));
  const all: OcrWorker[] = [];
  const idle: OcrWorker[] = [];
  const waiters: Array<(w: OcrWorker) => void> = [];
  let starting = 0;

  async function acquire(): Promise<OcrWorker> {
    const free = idle.pop();
    if (free) return free;
    if (all.length + starting < max) {
      starting++;
      try {
        const worker = await platform.createOcrWorker({ onProgress: options.onProgress });
        all.push(worker);
        return worker;
      } finally {
        starting--;
      }
    }
    return new Promise<OcrWorker>(resolve => waiters.push(resolve));
  }

  function release(worker: OcrWorker) {
    const next = waiters.shift();
    if (next) next(worker); else idle.push(worker);
  }

  async function recognizeCanvas(canvas: PlatformCanvas, dpi: number, request: OcrRequest = {}): Promise<Word[]> {
    const psm = request.psm ?? PSM.AUTO;
    let rect: { x: number; y: number; w: number; h: number } | undefined;
    if (request.crop) {
      const px = toPixelBox(request.crop, dpi);
      const x = Math.max(0, px.x);
      const y = Math.max(0, px.y);
      const w = Math.min(canvas.width, px.x + px.w) - x;
      const h = Math.min(canvas.height, px.y + px.h) - y;
      if (w < 1 || h < 1) return [];
      rect = { x, y, w, h };
    }
    // tesseract.js's own `rectangle` option misreads wide crops, so crop the pixels ourselves.
    const source = rect ? platform.cropCanvas(canvas, rect) : canvas;
    const worker = await acquire();
    try {
      const words = linesToWords(await worker.recognize(source, { psm }), dpi);
      if (!rect) return words;
      const dx = (rect.x * 72) / dpi;
      const dy = (rect.y * 72) / dpi;
      return words.map(w => ({ ...w, box: { ...w.box, x: r3(w.box.x + dx), y: r3(w.box.y + dy) }, baseline: r3(w.baseline + dy) }));
    } finally {
      release(worker);
    }
  }

  return {
    maxWorkers: max,
    recognizeCanvas,
    async ocrPage(page, request = {}) {
      const dpi = request.dpi ?? 300;
      const psm = request.psm ?? PSM.AUTO;
      const canvas = await renderPageToCanvas(platform, page, dpi);
      const words = await recognizeCanvas(canvas, dpi, request);
      return { words, dpi, psm, meanConfidence: meanConfidence(words) };
    },
    async close() {
      const workers = all.splice(0);
      idle.length = 0;
      await Promise.all(workers.map(w => w.terminate().catch(() => {})));
    },
  };
}

function r3(n: number): number {
  return Math.round(n * 1000) / 1000;
}
