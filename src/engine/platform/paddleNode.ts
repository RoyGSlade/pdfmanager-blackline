/**
 * Node loader for the optional PaddleOCR engine: onnxruntime-web (wasm backend)
 * with models read from local files. Nothing is fetched at run time.
 *
 * Models: a detection net and a recognition net in ONNX form, each in its own
 * folder with `inference.onnx` and `inference.yml` (the official PaddlePaddle
 * export layout). Folder names default to PP-OCRv5 mobile det + English mobile
 * rec; override with PDFM_OCR_DET / PDFM_OCR_REC. The models root is
 * PDFM_OCR_MODELS, else `<repo>/models/ocr`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainThread, Worker } from 'node:worker_threads';
import type { OcrWorker, PlatformCanvas, RawOcrLine, RecognizeOptions } from './types';
import { recognizeImage, type Net, type PaddleModels } from '../ocr/paddle/core';

type NodeCanvas = import('@napi-rs/canvas').Canvas;
type Ort = typeof import('onnxruntime-web');

const SINGLE_LINE_PSM = new Set([7, 8, 10, 13]);

export function modelsRoot(): string {
  if (process.env.PDFM_OCR_MODELS) return process.env.PDFM_OCR_MODELS;
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../models/ocr');
}

/** Reads `character_dict` out of a PaddleOCR inference.yml (a plain list; no YAML library needed). */
export function parseCharacterDict(yml: string): string[] {
  const lines = yml.split(/\r?\n/);
  const start = lines.findIndex(l => /^\s*character_dict:\s*$/.test(l));
  if (start < 0) throw new Error('inference.yml has no character_dict');
  const indent = lines[start].match(/^\s*/)![0].length;
  const out: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const m = lines[i].match(/^(\s*)- (.*)$/);
    if (!m || m[1].length < indent) break;
    let v = m[2];
    if (v.startsWith("'") && v.endsWith("'") && v.length >= 2) v = v.slice(1, -1).replace(/''/g, "'");
    else if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) v = JSON.parse(v) as string;
    out.push(v);
  }
  return out;
}

let ortPromise: Promise<Ort> | undefined;
async function loadOrt(): Promise<Ort> {
  ortPromise ??= import('onnxruntime-web/wasm').then(m => {
    const ort = ((m as { default?: Ort }).default ?? m) as Ort;
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.simd = true;
    ort.env.logLevel = 'error';
    return ort;
  });
  return ortPromise;
}

async function loadNet(ort: Ort, file: string): Promise<Net> {
  const session = await ort.InferenceSession.create(new Uint8Array(fs.readFileSync(file)), { executionProviders: ['wasm'], logSeverityLevel: 3, graphOptimizationLevel: 'all' });
  const inputName = session.inputNames[0];
  return {
    async run(input, dims) {
      try {
        const out = await session.run({ [inputName]: new ort.Tensor('float32', input, dims) });
        const t = out[session.outputNames[0]];
        return { data: t.data as Float32Array, dims: t.dims };
      } catch (e) {
        throw new Error(`${(e as Error).message} (input ${dims.join('x')})`);
      }
    },
  };
}

export async function loadPaddleModels(): Promise<PaddleModels> {
  const root = modelsRoot();
  const detDir = path.join(root, process.env.PDFM_OCR_DET ?? 'PP-OCRv5_mobile_det_onnx');
  const recDir = path.join(root, process.env.PDFM_OCR_REC ?? 'en_PP-OCRv5_mobile_rec_onnx');
  for (const f of [path.join(detDir, 'inference.onnx'), path.join(recDir, 'inference.onnx'), path.join(recDir, 'inference.yml')]) {
    if (!fs.existsSync(f)) throw new Error(`PaddleOCR model file missing: ${f} (set PDFM_OCR_MODELS)`);
  }
  const ort = await loadOrt();
  const [det, rec] = await Promise.all([loadNet(ort, path.join(detDir, 'inference.onnx')), loadNet(ort, path.join(recDir, 'inference.onnx'))]);
  return { det, rec, dict: parseCharacterDict(fs.readFileSync(path.join(recDir, 'inference.yml'), 'utf8')) };
}

export class PaddleOcrWorker implements OcrWorker {
  constructor(private readonly models: PaddleModels) {}

  async recognize(canvas: PlatformCanvas, options: RecognizeOptions = {}): Promise<RawOcrLine[]> {
    const c = canvas as unknown as NodeCanvas;
    const data = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    return recognizeImage(this.models, { width: c.width, height: c.height, data }, { singleLine: SINGLE_LINE_PSM.has(options.psm ?? 3) });
  }

  async terminate() {}
}

/**
 * Reads in its own thread. onnxruntime-web runs its wasm on the calling thread, so without this several
 * workers in one process would take turns instead of running side by side.
 */
export class PaddleThreadWorker implements OcrWorker {
  private readonly thread: Worker;
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (l: RawOcrLine[]) => void; reject: (e: Error) => void }>();

  constructor() {
    this.thread = new Worker(fileURLToPath(new URL('./paddleThread.mjs', import.meta.url)));
    this.thread.on('message', (m: { id: number; lines?: RawOcrLine[]; error?: string }) => {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (m.error) p.reject(new Error(m.error)); else p.resolve(m.lines ?? []);
    });
    const fail = (e: Error) => {
      for (const p of this.pending.values()) p.reject(e);
      this.pending.clear();
    };
    this.thread.on('error', fail);
    this.thread.on('exit', () => fail(new Error('PaddleOCR thread exited')));
  }

  recognize(canvas: PlatformCanvas, options: RecognizeOptions = {}): Promise<RawOcrLine[]> {
    const c = canvas as unknown as NodeCanvas;
    const data = new Uint8ClampedArray(c.getContext('2d').getImageData(0, 0, c.width, c.height).data);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.thread.postMessage({ id, width: c.width, height: c.height, data, singleLine: SINGLE_LINE_PSM.has(options.psm ?? 3) }, [data.buffer]);
    });
  }

  async terminate() {
    await this.thread.terminate();
  }
}

/** A thread of its own from the main thread; inside a worker thread (the batch reader) the caller already is one. */
export async function createPaddleWorker(): Promise<OcrWorker> {
  if (isMainThread && process.env.PDFM_OCR_THREADS !== '0') return new PaddleThreadWorker();
  return new PaddleOcrWorker(await loadPaddleModels());
}
