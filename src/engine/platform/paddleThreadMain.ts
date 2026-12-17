/** One PaddleOCR thread: owns the two nets, reads images posted by PaddleThreadWorker. onnxruntime-web's wasm runs on the calling thread, so threads are what give parallel reading. */
import { parentPort } from 'node:worker_threads';
import { recognizeImage, type PaddleModels } from '../ocr/paddle/core';
import { loadPaddleModels } from './paddleNode';

const port = parentPort!;
let models: Promise<PaddleModels> | undefined;

port.on('message', async (msg: { id: number; width: number; height: number; data: Uint8ClampedArray; singleLine: boolean }) => {
  try {
    models ??= loadPaddleModels();
    const m = await models;
    const lines = await recognizeImage(m, { width: msg.width, height: msg.height, data: msg.data }, { singleLine: msg.singleLine });
    port.postMessage({ id: msg.id, lines });
  } catch (e) {
    port.postMessage({ id: msg.id, error: (e as Error).stack ?? String(e) });
  }
});
