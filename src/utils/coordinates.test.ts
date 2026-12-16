import { describe, expect, it } from 'vitest';
import { calculateRotatedDimensions, domToPdfPoint, pdfToDomPoint, widgetDisplayRect } from './coordinates';

const page = { pageWidth: 612, pageHeight: 792, zoom: 1.75 };

describe('coordinate transforms', () => {
  it.each([0, 90, 180, 270])('round-trips points at %s degrees', rotation => {
    const transform = { ...page, rotation };
    const pdfPoint = { x: 123.4, y: 456.7 };
    const domPoint = pdfToDomPoint(pdfPoint.x, pdfPoint.y, transform);
    const roundTrip = domToPdfPoint(domPoint.domX, domPoint.domY, transform);

    expect(roundTrip.pdfX).toBeCloseTo(pdfPoint.x, 5);
    expect(roundTrip.pdfY).toBeCloseTo(pdfPoint.y, 5);
  });

  it('swaps page dimensions for perpendicular rotations', () => {
    expect(calculateRotatedDimensions(612, 792, 90)).toEqual({ width: 792, height: 612 });
    expect(calculateRotatedDimensions(612, 792, 180)).toEqual({ width: 612, height: 792 });
  });
});

describe('form boxes on a page with an offset CropBox', () => {
  // A 618 x 796.8 MediaBox showing a 612 x 792 CropBox from (2.88, 2.4).
  const page = { width: 612, height: 792 };
  const origin = { x: 2.88, y: 2.4 };
  const rect = { x: 12.88, y: 22.4, width: 30, height: 15 };

  it('measures boxes from the visible corner, for every rotation', () => {
    expect(widgetDisplayRect(rect, page, 0, origin)).toEqual({ x: expect.closeTo(10, 6), y: expect.closeTo(757, 6), width: 30, height: 15 });
    // Turned clockwise, the visible bottom-left corner is at the top-left.
    expect(widgetDisplayRect(rect, page, 90, origin)).toEqual({ x: expect.closeTo(20, 6), y: expect.closeTo(10, 6), width: 15, height: 30 });
    expect(widgetDisplayRect(rect, page, 180, origin)).toEqual({ x: expect.closeTo(612 - 40, 6), y: expect.closeTo(20, 6), width: 30, height: 15 });
    expect(widgetDisplayRect(rect, page, 270, origin)).toEqual({ x: expect.closeTo(757, 6), y: expect.closeTo(612 - 40, 6), width: 15, height: 30 });
  });

  it('matches the MediaBox placement when there is no offset', () => {
    for (const rotation of [0, 90, 180, 270]) {
      expect(widgetDisplayRect(rect, page, rotation, origin)).toEqual(widgetDisplayRect({ ...rect, x: 10, y: 20 }, page, rotation));
    }
  });
});
