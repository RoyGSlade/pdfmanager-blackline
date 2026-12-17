// Review round 5e: run the product's own kind detection (openAndLayout with kind auto -> guessKind) on sampled pages of each file.
// usage: npx tsx eval/tools/guess_kind.ts <out.jsonl> <maxPages> <pdf...>
// Pages are spread evenly over the file (first, last and in between), the same for every run. Only calls the product's functions.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { nodePlatform } from '../../src/engine/platform/node';
import { openAndLayout } from '../../src/engine/layout/run';

const [out, maxStr, ...files] = process.argv.slice(2);
const max = Number(maxStr);
const platform = nodePlatform;
for (const f of files) {
  const bytes = new Uint8Array(fs.readFileSync(f));
  const t0 = Date.now();
  try {
    const doc = await platform.loadPdf(bytes);
    const n = doc.numPages;
    await doc.loadingTask.destroy();
    const k = Math.min(max, n);
    const pages = [...new Set(Array.from({ length: k }, (_, i) => 1 + Math.round(((n - 1) * i) / Math.max(1, k - 1))))];
    const r = await openAndLayout(platform, bytes, { pages, kind: 'auto', ocr: 'auto', workers: 2, cores: os.availableParallelism(), imageEvidence: true });
    fs.appendFileSync(out, JSON.stringify({ file: path.basename(f), kind: r.kind, pages, numPages: n, ocrPages: r.ocrPages, sec: (Date.now() - t0) / 1000 }) + '\n');
  } catch (e) {
    fs.appendFileSync(out, JSON.stringify({ file: path.basename(f), error: String((e as Error).message).slice(0, 200) }) + '\n');
  }
}
