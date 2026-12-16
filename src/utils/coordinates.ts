// Coordinate conversion engine
// In PDF standard: origin is bottom-left, units are 72 points per inch.
// In Web DOM/SVG: origin is top-left, scaled by zoom & CSS pixel ratio.

export interface ViewportTransform {
  zoom: number;
  pageWidth: number; // in PDF points
  pageHeight: number; // in PDF points
  rotation: number; // 0, 90, 180, 270
}

export function pdfToDomPoint(
  pdfX: number,
  pdfY: number,
  transform: ViewportTransform
): { domX: number; domY: number } {
  const { zoom, pageWidth, pageHeight, rotation } = transform;
  
  // Normalized unrotated top-left to bottom-left transform
  let x = pdfX;
  let y = pdfY;
  
  if (rotation === 90) {
    x = pageHeight - pdfY;
    y = pdfX;
  } else if (rotation === 180) {
    x = pageWidth - pdfX;
    y = pageHeight - pdfY;
  } else if (rotation === 270) {
    x = pdfY;
    y = pageWidth - pdfX;
  }
  
  return {
    domX: x * zoom,
    domY: y * zoom,
  };
}

export function domToPdfPoint(
  domX: number,
  domY: number,
  transform: ViewportTransform
): { pdfX: number; pdfY: number } {
  const { zoom, pageWidth, pageHeight, rotation } = transform;
  const unscaledX = domX / zoom;
  const unscaledY = domY / zoom;
  
  if (rotation === 90) {
    return {
      pdfX: unscaledY,
      pdfY: pageHeight - unscaledX,
    };
  } else if (rotation === 180) {
    return {
      pdfX: pageWidth - unscaledX,
      pdfY: pageHeight - unscaledY,
    };
  } else if (rotation === 270) {
    return {
      pdfX: pageWidth - unscaledY,
      pdfY: unscaledX,
    };
  }
  
  return {
    pdfX: Math.round(unscaledX * 10) / 10,
    pdfY: Math.round(unscaledY * 10) / 10,
  };
}

export function calculateRotatedDimensions(
  width: number,
  height: number,
  rotation: number
): { width: number; height: number } {
  const isPerpendicular = (rotation % 180) !== 0;
  return {
    width: isPerpendicular ? height : width,
    height: isPerpendicular ? width : height,
  };
}

/** A rectangle in points: x/y from the top-left of the displayed page, or bottom-left for PDF rects. */
export interface PointRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * A form box's place on the page as displayed, in points from the top-left
 * (before zoom). `page` is the visible box's size (CropBox clipped to
 * MediaBox, what PDF.js renders) and `origin` its lower-left corner in PDF
 * user space, which is where widget rects are measured from.
 */
export function widgetDisplayRect(
  rect: PointRect,
  page: { width: number; height: number },
  rotation: number,
  origin: { x?: number; y?: number } = {},
): PointRect {
  const transform = { zoom: 1, pageWidth: page.width, pageHeight: page.height, rotation };
  const x = rect.x - (origin.x ?? 0);
  const y = rect.y - (origin.y ?? 0);
  const a = pdfToDomPoint(x, page.height - y - rect.height, transform);
  const b = pdfToDomPoint(x + rect.width, page.height - y, transform);
  return {
    x: Math.min(a.domX, b.domX),
    y: Math.min(a.domY, b.domY),
    width: Math.abs(b.domX - a.domX),
    height: Math.abs(b.domY - a.domY),
  };
}
