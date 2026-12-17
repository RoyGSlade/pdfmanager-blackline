/**
 * Node platform: @napi-rs/canvas, the PDF.js legacy build, the tesseract.js
 * node worker and the English model from node_modules. No network access.
 * Import only from Node code (CLI, tests); never from the browser bundle.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import type { PageImage } from '../doc/model';
import type { OcrWorker, OcrWorkerOptions, Platform, PlatformCanvas, RawOcrLine, RecognizeOptions } from './types';
import { toPdfOpenError } from './types';
import { flattenLines } from './lines';

const require = createRequire(import.meta.url);

function packageDir(name: string): string {
  return path.dirname(require.resolve(`${name}/package.json`));
}

let pdfjsPromise: Promise<typeof import('pdfjs-dist')> | undefined;
function pdfjs() {
  // Legacy build runs on plain Node without browser APIs.
  pdfjsPromise ??= import('pdfjs-dist/legacy/build/pdf.mjs') as Promise<typeof import('pdfjs-dist')>;
  return pdfjsPromise;
}

type NodeCanvas = import('@napi-rs/canvas').Canvas;

function wrapImage(canvas: NodeCanvas, dpi: number): PageImage {
  let cache: Uint8ClampedArray | undefined;
  return {
    width: canvas.width,
    height: canvas.height,
    dpi,
    getData() {
      cache ??= new Uint8ClampedArray(canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data);
      return cache;
    },
  };
}

class NodeOcrWorker implements OcrWorker {
  constructor(private readonly worker: import('tesseract.js').Worker, private current = { psm: -1 }) {}

  async recognize(canvas: PlatformCanvas, options: RecognizeOptions = {}): Promise<RawOcrLine[]> {
    const psm = options.psm ?? 3;
    if (psm !== this.current.psm) {
      await this.worker.setParameters({ tessedit_pageseg_mode: String(psm) as never, user_defined_dpi: '300' });
      this.current.psm = psm;
    }
    // Level-1 zlib without row filters: ~6x faster than the default and the same size; the worker decodes it either way.
    const png = (canvas as NodeCanvas).toBuffer('image/png', { compressionLevel: 1, filters: 0x08 });
    const { data } = await this.worker.recognize(png, {}, { blocks: true, text: false });
    return flattenLines(data.blocks);
  }

  async terminate() {
    await this.worker.terminate();
  }
}

export const nodePlatform: Platform = {
  name: 'node',

  createCanvas(width, height) {
    return createCanvas(width, height) as unknown as PlatformCanvas;
  },

  cropCanvas(canvas, rect) {
    const out = createCanvas(rect.w, rect.h);
    out.getContext('2d').drawImage(canvas as unknown as NodeCanvas, rect.x, rect.y, rect.w, rect.h, 0, 0, rect.w, rect.h);
    return out as unknown as PlatformCanvas;
  },

  canvasToImage(canvas, dpi) {
    return wrapImage(canvas as unknown as NodeCanvas, dpi);
  },

  async canvasToPng(canvas) {
    return new Uint8Array((canvas as unknown as NodeCanvas).toBuffer('image/png'));
  },

  async loadPdf(bytes) {
    const lib = await pdfjs();
    const root = packageDir('pdfjs-dist');
    // Plain paths (not file: URLs): PDF.js reads them with fs in Node.
    const dirUrl = (sub: string) => path.join(root, sub) + path.sep;
    try {
      const task = lib.getDocument({
        data: new Uint8Array(bytes),
        standardFontDataUrl: dirUrl('standard_fonts'),
        wasmUrl: dirUrl('wasm'),
        useSystemFonts: false,
        isEvalSupported: false,
        verbosity: 0,
      } as never);
      return await task.promise;
    } catch (error) {
      throw toPdfOpenError(error);
    }
  },

  async createOcrWorker(options?: OcrWorkerOptions) {
    // Optional second engine (PaddleOCR via onnxruntime-web). Default stays Tesseract.
    if ((options?.engine ?? process.env.PDFM_OCR_ENGINE) === 'paddle') {
      const { createPaddleWorker } = await import('./paddleNode');
      return createPaddleWorker();
    }
    const { createWorker, OEM } = await import('tesseract.js');
    const langPath = path.join(packageDir('@tesseract.js-data/eng'), '4.0.0_best_int');
    const worker = await createWorker('eng', OEM.LSTM_ONLY, {
      langPath,
      gzip: true,
      cacheMethod: 'none',
      logger: m => options?.onProgress?.(m.status, m.progress),
      errorHandler: () => {},
    }, { load_system_dawg: '0', load_freq_dawg: '0' });
    return new NodeOcrWorker(worker);
  },
};
