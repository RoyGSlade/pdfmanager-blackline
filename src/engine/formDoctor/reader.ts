// Browser side of Form Doctor: renders each page, finds its lines, and reads
// its words (from the PDF's own text, or from the image for scans).
import type { PDFPageProxy } from 'pdfjs-dist';
import { getPdfJsDocument, pdfJsAssetOptions } from '../pdfRenderer';
import { findRules, wordsToRuns, type PageLayout, type TextRun } from './layout';
import type { SourceDocument } from '../../types';

export type ReadMode = 'auto' | 'image';
type Scanner = Awaited<ReturnType<typeof import('../spreadsheetOcr').createScanner>>;

/** About 250 dpi: sharp enough for small print without huge canvases. */
const RENDER_SCALE = 250 / 72;

export async function readPageLayouts(
  source: SourceDocument,
  options: { read: ReadMode; preferImageText: boolean },
  signal: AbortSignal,
  onProgress: (label: string, value: number) => void,
): Promise<PageLayout[]> {
  const doc = await getPdfJsDocument(source.sourceId, source.bytes);
  const layouts: PageLayout[] = [];
  let scanner: Scanner | undefined;
  try {
    for (let number = 1; number <= doc.numPages; number += 1) {
      signal.throwIfAborted();
      const step = (label: string, value: number) =>
        onProgress(`${label} · page ${number} of ${doc.numPages}`, (number - 1 + value) / doc.numPages);
      step('Looking at the page', 0);
      const page = await doc.getPage(number);
      const [x0, y0, x1, y1] = page.view;
      const width = x1 - x0;
      const height = y1 - y0;
      const canvas = await render(page, signal);
      try {
        const context = canvas.getContext('2d', { willReadFrequently: true })!;
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
        const scale = canvas.width / width;
        const rules = findRules(pixels, scale, height, x0, y0);

        const native = await nativeText(page);
        const scanned = await hasPageImage(page);
        const useImage = options.read === 'image' || native.length < 3 || (scanned && options.preferImageText);
        let text: TextRun[] = native;
        if (useImage) {
          if (!scanner) {
            step('Loading the scan reader', 0.1);
            const { createScanner } = await import('../spreadsheetOcr');
            scanner = await createScanner(signal, (label, value) => step(label, 0.1 + value * 0.8));
          }
          step('Reading the scan', 0.2);
          text = wordsToRuns(await scanner.readWords(canvas), scale, height, x0, y0);
        }
        layouts.push({ width, height, text, rules });
      } finally {
        canvas.width = canvas.height = 0;
      }
    }
    return layouts;
  } finally {
    await scanner?.close();
  }
}

async function render(page: PDFPageProxy, signal: AbortSignal) {
  const viewport = page.getViewport({ scale: RENDER_SCALE, rotation: 0 });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  // annotationMode 0 hides form boxes so only the printed page is measured.
  const task = page.render({ canvas, viewport, background: '#fff', annotationMode: 0 });
  const cancel = () => task.cancel();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    await task.promise;
    return canvas;
  } catch (error) {
    canvas.width = canvas.height = 0;
    throw error;
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

/** The PDF's own text, as runs in page space. Sideways text is skipped. */
async function nativeText(page: PDFPageProxy): Promise<TextRun[]> {
  const { items } = await page.getTextContent();
  return items.flatMap(item => {
    if (!('str' in item) || !item.str.trim() || item.width <= 0) return [];
    const [a, b, c, d, x, y] = item.transform;
    if (a <= 0 || Math.abs(b) > a * 0.05 || Math.abs(c) > Math.abs(d) * 0.05) return [];
    return [{ text: item.str, x, y, width: item.width, size: item.height || Math.hypot(c, d) }];
  });
}

/** True when the page paints a picture, as a scanned page does. */
async function hasPageImage(page: PDFPageProxy) {
  const { OPS } = await import('pdfjs-dist');
  const list = await page.getOperatorList();
  return list.fnArray.some(op => op === OPS.paintImageXObject || op === OPS.paintInlineImageXObject ||
    op === OPS.paintImageMaskXObject);
}

/** Opens a finished PDF for the preview; call close() when done. */
export async function openPreview(bytes: Uint8Array) {
  const { getDocument } = await import('pdfjs-dist');
  const task = getDocument({ data: bytes.slice(), ...pdfJsAssetOptions() });
  const doc = await task.promise;
  return {
    pages: doc.numPages,
    async render(pageNumber: number, cssWidth: number) {
      const page = await doc.getPage(pageNumber);
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: (cssWidth * (window.devicePixelRatio || 1)) / base.width });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      // annotationMode 1 draws the form boxes, so the preview shows them.
      await page.render({ canvas, viewport, background: '#fff', annotationMode: 1 }).promise;
      return canvas;
    },
    close() { void task.destroy(); },
  };
}
