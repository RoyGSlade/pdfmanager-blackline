/**
 * Fill -> save -> re-read in headless Chromium, using the PDF.js viewer's own
 * form layer (the engine behind Firefox's and many web apps' PDF forms). Values
 * are typed into the real <input> elements, check boxes are clicked, and the
 * document is saved with PDF.js's saveDocument(). Node only; no network (a
 * local server on 127.0.0.1 serves the bundled pdfjs-dist files).
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { PDFDocument } from 'pdf-lib';
import { readFormValues, type FormValues } from '../../src/engine/forms/flattenBatch';
import { syntheticValues } from '../../src/engine/forms/fillBytes';
import { CliError } from './types';

const require = createRequire(import.meta.url);

const PAGE_HTML = `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="/pdfjs/web/pdf_viewer.css"><style>body{margin:0;background:#fff} #container{position:absolute;inset:0;overflow:auto}</style></head>
<body><div id="container"><div id="viewer" class="pdfViewer"></div></div>
<script type="module">
import * as pdfjsLib from '/pdfjs/build/pdf.mjs';
import { PDFViewer, EventBus, PDFLinkService } from '/pdfjs/web/pdf_viewer.mjs';
pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdfjs/build/pdf.worker.mjs';
const eventBus = new EventBus();
const linkService = new PDFLinkService({ eventBus });
const viewer = new PDFViewer({ container: document.getElementById('container'), viewer: document.getElementById('viewer'), eventBus, linkService, annotationMode: pdfjsLib.AnnotationMode.ENABLE_FORMS });
linkService.setViewer(viewer);
const rendered = new Set();
eventBus.on('annotationlayerrendered', e => rendered.add(e.pageNumber));
const doc = await pdfjsLib.getDocument({ url: '/doc.pdf', standardFontDataUrl: '/pdfjs/standard_fonts/', cMapUrl: '/pdfjs/cmaps/', wasmUrl: '/pdfjs/wasm/', iccUrl: '/pdfjs/iccs/' }).promise;
viewer.setDocument(doc); linkService.setDocument(doc);
window.__doc = doc; window.__viewer = viewer; window.__rendered = rendered;
window.__ready = true;
window.__fields = async (n) => {
  const page = await doc.getPage(n);
  const annots = await page.getAnnotations();
  return annots.filter(a => a.subtype === 'Widget').map(a => ({ id: a.id, name: a.fieldName, type: a.fieldType, checkBox: !!a.checkBox, radio: !!a.radioButton, readOnly: !!a.readOnly }));
};
window.__save = async () => { const bytes = await doc.saveDocument(); let s = ''; const chunk = 0x8000; for (let i = 0; i < bytes.length; i += chunk) s += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk)); return btoa(s); };
</script></body></html>`;

function serve(pdf: Uint8Array): Promise<{ url: string; close(): Promise<void> }> {
  const pdfjsRoot = path.dirname(require.resolve('pdfjs-dist/package.json'));
  const types: Record<string, string> = { '.mjs': 'text/javascript', '.js': 'text/javascript', '.css': 'text/css', '.pdf': 'application/pdf', '.html': 'text/html' };
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent((req.url ?? '/').split('?')[0]);
    if (url === '/' || url === '/index.html') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(PAGE_HTML); return; }
    if (url === '/doc.pdf') { res.writeHead(200, { 'content-type': 'application/pdf' }); res.end(Buffer.from(pdf)); return; }
    if (url.startsWith('/pdfjs/')) {
      const file = path.join(pdfjsRoot, url.slice('/pdfjs/'.length));
      if (!file.startsWith(pdfjsRoot) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'content-type': types[path.extname(file)] ?? 'application/octet-stream' });
      fs.createReadStream(file).pipe(res);
      return;
    }
    res.writeHead(404); res.end();
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => {
    const port = (server.address() as { port: number }).port;
    resolve({ url: `http://127.0.0.1:${port}/`, close: () => new Promise<void>(r => server.close(() => r())) });
  }));
}

export interface RoundTripResult {
  /** The filled PDF as saved by the browser. */
  bytes: Uint8Array;
  /** What was typed or clicked, by field name. */
  expected: FormValues;
  /** What a re-read of the saved file holds. */
  actual: FormValues;
  /** Fields whose value did not survive, with expected and actual. */
  mismatches: { name: string; expected: string | boolean; actual: string | boolean | undefined }[];
  /** Fields the viewer exposed as inputs (the ones it could fill). */
  filled: number;
  /** Fields in the file that the viewer showed no input for. */
  notShown: string[];
  total: number;
}

/** Fills a PDF's form in headless Chromium, saves it, and re-reads the result. */
export async function browserRoundTrip(pdf: Uint8Array, values?: FormValues): Promise<RoundTripResult> {
  const doc = await PDFDocument.load(pdf, { updateMetadata: false });
  const wanted = values ?? syntheticValues(doc);
  const server = await serve(pdf);
  let browser: import('@playwright/test').Browser;
  try {
    const { chromium } = await import('@playwright/test');
    browser = await chromium.launch({ headless: true });
  } catch (error) {
    server.close();
    const message = (error as Error)?.message ?? String(error);
    if (/Executable doesn't exist|browserType\.launch|Cannot find module/i.test(message)) {
      throw new CliError('Chromium for the browser round trip is not installed. Install it with: npx playwright install chromium', 1);
    }
    throw error;
  }
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 1400 } });
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(server.url);
    await page.waitForFunction('window.__ready === true', undefined, { timeout: 60000 });
    const pageCount = (await page.evaluate('window.__doc.numPages')) as number;
    const expected: FormValues = {};
    const seen = new Set<string>();
    let filled = 0;
    for (let p = 1; p <= pageCount; p++) {
      const fields = (await page.evaluate(`window.__fields(${p})`)) as { id: string; name: string; type: string; checkBox: boolean; radio: boolean; readOnly: boolean }[];
      if (!fields.length) continue;
      await page.evaluate(`window.__viewer.currentPageNumber = ${p}`);
      await page.waitForFunction(`window.__rendered.has(${p})`, undefined, { timeout: 30000 });
      await page.waitForTimeout(150); // let the viewer finish its first layout pass before typing
      for (const f of fields) {
        if (f.readOnly || !(f.name in wanted)) continue;
        const sel = `section[data-annotation-id="${f.id}"]`;
        const loc = page.locator(`${sel} input, ${sel} textarea`).first();
        if ((await loc.count()) === 0) continue;
        const want = wanted[f.name];
        if (f.checkBox) {
          if (want === true) { await loc.check({ force: true }); expected[f.name] = true; filled++; seen.add(f.name); }
        } else if (typeof want === 'string' && !f.radio) {
          // The viewer may redraw a page once after the first render; type again if the answer did not stick.
          for (let attempt = 0; attempt < 3; attempt++) {
            await page.locator(`${sel} input, ${sel} textarea`).first().fill(want);
            await page.locator(`${sel} input, ${sel} textarea`).first().blur();
            const stored = await page.evaluate(`(window.__doc.annotationStorage.getRawValue(${JSON.stringify(f.id)}) || {}).value`);
            if (stored === want) break;
            await page.waitForTimeout(150);
          }
          expected[f.name] = want; filled++; seen.add(f.name);
        }
      }
    }
    const b64 = (await page.evaluate('window.__save()')) as string;
    const bytes = new Uint8Array(Buffer.from(b64, 'base64'));
    const after = await PDFDocument.load(bytes, { updateMetadata: false });
    const actual = readFormValues(after);
    const mismatches = Object.entries(expected)
      .filter(([k, v]) => actual[k] !== v)
      .map(([name, exp]) => ({ name, expected: exp, actual: actual[name] }));
    const notShown = Object.keys(wanted).filter(k => !seen.has(k)).sort();
    if (errors.length) mismatches.push({ name: '(page error)', expected: '', actual: errors[0] });
    return { bytes, expected, actual, mismatches, filled, notShown, total: Object.keys(wanted).length };
  } finally {
    await browser.close();
    await server.close();
  }
}
