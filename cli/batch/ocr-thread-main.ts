/**
 * One page-reading thread. The preparation of a page (straightening, background clean-up, column finding, cutting blocks
 * and encoding them) runs on one JavaScript thread; reading pages in several threads is what lets a many-core machine
 * work on several pages at once. The thread has its own PDF handle and its own readers.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { ocrPageEnhanced, type EnhancedOcrOptions } from '../../src/engine/imaging/ocr';
import { createOcrService } from '../../src/engine/ocr/service';
import { nodePlatform } from '../../src/engine/platform/node';

const { bytes, tessWorkers } = workerData as { bytes: Uint8Array; tessWorkers: number };
const port = parentPort!;
const service = createOcrService(nodePlatform, { maxWorkers: tessWorkers });
let docPromise: ReturnType<typeof nodePlatform.loadPdf> | undefined;

port.on('message', async (msg: { id: number; page: number; options: EnhancedOcrOptions }) => {
  try {
    docPromise ??= nodePlatform.loadPdf(bytes);
    const doc = await docPromise;
    const page = await doc.getPage(msg.page);
    try {
      const result = await ocrPageEnhanced(service, nodePlatform, page, msg.options);
      port.postMessage({ id: msg.id, result });
    } finally {
      page.cleanup();
    }
  } catch (e) {
    port.postMessage({ id: msg.id, error: (e as Error).message ?? String(e) });
  }
});
