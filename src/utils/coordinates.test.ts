import { describe, expect, it } from 'vitest';
import { calculateRotatedDimensions, domToPdfPoint, pdfToDomPoint, rotateOverlay, widgetDisplayRect } from './coordinates';
import type { OverlayObject } from '../types';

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

describe('overlays when a page turns', () => {
  const page = { width: 400, height: 600 };
  const mark: OverlayObject = { id: 'm', pageId: 'p', type: 'checkmark', x: 50, y: 100, width: 14, height: 14, zIndex: 1 };
  const box: OverlayObject = { id: 'r', pageId: 'p', type: 'rectangle', x: 50, y: 100, width: 80, height: 20, zIndex: 2 };
  const drawing: OverlayObject = {
    id: 'f', pageId: 'p', type: 'freehand', x: 10, y: 20, width: 30, height: 40, zIndex: 3,
    points: [{ x: 10, y: 20 }, { x: 40, y: 60 }],
  };

  it('keeps upright marks centred on the same spot of the content', () => {
    // One quarter turn clockwise: (x, y) on 400 x 600 goes to (600 - y, x) on 600 x 400.
    const turned = rotateOverlay(mark, 90, page);
    expect(turned).toMatchObject({ x: 600 - 107 - 7, y: 57 - 7, width: 14, height: 14 });
    expect(rotateOverlay(mark, 180, page)).toMatchObject({ x: 400 - 57 - 7, y: 600 - 107 - 7 });
  });

  it('turns shapes and drawings with the page', () => {
    expect(rotateOverlay(box, 90, page)).toMatchObject({ x: 600 - 100 - 20, y: 50, width: 20, height: 80 });
    const turned = rotateOverlay(drawing, 90, page);
    expect(turned.points).toEqual([{ x: 580, y: 10 }, { x: 540, y: 40 }]);
    expect(turned).toMatchObject({ x: 600 - 20 - 40, y: 10, width: 40, height: 30 });
  });

  it('comes back after a full turn', () => {
    for (const obj of [mark, box, drawing]) {
      let current = obj;
      let size = page;
      for (let turn = 0; turn < 4; turn += 1) {
        current = rotateOverlay(current, 90, size);
        size = { width: size.height, height: size.width };
      }
      expect(current).toEqual(obj);
      expect(rotateOverlay(obj, 270, page)).toEqual(rotateOverlay(rotateOverlay(rotateOverlay(obj, 90, page), 90, { width: 600, height: 400 }), 90, page));
    }
  });
});
