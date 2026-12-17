#!/usr/bin/env node
// Verify a corpus folder against eval/corpus_manifest.csv.
// Usage: node scripts/corpus.mjs <corpus-dir> [--no-open] [--json] [--list-damaged]
// --list-damaged: for corpus-damaged, just list files that fail to open (exit 0).
// For each manifest row: file exists (<dir>/<category>/<filename>), size matches
// (size_bytes) when drive_copy is "intact", SHA-256 matches drive_sha256 when
// intact, and PDF.js opens it. Rows marked cut_off are expected to be damaged
// in the Drive copy; in a full copy they must open. Exit 0 only if no problems.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  const [header, ...body] = rows;
  return body.map(r => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ''])));
}

const args = process.argv.slice(2);
const dir = args.find(a => !a.startsWith('--'));
const checkOpen = !args.includes('--no-open');
const asJson = args.includes('--json');
const damagedMode = args.includes('--list-damaged'); // list files that do not open; skip checksum/size/missing checks; exit 0
if (!dir) {
  console.error('usage: node scripts/corpus.mjs <corpus-dir> [--no-open] [--json] [--list-damaged]');
  process.exit(2);
}
const corpusDir = path.resolve(dir.replace(/^~/, os.homedir()));
if (!fs.existsSync(corpusDir)) {
  console.error(`error: folder not found: ${corpusDir}`);
  process.exit(2);
}
const manifest = parseCsv(fs.readFileSync(path.join(root, 'eval/corpus_manifest.csv'), 'utf8'));

let pdfjs;
async function opens(bytes) {
  pdfjs ??= await import('pdfjs-dist/legacy/build/pdf.mjs');
  const pdfRoot = path.dirname(require.resolve('pdfjs-dist/package.json'));
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    standardFontDataUrl: path.join(pdfRoot, 'standard_fonts') + path.sep,
    wasmUrl: path.join(pdfRoot, 'wasm') + path.sep,
    isEvalSupported: false,
    verbosity: 0,
  });
  try {
    const doc = await task.promise;
    const n = doc.numPages;
    // Touch the last page: cut-off files often open but fail on later pages.
    await (await doc.getPage(n)).getOperatorList();
    return { ok: true, pages: n };
  } catch (e) {
    return { ok: false, error: e?.message ?? String(e) };
  } finally {
    await task.destroy().catch(() => {});
  }
}

const results = [];
for (const row of manifest) {
  const file = path.join(corpusDir, row.category, row.filename);
  const r = { category: row.category, filename: row.filename, driveCopy: row.drive_copy, problems: [] };
  if (!fs.existsSync(file)) {
    if (!damagedMode) r.problems.push('missing');
    results.push(r);
    continue;
  }
  const bytes = fs.readFileSync(file);
  r.size = bytes.length;
  r.sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const expectedSize = Number(row.size_bytes);
  if (row.drive_copy === 'intact' && !damagedMode) {
    if (Number.isFinite(expectedSize) && expectedSize > 0 && bytes.length !== expectedSize) r.problems.push(`size ${bytes.length} != manifest ${expectedSize}`);
    if (row.drive_sha256 && r.sha256 !== row.drive_sha256) r.problems.push('sha256 differs from drive_sha256');
  } else if (row.drive_copy === 'cut_off' && row.drive_sha256 && r.sha256 === row.drive_sha256) {
    r.note = 'identical to the cut-off Drive copy';
  }
  if (checkOpen && row.file_format.toUpperCase() === 'PDF') {
    const o = await opens(bytes);
    r.opens = o.ok;
    if (o.ok) r.pages = o.pages; else r.problems.push(`does not open: ${o.error}`);
  }
  results.push(r);
}

const bad = results.filter(r => r.problems.length);
if (asJson) {
  console.log(JSON.stringify({ corpusDir, total: results.length, damaged: bad.length, results }, null, 2));
} else {
  const cut = results.filter(r => r.driveCopy === 'cut_off').length;
  console.log(`${corpusDir}: ${results.length} manifest rows (${cut} cut-off in Drive), ${results.length - bad.length} ok, ${bad.length} with problems`);
  for (const r of bad) console.log(`  ${r.category}/${r.filename}: ${r.problems.join('; ')}`);
  for (const r of results.filter(x => x.note)) console.log(`  note ${r.category}/${r.filename}: ${r.note}`);
}
process.exit(bad.length && !damagedMode ? 1 : 0);
