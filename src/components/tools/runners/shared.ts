import { OPS } from 'pdfjs-dist';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { createOcrService, type OcrService } from '../../../engine/ocr/service';
import { browserPlatform } from '../../../engine/platform/browser';
import type { PdfOps } from '../../../engine/outline/pageSource';
import { CancelledError, type ToolContext } from './types';

export const platform = browserPlatform;
export const pdfOps = OPS as unknown as PdfOps;

export function newOcrService(maxWorkers = 2): OcrService {
  return createOcrService(platform, { maxWorkers, cores: typeof navigator === 'undefined' ? 4 : navigator.hardwareConcurrency || 4 });
}

/** Opens bytes with PDF.js; plain error when the file cannot be read. */
export async function openPdf(bytes: Uint8Array): Promise<PDFDocumentProxy> {
  return platform.loadPdf(bytes);
}

/** Runs `work` with a fresh OCR service, closing it when done or cancelled. */
export async function withOcr<T>(ctx: ToolContext, work: (service: OcrService) => Promise<T>): Promise<T> {
  const service = newOcrService();
  const stop = () => { void service.close().catch(() => {}); };
  ctx.signal.addEventListener('abort', stop, { once: true });
  try {
    return await work(service);
  } finally {
    ctx.signal.removeEventListener('abort', stop);
    await service.close().catch(() => {});
  }
}

export function guard<T>(ctx: ToolContext, value: T): T {
  if (ctx.signal.aborted) throw new CancelledError();
  return value;
}

export async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export function kb(n: number): string {
  return n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1000))} KB`;
}

import type { ToolOptions } from './types';

/** Option readers shared by every runner. */
export const optText = (o: ToolOptions, id: string): string => (typeof o[id] === 'string' ? (o[id] as string) : '');
export const optFlag = (o: ToolOptions, id: string): boolean => o[id] === true;
/** A number option: blank gives the default; anything outside min..max is a plain error. */
export function optNum(o: ToolOptions, id: string, label: string, def: number, min: number, max: number): number {
  const t = optText(o, id).trim();
  if (!t) return def;
  const n = Number(t);
  if (!Number.isFinite(n) || n < min || n > max) throw new Error(`${label} must be a number from ${min} to ${max}.`);
  return n;
}
