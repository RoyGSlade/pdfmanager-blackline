#!/usr/bin/env node
// Entry for `npx pdfmanager`: registers the TypeScript loader, then runs the CLI.
import { register } from 'tsx/esm/api';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

register();
const here = path.dirname(fileURLToPath(import.meta.url));
await import(pathToFileURL(path.join(here, 'pdfmanager.ts')).href);
