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
      const out = await session.run({ [inputName]: new ort.Tensor('float32', input, dims) });
      const t = out[session.outputNames[0]];
      return { data: t.data as Float32Array, dims: t.dims };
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

export async function createPaddleWorker(): Promise<OcrWorker> {
  return new PaddleOcrWorker(await loadPaddleModels());
}
