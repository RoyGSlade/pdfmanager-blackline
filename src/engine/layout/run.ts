/** One call from PDF bytes to laid-out pages, with OCR for scans. Used by the CLI commands. */
import type { ReflowPage } from '../reflow/running';
import { createOcrService } from '../ocr/service';
import type { Platform } from '../platform/types';
import { guessKind, layoutPages, relayout, type LaidOutPage, type OcrChoice } from './document';
import type { PageKind } from './page';

export interface RunOptions {
  pages?: number[];
  ocr?: OcrChoice;
  dpi?: number;
  psm?: number;
  /** OCR workers (default 2). */
  workers?: number;
  /** Host core count, passed through to the OCR pool. */
  cores?: number;
  kind?: PageKind;
  imageEvidence?: boolean;
  /** Cut broadsheet pages into blocks from the page image (default off; the layout manifest turns it on). */
  imageBlocks?: boolean;
  /** Newspaper column grid (opt-in). */
  columnGrid?: boolean;
  note?: (message: string) => void;
}

export interface RunResult {
  pageCount: number;
  pages: LaidOutPage[];
  /** The kind used for the layout (guessed when the caller said 'auto'). */
  kind: Exclude<PageKind, 'auto'>;
  /** Pages whose words were OCRed. */
  ocrPages: number;
  /** Pages whose hidden text layer was ignored. */
  hiddenLayersIgnored: number;
}

export async function openAndLayout(platform: Platform, bytes: Uint8Array, options: RunOptions = {}): Promise<RunResult> {
  const doc = await platform.loadPdf(bytes);
  const mode = options.ocr ?? 'auto';
  const ocrService = mode === 'off' ? undefined : createOcrService(platform, { maxWorkers: options.workers ?? 2, cores: options.cores });
  try {
    let pages = await layoutPages(doc, platform, {
      pages: options.pages,
      ocr: mode,
      dpi: options.dpi,
      psm: options.psm,
      ocrService,
      imageEvidence: options.imageEvidence,
      columnGrid: options.columnGrid,
      imageBlocks: options.imageBlocks,
      kind: options.kind,
      onPage: info => options.note?.(`page ${info.pageNumber}: ${info.words} words${info.scanned ? ' (OCR)' : ''}`),
    });
    const kind = options.kind && options.kind !== 'auto' ? options.kind : guessKind(pages);
    if (!options.kind || options.kind === 'auto') pages = relayout(pages, kind, { columnGrid: options.columnGrid });
    else pages = relayout(pages, options.kind, { columnGrid: options.columnGrid });
    return {
      pageCount: doc.numPages,
      pages,
      kind,
      ocrPages: pages.filter(p => p.fromOcr).length,
      hiddenLayersIgnored: pages.filter(p => p.hiddenTextIgnored).length,
    };
  } finally {
    await ocrService?.close();
    await doc.loadingTask.destroy();
  }
}

export function toReflowPages(pages: readonly LaidOutPage[]): ReflowPage[] {
  return pages.map(p => ({ pageNumber: p.analysis.pageNumber, width: p.analysis.width, height: p.analysis.height, blocks: p.layout.blocks }));
}
