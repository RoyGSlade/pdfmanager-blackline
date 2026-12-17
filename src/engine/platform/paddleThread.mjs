// Entry of a PaddleOCR thread (see paddleNode.ts): loads the TypeScript loader, then the real worker.
import { register } from 'tsx/esm/api';
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';

register();
const here = path.dirname(fileURLToPath(import.meta.url));
await import(pathToFileURL(path.join(here, 'paddleThreadMain.ts')).href);
