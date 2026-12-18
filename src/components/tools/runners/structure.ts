import { readStructure } from '../../../engine/outline/pageSource';
import { openPdf, pdfOps, platform, withOcr } from './shared';
import { throwIfCancelled, type ToolContext } from './types';

export interface StructureRead {
  /** 1-based pages to read; default all. */
  pages?: number[];
  /** Read scans with the full pipeline (headline pass and sparse sweep), as the command line does for bookmarks. About 3 times slower per page. */
  full?: boolean;
  /** Read every page by OCR, not only scans. */
  forceOcr?: boolean;
}

/** Reads a PDF into pages of lines, fonts and images: the input of bookmarks, split, Word and the index viewer. */
export async function structureOf(bytes: Uint8Array, ctx: ToolContext, opts: StructureRead = {}) {
  const doc = await openPdf(bytes);
  try {
    const structure = await withOcr(ctx, service => readStructure(doc, {
      pages: opts.pages, forceOcr: opts.forceOcr, platform: opts.full ? platform : undefined,
      ocrService: service, ops: pdfOps,
      onPage: p => { throwIfCancelled(ctx.signal); ctx.progress(`Read page ${p.pageNumber} of ${doc.numPages}`, p.pageNumber / doc.numPages); },
    }));
    return { structure, pageCount: doc.numPages };
  } finally { await doc.loadingTask.destroy(); }
}
