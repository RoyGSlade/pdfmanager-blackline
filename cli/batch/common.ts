import os from 'node:os';
/**
 * Shared helpers for the batch pipelines (WP6): CSV writing, damage checks,
 * a per-page time budget, stable JSON, file hashes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { PDFDocument } from 'pdf-lib';
import type { Platform } from '../../src/engine/platform/types';
import { sha256Hex } from '../lib/runlog';

export { sha256Hex };

/** RFC 4180 quoting: a field with a comma, quote or line break is quoted. */
export function csvField(value: string | number | boolean | undefined | null): string {
  const s = value === undefined || value === null ? '' : String(value);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(header: readonly string[], rows: ReadonlyArray<ReadonlyArray<string | number | boolean | undefined | null>>): string {
  return [header, ...rows].map(r => r.map(csvField).join(',')).join('\n') + '\n';
}

/** JSON with sorted keys and a trailing newline: byte-identical across runs. */
export function stableJson(value: unknown): string {
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort);
    if (v && typeof v === 'object') {
      return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, x]) => [k, sort(x)]));
    }
    return v;
  };
  return JSON.stringify(sort(value), null, 2) + '\n';
}

export function writeFileMkdir(file: string, data: string | Uint8Array): void {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(file, data);
}

export function hashFile(file: string): string {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** Short hash of a settings object (stable key order). */
export function settingsHash(settings: unknown): string {
  return createHash('sha256').update(stableJson(settings)).digest('hex').slice(0, 16);
}

/** PDF files of a folder, sorted by name, not recursive. */
export function listPdfs(dir: string): string[] {
  return fs.readdirSync(dir).filter(f => f.toLowerCase().endsWith('.pdf')).sort();
}

export function stemOf(file: string): string {
  return path.basename(file).replace(/\.pdf$/i, '');
}

/**
 * True when the file should go through `recover` before use: no end-of-file
 * marker near the end (cut off), or it will not open in pdf.js or pdf-lib.
 */
export async function needsRecovery(platform: Platform, bytes: Uint8Array): Promise<{ needed: boolean; reason?: string }> {
  const tail = Buffer.from(bytes.subarray(Math.max(0, bytes.length - 2048))).toString('latin1');
  if (!tail.includes('%%EOF')) return { needed: true, reason: 'no end-of-file marker (cut off)' };
  try {
    const doc = await platform.loadPdf(bytes);
    const pages = doc.numPages;
    await doc.loadingTask.destroy();
    if (pages < 1) return { needed: true, reason: 'no pages found' };
  } catch (e) {
    return { needed: true, reason: `does not open (${(e as Error).message.slice(0, 80)})` };
  }
  try {
    await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });
  } catch (e) {
    return { needed: true, reason: `page tree unreadable (${(e as Error).message.slice(0, 80)})` };
  }
  return { needed: false };
}

export class BudgetExceeded extends Error {
  constructor(readonly seconds: number) {
    super(`page took longer than ${seconds} s`);
    this.name = 'BudgetExceeded';
  }
}

/** Rejects with BudgetExceeded when `work` takes longer than `seconds` (0 = no limit). The work itself keeps running; callers restart what it used. */
export function withBudget<T>(work: Promise<T>, seconds: number): Promise<T> {
  if (!(seconds > 0)) return work;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new BudgetExceeded(seconds)), seconds * 1000);
    work.then(v => { clearTimeout(timer); resolve(v); }, e => { clearTimeout(timer); reject(e); });
  });
}

export function round(n: number, places = 2): number {
  const k = 10 ** places;
  return Math.round(n * k) / k;
}

/**
 * OCR workers when --workers is not given: all but one core, at most 12, and no more than
 * about 600 MB of free memory each (a reader holds the language model and one block image). Never less than 2.
 */
export function defaultWorkers(): number {
  const cores = os.availableParallelism();
  const byMemory = Math.floor(os.freemem() / (600 * 1024 * 1024));
  return Math.max(2, Math.min(12, cores - 1, byMemory));
}
