// Geometry shared by the page view and the exporter, so placed marks look the
// same on screen and in the saved PDF. Pure.
import { measureText } from '../formDoctor/measure';

export interface MarkPoint { x: number; y: number }

/** Text overlays: line spacing as a multiple of the font size (screen and export). */
export const TEXT_LINE_HEIGHT = 1.25;

/**
 * Tick and cross strokes in box coordinates (points, top-left origin). Both
 * are drawn as lines because the standard PDF fonts can't encode ✓ or ✗.
 */
export function markSegments(type: 'checkmark' | 'crossmark', width: number, height: number): [MarkPoint, MarkPoint][] {
  if (type === 'crossmark') {
    const inset = Math.min(width, height) * 0.12;
    return [
      [{ x: inset, y: inset }, { x: width - inset, y: height - inset }],
      [{ x: inset, y: height - inset }, { x: width - inset, y: inset }],
    ];
  }
  const corner = { x: width * 0.38, y: height * 0.88 };
  return [
    [{ x: width * 0.06, y: height * 0.55 }, corner],
    [corner, { x: width * 0.94, y: height * 0.1 }],
  ];
}

/** Approximate width of overlay text in points, per the standard font it exports with. */
export function overlayTextWidth(text: string, size: number, family = 'Helvetica', bold = false) {
  const widest = Math.max(0, ...text.split('\n').map(line => {
    if (family === 'Courier') return line.length * 0.6 * size;
    const width = measureText(line, size);
    return bold ? width * 1.08 : width;
  }));
  return widest;
}

/** Today as MM/DD/YYYY, the way US forms ask for it. */
export function todayStamp(date = new Date()) {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}/${pad(date.getDate())}/${date.getFullYear()}`;
}
