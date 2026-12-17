// Independent OCR re-read used by the harness (leak audits). Calls tesseract.js directly; no PDFManager code.
// usage: node ocr_probe.mjs a.png b.png  ->  prints JSON {"a.png": "text", ...}
import { createWorker } from 'tesseract.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const langPath = path.resolve(here, '../../node_modules/@tesseract.js-data/eng/4.0.0_best_int');
const worker = await createWorker('eng', 1, { langPath, gzip: true, cachePath: '/tmp/pdfm-eval-tess' });
const out = {};
for (const f of process.argv.slice(2)) {
  const { data } = await worker.recognize(f);
  out[f] = data.text;
}
await worker.terminate();
process.stdout.write(JSON.stringify(out));
