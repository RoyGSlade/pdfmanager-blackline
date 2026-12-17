// Small helpers shared by the WP5 commands (flatten, make-fillable, fill, redact, annotate).
import fs from 'node:fs';
import path from 'node:path';
import { CliError } from './types';

/** JSON with sorted keys and a trailing newline, so output is byte-identical across runs. */
export function stableJson(value: unknown): string {
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort);
    if (v && typeof v === 'object') {
      return Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, x]) => [k, sort(x)]));
    }
    return v;
  };
  return JSON.stringify(sort(value), null, 2) + '\n';
}

export function writeFileMkdir(file: string, data: string | Uint8Array): void {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(file, data);
}

export function readJsonFile<T>(file: string): T {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    throw new CliError(`Cannot read "${file}".`);
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new CliError(`"${file}" is not valid JSON.`);
  }
}

export function baseName(file: string): string {
  return path.basename(file).replace(/\.pdf$/i, '');
}

/** All *.pdf files of a folder, sorted by name. */
export function pdfFilesIn(dir: string): string[] {
  let entries: string[];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    throw new CliError(`Cannot read folder "${dir}".`);
  }
  return entries.filter(f => f.toLowerCase().endsWith('.pdf')).sort();
}
