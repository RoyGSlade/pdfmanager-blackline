// Serves and bundles the files PDF.js loads at run time: the image decoders
// (JBIG2, JPEG 2000, colour profiles) and the standard fonts. Old scanned
// forms often use JBIG2 images and fonts that are not embedded; without these
// files those pages render blank or in the wrong font. They are served from
// this app's own origin, so nothing is fetched from a CDN.
import { createReadStream, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Plugin, ResolvedConfig } from 'vite';

const SOURCES: Record<string, string> = {
  'pdfjs/wasm/': 'node_modules/pdfjs-dist/wasm',
  'pdfjs/standard_fonts/': 'node_modules/pdfjs-dist/standard_fonts',
};

// quickjs runs PDF JavaScript, which PDFManager never enables.
const wanted = (name: string) => !name.startsWith('quickjs');

const TYPES: Record<string, string> = {
  wasm: 'application/wasm',
  js: 'text/javascript',
  pfb: 'application/octet-stream',
  ttf: 'font/ttf',
};

export function pdfjsAssets(root: string): Plugin {
  let config: ResolvedConfig;
  const files = () => Object.entries(SOURCES).flatMap(([prefix, dir]) =>
    readdirSync(join(root, dir)).filter(wanted).map(name => ({ served: prefix + name, path: join(root, dir, name) })));

  return {
    name: 'pdfmanager-pdfjs-assets',
    configResolved(resolved) {
      config = resolved;
    },
    configureServer(server) {
      const byPath = new Map(files().map(file => [file.served, file.path]));
      server.middlewares.use((req, res, next) => {
        const url = (req.url ?? '').split('?')[0];
        const base = config.base.endsWith('/') ? config.base : `${config.base}/`;
        if (!url.startsWith(base)) return next();
        const path = byPath.get(url.slice(base.length));
        if (!path) return next();
        const extension = path.split('.').pop() ?? '';
        res.setHeader('Content-Type', TYPES[extension] ?? 'text/plain; charset=utf-8');
        createReadStream(path).pipe(res);
      });
    },
    generateBundle() {
      for (const file of files()) {
        this.emitFile({ type: 'asset', fileName: file.served, source: readFileSync(file.path) });
      }
    },
  };
}
