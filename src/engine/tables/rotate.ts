import type { PDFPageProxy } from 'pdfjs-dist';
import type { Platform, PlatformCanvas } from '../platform/types';

/** Renders a page turned by an extra `rotation` (0, 90, 180, 270 degrees clockwise) at `dpi`. */
export async function renderRotatedCanvas(platform: Platform, page: PDFPageProxy, dpi: number, rotation: number): Promise<PlatformCanvas> {
  const viewport = page.getViewport({ scale: dpi / 72, rotation: (page.rotate + rotation) % 360 });
  const canvas = platform.createCanvas(Math.max(1, Math.ceil(viewport.width)), Math.max(1, Math.ceil(viewport.height)));
  const ctx = canvas.getContext('2d') as { fillStyle: string; fillRect(x: number, y: number, w: number, h: number): void };
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvas: canvas as never, canvasContext: ctx as never, viewport }).promise;
  return canvas;
}
