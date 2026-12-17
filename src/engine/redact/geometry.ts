/** Page geometry for pdf-lib pages: converting boxes between the display (top-left, y down) and PDF user space. */
import { PDFPage } from 'pdf-lib';

export interface Box { x: number; y: number; w: number; h: number }
/** [x0, y0, x1, y1] in user space. */
export type UserRect = [number, number, number, number];

export function viewBox(page: PDFPage): { x: number; y: number; w: number; h: number; rotation: number } {
  let box = page.getCropBox();
  if (!box || !box.width || !box.height) box = page.getMediaBox();
  const rotation = ((page.getRotation().angle % 360) + 360) % 360;
  return { x: box.x, y: box.y, w: box.width, h: box.height, rotation };
}

/** A page-point box (origin top-left of the displayed page) as a user-space rectangle. */
export function displayBoxToUser(page: PDFPage, b: Box): UserRect {
  const v = viewBox(page);
  const pts: [number, number][] = [[b.x, b.y], [b.x + b.w, b.y + b.h]].map(([x, y]) => {
    switch (v.rotation) {
      case 90: return [v.x + y, v.y + x] as [number, number];
      case 180: return [v.x + v.w - x, v.y + y] as [number, number];
      case 270: return [v.x + v.w - y, v.y + v.h - x] as [number, number];
      default: return [v.x + x, v.y + v.h - y] as [number, number];
    }
  });
  return [Math.min(pts[0][0], pts[1][0]), Math.min(pts[0][1], pts[1][1]), Math.max(pts[0][0], pts[1][0]), Math.max(pts[0][1], pts[1][1])];
}

/** A user-space rectangle as a displayed-page box (origin top-left). */
export function userRectToDisplay(page: PDFPage, r: UserRect): Box {
  const v = viewBox(page);
  const conv = (ux: number, uy: number): [number, number] => {
    const u = ux - v.x, w = uy - v.y;
    switch (v.rotation) {
      case 90: return [w, u];
      case 180: return [v.w - u, w];
      case 270: return [v.h - w, v.w - u];
      default: return [u, v.h - w];
    }
  };
  const a = conv(r[0], r[1]), b = conv(r[2], r[3]);
  return { x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(a[0] - b[0]), h: Math.abs(a[1] - b[1]) };
}

export const rectsOverlap = (a: UserRect, b: UserRect, slack = 0) =>
  Math.min(a[2], b[2]) - Math.max(a[0], b[0]) > slack && Math.min(a[3], b[3]) - Math.max(a[1], b[1]) > slack;

export const centerIn = (g: UserRect, r: UserRect) => {
  const cx = (g[0] + g[2]) / 2, cy = (g[1] + g[3]) / 2;
  return cx >= r[0] && cx <= r[2] && cy >= r[1] && cy <= r[3];
};
