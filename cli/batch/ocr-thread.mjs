// Entry of one page-reading thread (see ocr-pool.ts): loads the TypeScript loader, then the real worker.
import { register } from 'tsx/esm/api';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

register();
const here = path.dirname(fileURLToPath(import.meta.url));
await import(pathToFileURL(path.join(here, 'ocr-thread-main.ts')).href);
