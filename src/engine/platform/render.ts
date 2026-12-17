import type { PDFPageProxy } from 'pdfjs-dist';
import type { PageImage } from '../doc/model';
import type { Platform, PlatformCanvas } from './types';

/** Renders a PDF.js page at `dpi` onto a fresh white canvas. Same code in browser and Node. */
export async function renderPageToCanvas(
  platform: Platform,
  page: PDFPageProxy,
  dpi: number,
): Promise<PlatformCanvas> {
  const viewport = page.getViewport({ scale: dpi / 72 });
  const canvas = platform.createCanvas(Math.max(1, Math.ceil(viewport.width)), Math.max(1, Math.ceil(viewport.height)));
  const ctx = canvas.getContext('2d') as { fillStyle: string; fillRect(x: number, y: number, w: number, h: number): void };
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvas: canvas as never, canvasContext: ctx as never, viewport }).promise;
  return canvas;
}

/** Renders a page and wraps it as a PageImage. */
export async function renderPageImage(platform: Platform, page: PDFPageProxy, dpi: number): Promise<PageImage> {
  return platform.canvasToImage(await renderPageToCanvas(platform, page, dpi), dpi);
}
