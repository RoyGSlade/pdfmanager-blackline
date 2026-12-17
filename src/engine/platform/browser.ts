/**
 * Browser platform: wraps the existing PDF.js and Tesseract setup
 * (pdfRenderer.ts, spreadsheetOcr.ts) so engine code written against
 * `Platform` runs in the React app unchanged. Never imported by Node code.
 */
import { createWorker, OEM } from 'tesseract.js';
import workerPath from 'tesseract.js/dist/worker.min.js?url';
import corePath from 'tesseract.js-core/tesseract-core-lstm.wasm.js?url';
import modelPath from '@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz?url';
import { getPdfJsDocument } from '../pdfRenderer';
import type { PageImage } from '../doc/model';
import type { OcrWorker, OcrWorkerOptions, Platform, PlatformCanvas, RecognizeOptions } from './types';
import { toPdfOpenError } from './types';
import { flattenLines } from './lines';

let counter = 0;

export const browserPlatform: Platform = {
  name: 'browser',

  createCanvas(width, height) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas as unknown as PlatformCanvas;
  },

  cropCanvas(canvas, rect) {
    const out = document.createElement('canvas');
    out.width = rect.w;
    out.height = rect.h;
    out.getContext('2d')!.drawImage(canvas as unknown as HTMLCanvasElement, rect.x, rect.y, rect.w, rect.h, 0, 0, rect.w, rect.h);
    return out as unknown as PlatformCanvas;
  },

  canvasToImage(canvas, dpi): PageImage {
    const c = canvas as unknown as HTMLCanvasElement;
    return {
      width: c.width,
      height: c.height,
      dpi,
      getData: () => c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data,
    };
  },

  async canvasToPng(canvas) {
    const blob = await new Promise<Blob | null>(resolve => (canvas as unknown as HTMLCanvasElement).toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('Could not encode the page image.');
    return new Uint8Array(await blob.arrayBuffer());
  },

  async loadPdf(bytes) {
    try {
      return await getPdfJsDocument(`platform-${counter++}`, bytes);
    } catch (error) {
      throw toPdfOpenError(error);
    }
  },

  async createOcrWorker(options?: OcrWorkerOptions): Promise<OcrWorker> {
    const worker = await createWorker('eng', OEM.LSTM_ONLY, {
      workerPath,
      corePath,
      langPath: new URL('.', new URL(modelPath, window.location.href)).href,
      cacheMethod: 'none',
      workerBlobURL: false,
      logger: m => options?.onProgress?.(m.status, m.progress),
    }, { load_system_dawg: '0', load_freq_dawg: '0' });
    let psm = -1;
    return {
      async recognize(canvas, opts: RecognizeOptions = {}) {
        const mode = opts.psm ?? 3;
        if (mode !== psm) {
          await worker.setParameters({ tessedit_pageseg_mode: String(mode) as never, user_defined_dpi: '300' });
          psm = mode;
        }
        const { data } = await worker.recognize(canvas as unknown as HTMLCanvasElement, {}, { blocks: true, text: false });
        return flattenLines(data.blocks);
      },
      terminate: async () => { await worker.terminate(); },
    };
  },
};
