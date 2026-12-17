// Dev tool (round 6): lay out sampled pages of PDFs with the product's own code and save a compact JSON per file,
// so document-kind features can be tuned offline. usage: npx tsx scripts/dump-laid-pages.ts <outDir> <maxPages> <pdf...>
import fs from 'node:fs';
import path from 'node:path';
import { nodePlatform } from '../src/engine/platform/node';
import { createOcrService } from '../src/engine/ocr';
import { layoutPages } from '../src/engine/layout/document';

const [outDir, maxStr, ...files] = process.argv.slice(2);
const max = Number(maxStr);
const ocrService = createOcrService(nodePlatform, { maxWorkers: 2 });
for (const f of files) {
  const out = path.join(outDir, path.basename(f) + '.json');
  if (fs.existsSync(out)) continue;
  try {
    const bytes = new Uint8Array(fs.readFileSync(f));
    const doc = await nodePlatform.loadPdf(bytes);
    const n = doc.numPages;
    const k = Math.min(max, n);
    const pages = [...new Set(Array.from({ length: k }, (_, i) => 1 + Math.round(((n - 1) * i) / Math.max(1, k - 1))))];
    const laid = await layoutPages(doc, nodePlatform, { pages, kind: 'auto', ocr: 'auto', imageEvidence: true, ocrService });
    await doc.loadingTask.destroy();
    fs.writeFileSync(out, JSON.stringify({ file: path.basename(f), numPages: n, pages: laid.map(p => ({ width: p.analysis.width, height: p.analysis.height, fromOcr: p.fromOcr, words: p.analysis.words.map(w => ({ text: w.text, box: w.box })), blocks: p.layout.blocks, rules: p.evidence.rules?.length ?? 0, frames: p.evidence.frames?.length ?? 0 })) }));
    console.log('ok', path.basename(f));
  } catch (e) { console.log('ERR', path.basename(f), String((e as Error).message).slice(0, 120)); }
}
await ocrService.close();
