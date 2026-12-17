// Core PDF manipulation and export engine using pdf-lib
import {
  PDFDocument,
  PDFPage,
  PDFFont,
  PDFImage,
  rgb,
  degrees,
  StandardFonts,
  PDFTextField,
  PDFCheckBox,
  PDFDropdown,
  PDFOptionList,
  PDFRadioGroup,
  PDFSignature,
  PDFButton,
  PDFName,
  PDFDict,
  PDFArray,
  PDFNumber,
  PDFString,
  PDFHexString,
  PDFObject,
  PDFRef,
  PDFStream,
  LineCapStyle,
  concatTransformationMatrix,
  popGraphicsState,
  pushGraphicsState,
} from 'pdf-lib';
import {
  SourceDocument,
  PageNode,
  OverlayObject,
  FormFieldInfo,
  FormWidgetInfo,
  ExportSettings,
  VerificationReport,
} from '../types';
import { computeSha256 } from '../utils/crypto';
import { sanitizeForms, isWidgetAnnotation, type SanitizeReport } from './forms/sanitize';
import { fillForm, flattenForm, encodable, type FillReport } from './forms/fill';
import { fontSizeFromStyle } from './forms/autoFit';
import { usefulTooltip } from './forms/inventory';
import { markSegments, TEXT_LINE_HEIGHT } from './forms/marks';

/** Stable error codes for callers that need to distinguish user/input failures
 * from a broken source file or an exporter regression. */
export type PdfEngineErrorCode =
  | 'INVALID_INPUT'
  | 'INVALID_SOURCE'
  | 'INVALID_PAGE_GRAPH'
  | 'UNSUPPORTED_OVERLAY'
  | 'EXPORT_FAILED'
  | 'VERIFICATION_FAILED';

export class PdfEngineError extends Error {
  readonly name = 'PdfEngineError';

  constructor(
    readonly code: PdfEngineErrorCode,
    message: string,
    readonly cause?: unknown,
  ) {
    super(message);
  }
}

function engineError(
  code: PdfEngineErrorCode,
  message: string,
  cause?: unknown,
): PdfEngineError {
  return new PdfEngineError(code, message, cause);
}

function cloneBytes(bytes: Uint8Array): Uint8Array {
  return new Uint8Array(bytes);
}

/**
 * A page as readers show it: the CropBox clipped to the MediaBox (what PDF.js
 * renders). x and y are its lower-left corner in the page's own user space.
 */
export interface PageViewBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DocumentInspection {
  pageCount: number;
  /**
   * Visible size of each page (CropBox clipped to MediaBox) and its /Rotate.
   * x and y are the visible box's lower-left corner in PDF user space: subtract
   * them from widget rects to place boxes on the rendered page.
   */
  pages: { width: number; height: number; rotation: number; x?: number; y?: number }[];
  formFields: FormFieldInfo[];
  hasSignatures: boolean;
  hasEncryption: boolean;
  fileSize: number;
  sha256: string;
  /** What the legacy-form guardrails fixed in the private copy (every export fixes the same). */
  repairs?: SanitizeReport;
  /** Text fields only: the box's own font size from its text style (0 means "auto"). */
  textSizes?: Record<string, number>;
}

// Convert hex color (#RRGGBB or #RGB) to pdf-lib rgb(r, g, b)
export function parseColor(hex?: string): { r: number; g: number; b: number } {
  if (!hex || !hex.startsWith('#')) {
    return { r: 0, g: 0, b: 0 };
  }
  let clean = hex.slice(1);
  if (clean.length === 3) {
    clean = clean.split('').map(c => c + c).join('');
  }
  if (clean.length !== 6) {
    return { r: 0, g: 0, b: 0 };
  }
  const r = parseInt(clean.substring(0, 2), 16) / 255;
  const g = parseInt(clean.substring(2, 4), 16) / 255;
  const b = parseInt(clean.substring(4, 6), 16) / 255;
  return { r: isNaN(r) ? 0 : r, g: isNaN(g) ? 0 : g, b: isNaN(b) ? 0 : b };
}

/** Field kinds where one name owning several boxes means they share an answer. */
const LINKABLE = new Set<FormFieldInfo['type']>(['text', 'checkbox', 'dropdown', 'option']);

function styleText(value: unknown): string | undefined {
  return value instanceof PDFString || value instanceof PDFHexString ? value.decodeText() : undefined;
}

export async function inspectPdfDocument(
  fileName: string,
  bytes: Uint8Array
): Promise<{ sourceDoc: SourceDocument; inspection: DocumentInspection }> {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    throw engineError('INVALID_INPUT', 'A non-empty Uint8Array is required to inspect a PDF.');
  }

  // PDFDocument.load may retain references to its input. Keep the source
  // immutable by hashing and storing a private copy rather than the caller's
  // mutable buffer.
  const sourceBytes = cloneBytes(bytes);
  const sha256 = await computeSha256(sourceBytes);
  let pdfDoc: PDFDocument;
  try {
    pdfDoc = await PDFDocument.load(sourceBytes, { ignoreEncryption: true });
  } catch (error) {
    throw engineError('INVALID_SOURCE', `Unable to parse PDF source${fileName ? ` "${fileName}"` : ''}.`, error);
  }
  
  const pageCount = pdfDoc.getPageCount();
  const pagesInfo: DocumentInspection['pages'] = [];
  
  for (let i = 0; i < pageCount; i++) {
    const page = pdfDoc.getPage(i);
    const { x, y, width, height } = pageViewBox(page);
    const rotation = page.getRotation().angle;
    pagesInfo.push({ width, height, rotation, x, y });
  }

  // The guardrails run on this private, parsed copy only; the retained source
  // bytes are never touched (the export proof re-hashes them).
  const repairs = sanitizeForms(pdfDoc);

  // Extract Form Fields
  const formFields: FormFieldInfo[] = [];
  const textSizes: Record<string, number> = {};
  try {
    const acroForm = pdfDoc.catalog.lookup(PDFName.of('AcroForm'));
    if (!(acroForm instanceof PDFDict)) throw new Error('No form');
    const formStyle = styleText(acroForm.lookup(PDFName.of('DA')));
    const form = pdfDoc.getForm();
    const fields = form.getFields();
    const pageRefs = pdfDoc.getPages().map(page => page.ref);
    const annotPage = new Map<unknown, number>();
    pdfDoc.getPages().forEach((page, index) => {
      for (const ref of page.node.Annots()?.asArray() ?? []) annotPage.set(pdfDoc.context.lookup(ref), index);
    });
    
    for (const field of fields) {
      try {
        const name = field.getName();
        let type: FormFieldInfo['type'] = 'text';
        let value: string | boolean = '';
        let options: string[] | undefined = undefined;

        if (field instanceof PDFTextField) {
          type = 'text';
          value = field.getText() || '';
        } else if (field instanceof PDFCheckBox) {
          type = 'checkbox';
          value = field.isChecked();
        } else if (field instanceof PDFDropdown) {
          type = 'dropdown';
          options = field.getOptions();
          const sel = field.getSelected();
          value = sel && sel.length > 0 ? sel[0] : '';
        } else if (field instanceof PDFOptionList) {
          type = 'option';
          options = field.getOptions();
          value = field.getSelected()[0] ?? '';
        } else if (field instanceof PDFRadioGroup) {
          type = 'radio';
          options = field.getOptions();
          value = field.getSelected() || '';
        } else if (field instanceof PDFSignature) {
          type = 'signature';
        } else if (field instanceof PDFButton) {
          type = 'button';
        }

        const widgets: FormWidgetInfo[] = [];
        const radioOptions = field instanceof PDFRadioGroup ? field.getOptions() : [];
        const widgetSizes: number[] = [];
        for (const [widgetIndex, widget] of field.acroField.getWidgets().entries()) {
          try {
            const pageRef = widget.P();
            const pageIndex = pageRef ? pageRefs.findIndex(ref => ref === pageRef) : -1;
            const index = pageIndex >= 0 ? pageIndex : annotPage.get(widget.dict) ?? -1;
            if (index < 0) continue;
            const numbers = widget.dict.lookup(PDFName.of('Rect'), PDFArray).asArray()
              .map(value => (pdfDoc.context.lookup(value) as PDFNumber).asNumber());
            const rect = {
              x: Math.min(numbers[0], numbers[2]), y: Math.min(numbers[1], numbers[3]),
              width: Math.abs(numbers[2] - numbers[0]), height: Math.abs(numbers[3] - numbers[1]),
            };
            // pdf-lib names buttons "0", "1"… and keeps the real choices in /Opt.
            const option = field instanceof PDFRadioGroup
              ? radioOptions[widgetIndex] ?? widget.getOnValue()?.decodeText()
              : undefined;
            widgets.push({ pageIndex: index, rect, option });
            const size = fontSizeFromStyle(styleText(widget.dict.lookup(PDFName.of('DA'))));
            if (size !== undefined) widgetSizes.push(size);
          } catch {
            // A widget with a broken rectangle can't be placed; skip it.
          }
        }

        let tooltip: string | undefined;
        try {
          const tu = field.acroField.dict.lookup(PDFName.of('TU'));
          tooltip = usefulTooltip(tu && 'decodeText' in tu ? (tu as { decodeText(): string }).decodeText() : undefined);
        } catch {
          // An unreadable tooltip is just left out.
        }

        if (field instanceof PDFTextField) {
          const fieldSize = fontSizeFromStyle(field.acroField.getDefaultAppearance()) ?? fontSizeFromStyle(formStyle) ?? 0;
          const sized = widgetSizes.filter(size => size > 0);
          textSizes[name] = sized.length ? Math.min(...sized) : fieldSize;
        }

        const existing = formFields.find(item => item.name === name);
        if (existing && LINKABLE.has(type) && existing.type === type) {
          // Two fields with one name act as one: typing fills both boxes.
          existing.widgets = [...(existing.widgets ?? []), ...widgets];
          existing.linked = true;
          if (!existing.rect && widgets[0]) {
            existing.rect = widgets[0].rect;
            existing.pageIndex = widgets[0].pageIndex;
          }
          continue;
        }
        if (existing) continue;

        formFields.push({
          name,
          type,
          value,
          options,
          readOnly: field.isReadOnly(),
          required: field.isRequired(),
          pageIndex: widgets[0]?.pageIndex ?? 0,
          rect: widgets[0]?.rect,
          widgets,
          tooltip,
          multiline: field instanceof PDFTextField ? field.isMultiline() : undefined,
          maxLength: field instanceof PDFTextField ? field.getMaxLength() : undefined,
          linked: LINKABLE.has(type) && widgets.length > 1,
        });
      } catch {
        // One unreadable field doesn't hide the rest.
      }
    }
  } catch {
    // Document does not have standard AcroForm
  }

  const sourceDoc: SourceDocument = {
    sourceId: `src_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
    fileName,
    fileSize: bytes.byteLength,
    sha256,
    originalSha256: sha256,
    bytes: sourceBytes,
    pageCount,
    encrypted: false,
    uploadedAt: Date.now(),
  };

  const inspection: DocumentInspection = {
    pageCount,
    pages: pagesInfo,
    formFields,
    hasSignatures: false,
    hasEncryption: false,
    fileSize: bytes.byteLength,
    sha256,
    repairs,
    textSizes,
  };

  return { sourceDoc, inspection };
}

function validateSourceDocuments(sources: SourceDocument[]): Map<string, SourceDocument> {
  if (!Array.isArray(sources) || sources.length === 0) {
    throw engineError('INVALID_SOURCE', 'At least one PDF source is required for export.');
  }

  const sourceMap = new Map<string, SourceDocument>();
  for (const source of sources) {
    if (!source || !source.sourceId || !(source.bytes instanceof Uint8Array) || source.bytes.byteLength === 0) {
      throw engineError('INVALID_SOURCE', 'Every source must have a non-empty Uint8Array and sourceId.');
    }
    if (sourceMap.has(source.sourceId)) {
      throw engineError('INVALID_SOURCE', `Duplicate sourceId "${source.sourceId}".`);
    }
    sourceMap.set(source.sourceId, source);
  }
  return sourceMap;
}

function validatePageGraph(
  pages: PageNode[],
  sourceMap: Map<string, SourceDocument>,
): void {
  if (!Array.isArray(pages) || pages.length === 0) {
    throw engineError('INVALID_PAGE_GRAPH', 'The export page graph must contain at least one page.');
  }

  const pageIds = new Set<string>();
  for (const page of pages) {
    if (!page || !page.pageId || pageIds.has(page.pageId)) {
      throw engineError('INVALID_PAGE_GRAPH', 'Every page must have a unique pageId.');
    }
    pageIds.add(page.pageId);
    if (![0, 90, 180, 270].includes(page.rotationDelta)) {
      throw engineError('INVALID_PAGE_GRAPH', `Page "${page.pageId}" has an invalid rotation.`);
    }
    if (!Number.isFinite(page.width) || page.width <= 0 || !Number.isFinite(page.height) || page.height <= 0) {
      throw engineError('INVALID_PAGE_GRAPH', `Page "${page.pageId}" has invalid dimensions.`);
    }
    if (page.isBlank || page.sourceId === 'blank') continue;

    const source = sourceMap.get(page.sourceId);
    if (!source) {
      throw engineError('INVALID_PAGE_GRAPH', `Page "${page.pageId}" references missing source "${page.sourceId}".`);
    }
    if (!Number.isInteger(page.sourcePageIndex) || page.sourcePageIndex < 0 || page.sourcePageIndex >= source.pageCount) {
      throw engineError(
        'INVALID_PAGE_GRAPH',
        `Page "${page.pageId}" references source page ${page.sourcePageIndex}, but source has ${source.pageCount} page(s).`,
      );
    }
  }
}

function selectPages(pages: PageNode[], settings: ExportSettings): PageNode[] {
  if (settings.pageRange === 'all') return pages;

  const requested = settings.customPages;
  if (settings.pageRange === 'custom' && (!requested || requested.length === 0)) {
    throw engineError('INVALID_PAGE_GRAPH', 'custom page range requires at least one 1-based page number.');
  }
  if (requested && requested.length > 0) {
    if (requested.some(pageNumber => !Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > pages.length)) {
      throw engineError('INVALID_PAGE_GRAPH', 'customPages must contain valid 1-based page numbers.');
    }
    const requestedSet = new Set(requested);
    return pages.filter((_, index) => requestedSet.has(index + 1));
  }

  // The settings shape has no selected page id. In the absence of an explicit
  // list, `current` deterministically means the first page in the graph.
  return pages.slice(0, 1);
}

function overlayBoundsAreValid(obj: OverlayObject): boolean {
  return [obj.x, obj.y, obj.width, obj.height].every(Number.isFinite) && obj.width >= 0 && obj.height >= 0;
}

function imageMimeType(dataUrl: string): 'png' | 'jpg' {
  const match = /^data:image\/(png|jpe?g);base64,/i.exec(dataUrl);
  if (!match) {
    throw engineError(
      'UNSUPPORTED_OVERLAY',
      'Only base64 PNG and JPEG image/signature overlays can be exported. Convert SVG or another format before adding it.',
    );
  }
  return match[1].toLowerCase() === 'png' ? 'png' : 'jpg';
}

const FONT_FILES: Record<string, StandardFonts> = {
  'Helvetica': StandardFonts.Helvetica,
  'Helvetica-Bold': StandardFonts.HelveticaBold,
  'Times-Roman': StandardFonts.TimesRoman,
  'Times-Roman-Bold': StandardFonts.TimesRomanBold,
  'Times-Roman-Italic': StandardFonts.TimesRomanItalic,
  'Courier': StandardFonts.Courier,
  'Courier-Bold': StandardFonts.CourierBold,
};

/** Fonts and images embedded once per output document, however often they are drawn. */
export interface OverlayResources {
  doc: PDFDocument;
  fonts: Map<string, Promise<PDFFont>>;
  images: Map<string, Promise<PDFImage>>;
  /** Characters a standard font couldn't show, replaced with "?". */
  replacedChars: number;
}

export function createOverlayResources(doc: PDFDocument): OverlayResources {
  return { doc, fonts: new Map(), images: new Map(), replacedChars: 0 };
}

function overlayFont(resources: OverlayResources, key: string): Promise<PDFFont> {
  let font = resources.fonts.get(key);
  if (!font) {
    font = resources.doc.embedFont(FONT_FILES[key] ?? StandardFonts.Helvetica);
    resources.fonts.set(key, font);
  }
  return font;
}

function overlayImage(resources: OverlayResources, dataUrl: string): Promise<PDFImage> {
  let image = resources.images.get(dataUrl);
  if (!image) {
    image = imageMimeType(dataUrl) === 'png' ? resources.doc.embedPng(dataUrl) : resources.doc.embedJpg(dataUrl);
    resources.images.set(dataUrl, image);
  }
  return image;
}

function boxNumbers(page: PDFPage, value: PDFObject | undefined): number[] | undefined {
  const { context } = page.doc;
  const array = value instanceof PDFRef ? context.lookup(value) : value;
  if (!(array instanceof PDFArray) || array.size() < 4) return undefined;
  const numbers = array.asArray().slice(0, 4).map(item => {
    const resolved = item instanceof PDFRef ? context.lookup(item) : item;
    return resolved instanceof PDFNumber ? resolved.asNumber() : NaN;
  });
  if (!numbers.every(Number.isFinite)) return undefined;
  const [x1, y1, x2, y2] = numbers;
  const box = [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)];
  return box[2] > box[0] && box[3] > box[1] ? box : undefined;
}

/**
 * The part of the page readers show: the CropBox clipped to the MediaBox,
 * falling back to the MediaBox (and to US Letter without one), the way PDF.js
 * picks its view. Screen, inspection and export all measure pages with it.
 */
export function pageViewBox(page: PDFPage): PageViewBox {
  let media: number[] | undefined;
  let crop: number[] | undefined;
  try {
    media = boxNumbers(page, page.node.getInheritableAttribute(PDFName.of('MediaBox')));
    crop = boxNumbers(page, page.node.getInheritableAttribute(PDFName.of('CropBox')));
  } catch {
    // An unreadable box falls back below.
  }
  let box = media ?? [0, 0, 612, 792];
  if (crop) {
    const clipped = [Math.max(crop[0], box[0]), Math.max(crop[1], box[1]), Math.min(crop[2], box[2]), Math.min(crop[3], box[3])];
    if (clipped[2] > clipped[0] && clipped[3] > clipped[1]) box = clipped;
  }
  return { x: box[0], y: box[1], width: box[2] - box[0], height: box[3] - box[1] };
}

export type FrameMatrix = [number, number, number, number, number, number];

export interface DisplayFrame {
  /** Displayed size: the visible box, turned by the page's rotation. */
  width: number;
  height: number;
  /** Maps the bottom-left "display" frame onto the page's own user space. */
  matrix: FrameMatrix;
}

/**
 * The page as the user sees it: overlay coordinates are points from the
 * top-left of the displayed page (its visible box after its /Rotate and any
 * added rotation). Returns the displayed size and the matrix that maps a
 * bottom-left "display" frame onto the page's own user space, so marks land
 * where they were placed and read upright on rotated pages.
 */
export function displayFrame(page: PDFPage): DisplayFrame {
  const { x, y, width, height } = pageViewBox(page);
  const angle = ((page.getRotation().angle % 360) + 360) % 360;
  const matrices: Record<number, FrameMatrix> = {
    0: [1, 0, 0, 1, 0, 0],
    90: [0, 1, -1, 0, width, 0],
    180: [-1, 0, 0, -1, width, height],
    270: [0, -1, 1, 0, 0, height],
  };
  const rotation = angle in matrices ? angle : 0;
  const [a, b, c, d, e, f] = matrices[rotation];
  const sideways = rotation % 180 !== 0;
  return {
    width: sideways ? height : width,
    height: sideways ? width : height,
    matrix: [a, b, c, d, e + x, f + y],
  };
}

function textFontKey(obj: OverlayObject) {
  const requestedFamily = obj.fontFamily || 'Helvetica';
  const family = requestedFamily === 'Times-Roman' || requestedFamily === 'Courier' ? requestedFamily : 'Helvetica';
  return family === 'Helvetica'
    ? (obj.fontWeight === 'bold' ? 'Helvetica-Bold' : 'Helvetica')
    : family === 'Times-Roman'
      ? (obj.fontStyle === 'italic' ? 'Times-Roman-Italic' : obj.fontWeight === 'bold' ? 'Times-Roman-Bold' : 'Times-Roman')
      : (obj.fontWeight === 'bold' ? 'Courier-Bold' : 'Courier');
}

/**
 * Burns overlays (text, marks, images, signatures) into one page. Shared by the
 * flattened and the editable export so both draw marks identically.
 */
export async function drawOverlaysOnPage(
  page: PDFPage,
  objects: OverlayObject[],
  resources: OverlayResources,
  frame: DisplayFrame = displayFrame(page),
) {
  if (objects.length === 0) return;
  for (const obj of objects) {
    if (!overlayBoundsAreValid(obj)) {
      throw engineError('INVALID_INPUT', `Overlay "${obj.id}" has invalid position or dimensions.`);
    }
  }
  const pHeight = frame.height;
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...frame.matrix));
  try {
    for (const obj of [...objects].sort((a, b) => a.zIndex - b.zIndex)) {
      // In the display frame (0, 0) is bottom-left; obj.y counts from the top.
      const pdfX = obj.x;
      const pdfY = pHeight - obj.y - obj.height;
      try {
        if (obj.type === 'text') {
          if (!obj.text) continue;
          const font = await overlayFont(resources, textFontKey(obj));
          // Name the font up front so pdf-lib doesn't embed a spare Helvetica.
          page.setFont(font);
          const fontSize = obj.fontSize || 12;
          const { r, g, b } = parseColor(obj.fontColor || '#000000');
          const opacity = obj.opacity ?? 1.0;

          if (obj.fillColor && obj.fillColor !== 'transparent') {
            const bg = parseColor(obj.fillColor);
            page.drawRectangle({
              x: pdfX - 4,
              y: pdfY - 2,
              width: obj.width + 8,
              height: obj.height + 4,
              color: rgb(bg.r, bg.g, bg.b),
              opacity: opacity * 0.9,
            });
          }

          const safe = encodable(obj.text, font);
          resources.replacedChars += safe.replaced;
          const lines = safe.text.replace(/\r\n?/g, '\n').split('\n');
          const lineHeight = fontSize * TEXT_LINE_HEIGHT;
          let currentY = pHeight - obj.y - fontSize;
          for (const line of lines) {
            const textWidth = font.widthOfTextAtSize(line, fontSize);
            const textX = obj.textAlign === 'center'
              ? pdfX + Math.max(0, (obj.width - textWidth) / 2)
              : obj.textAlign === 'right'
                ? pdfX + Math.max(0, obj.width - textWidth)
                : pdfX;
            if (line) page.drawText(line, { x: textX, y: currentY, size: fontSize, font, color: rgb(r, g, b), opacity });
            currentY -= lineHeight;
          }
        } else if (obj.type === 'rectangle') {
          const stroke = parseColor(obj.strokeColor || '#000000');
          const fill = obj.fillColor && obj.fillColor !== 'transparent' ? parseColor(obj.fillColor) : undefined;
          page.drawRectangle({
            x: pdfX,
            y: pdfY,
            width: obj.width,
            height: obj.height,
            borderColor: rgb(stroke.r, stroke.g, stroke.b),
            borderWidth: obj.strokeWidth || 2,
            color: fill ? rgb(fill.r, fill.g, fill.b) : undefined,
            opacity: obj.opacity ?? 1.0,
          });
        } else if (obj.type === 'highlight') {
          const color = parseColor(obj.fillColor || '#FFE814');
          page.drawRectangle({
            x: pdfX, y: pdfY, width: obj.width, height: obj.height, color: rgb(color.r, color.g, color.b), opacity: 0.35,
          });
        } else if (obj.type === 'underline' || obj.type === 'strikethrough' || obj.type === 'line') {
          const color = parseColor(obj.strokeColor || '#000000');
          const startY = obj.type === 'underline' ? pdfY : (obj.type === 'strikethrough' ? pdfY + obj.height / 2 : pdfY + obj.height);
          const endY = obj.type === 'line' ? pdfY : startY;
          page.drawLine({
            start: { x: pdfX, y: startY },
            end: { x: pdfX + obj.width, y: endY },
            thickness: obj.strokeWidth || 2,
            color: rgb(color.r, color.g, color.b),
            opacity: obj.opacity ?? 1.0,
          });
        } else if (obj.type === 'checkmark' || obj.type === 'crossmark') {
          const color = parseColor(obj.strokeColor || (obj.type === 'checkmark' ? '#10B981' : '#000000'));
          const line = {
            thickness: obj.strokeWidth || 3,
            color: rgb(color.r, color.g, color.b),
            opacity: obj.opacity ?? 1,
            lineCap: LineCapStyle.Round,
          };
          // Same geometry as the on-screen marks (see markPaths).
          for (const [start, end] of markSegments(obj.type, obj.width, obj.height)) {
            page.drawLine({
              ...line,
              start: { x: pdfX + start.x, y: pdfY + obj.height - start.y },
              end: { x: pdfX + end.x, y: pdfY + obj.height - end.y },
            });
          }
        } else if (obj.type === 'arrow') {
          const color = parseColor(obj.strokeColor || '#10B981');
          const strokeWidth = obj.strokeWidth || 3;
          const start = { x: pdfX, y: pdfY + obj.height };
          const end = { x: pdfX + obj.width, y: pdfY };
          page.drawLine({ start, end, thickness: strokeWidth, color: rgb(color.r, color.g, color.b), opacity: obj.opacity ?? 1 });
          const angle = Math.atan2(end.y - start.y, end.x - start.x);
          const head = Math.min(12, Math.max(5, strokeWidth * 3));
          for (const wing of [angle + Math.PI * 0.8, angle - Math.PI * 0.8]) {
            page.drawLine({
              start: end,
              end: { x: end.x - Math.cos(wing) * head, y: end.y - Math.sin(wing) * head },
              thickness: strokeWidth,
              color: rgb(color.r, color.g, color.b),
              opacity: obj.opacity ?? 1,
            });
          }
        } else if (obj.type === 'image' || obj.type === 'signature') {
          if (!obj.imageDataUrl) {
            throw engineError('INVALID_INPUT', `${obj.type} overlay "${obj.id}" is missing imageDataUrl.`);
          }
          try {
            const image = await overlayImage(resources, obj.imageDataUrl);
            page.drawImage(image, { x: pdfX, y: pdfY, width: obj.width, height: obj.height, opacity: obj.opacity ?? 1.0 });
          } catch (imgErr) {
            if (imgErr instanceof PdfEngineError) throw imgErr;
            throw engineError('UNSUPPORTED_OVERLAY', `Unable to embed ${obj.type} overlay "${obj.id}".`, imgErr);
          }
        } else if (obj.type === 'freehand') {
          if (!obj.points || obj.points.length < 2) continue;
          const color = parseColor(obj.strokeColor || '#000000');
          for (let p = 0; p < obj.points.length - 1; p++) {
            const pt1 = obj.points[p];
            const pt2 = obj.points[p + 1];
            page.drawLine({
              start: { x: pt1.x, y: pHeight - pt1.y },
              end: { x: pt2.x, y: pHeight - pt2.y },
              thickness: obj.strokeWidth || 2,
              color: rgb(color.r, color.g, color.b),
              opacity: obj.opacity ?? 1.0,
            });
          }
        } else {
          throw engineError('UNSUPPORTED_OVERLAY', `Overlay type "${obj.type}" cannot be exported.`);
        }
      } catch (objErr) {
        if (objErr instanceof PdfEngineError) throw objErr;
        throw engineError('EXPORT_FAILED', `Unable to render overlay "${obj.id}" (${obj.type}).`, objErr);
      }
    }
  } finally {
    page.pushOperators(popGraphicsState());
  }
}

/** /NM prefix of the annotations that carry marks in an editable copy. */
export const MARK_ANNOTATION_PREFIX = 'pdfmanager-mark-';

const MARK_LABELS: Partial<Record<OverlayObject['type'], string>> = {
  text: 'Text', image: 'Image', signature: 'Signature', checkmark: 'Tick', crossmark: 'Cross',
  freehand: 'Drawing', highlight: 'Highlight', underline: 'Underline', strikethrough: 'Strikethrough',
  rectangle: 'Rectangle', line: 'Line', arrow: 'Arrow',
};

/** A generous box around everything one overlay draws, in the bottom-left display frame. */
async function overlayExtent(obj: OverlayObject, frameHeight: number, resources: OverlayResources): Promise<number[]> {
  const left = obj.x;
  const bottom = frameHeight - obj.y - obj.height;
  const grow = (box: number[], by: number) => [box[0] - by, box[1] - by, box[2] + by, box[3] + by];
  if (obj.type === 'text') {
    const font = await overlayFont(resources, textFontKey(obj));
    const size = obj.fontSize || 12;
    const lines = encodable(obj.text ?? '', font).text.replace(/\r\n?/g, '\n').split('\n');
    const widest = Math.max(0, ...lines.map(line => font.widthOfTextAtSize(line, size)));
    const top = frameHeight - obj.y;
    const lastBaseline = top - size - (lines.length - 1) * size * TEXT_LINE_HEIGHT;
    // Text can run past its box; the background reaches 4 pt out and 2 pt down.
    return grow([left - 4, Math.min(bottom - 2, lastBaseline - size * 0.4), left + Math.max(obj.width, widest) + 4, top + 2], 2);
  }
  let box = [left, bottom, left + obj.width, bottom + obj.height];
  if (obj.type === 'freehand' && obj.points?.length) {
    const xs = obj.points.map(point => point.x);
    const ys = obj.points.map(point => frameHeight - point.y);
    box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  }
  const stroke = obj.strokeWidth || 3;
  return grow(box, stroke + (obj.type === 'arrow' ? 12 : 0) + 2);
}

/** A display-frame box mapped onto the page and clipped to what readers show; undefined when nothing is left. */
function boxOnPage(frame: DisplayFrame, view: PageViewBox, box: number[]): number[] | undefined {
  const [a, b, c, d, e, f] = frame.matrix;
  const corners = [[box[0], box[1]], [box[2], box[1]], [box[0], box[3]], [box[2], box[3]]]
    .map(([x, y]) => [a * x + c * y + e, b * x + d * y + f]);
  const x1 = Math.max(view.x, Math.min(...corners.map(point => point[0])));
  const y1 = Math.max(view.y, Math.min(...corners.map(point => point[1])));
  const x2 = Math.min(view.x + view.width, Math.max(...corners.map(point => point[0])));
  const y2 = Math.min(view.y + view.height, Math.max(...corners.map(point => point[1])));
  return x2 > x1 && y2 > y1 ? [x1, y1, x2, y2] : undefined;
}

/**
 * Editable copy: puts each overlay in its own printable, locked Stamp
 * annotation appended after the page's boxes. Widgets paint over the page
 * content, so marks drawn into the content would hide under a box with a
 * background (/MK /BG); annotations paint in /Annots order, so these sit on
 * top. Each appearance is drawn with the same code as the flattened copy, in
 * page user space (BBox = Rect, identity matrix). Returns how many were added.
 */
export async function stampOverlaysOnPage(page: PDFPage, objects: OverlayObject[], resources: OverlayResources): Promise<number> {
  if (objects.length === 0) return 0;
  for (const obj of objects) {
    if (!overlayBoundsAreValid(obj)) {
      throw engineError('INVALID_INPUT', `Overlay "${obj.id}" has invalid position or dimensions.`);
    }
  }
  const { doc } = page;
  const { context } = doc;
  const frame = displayFrame(page);
  const view = pageViewBox(page);
  let added = 0;
  for (const obj of [...objects].sort((a, b) => a.zIndex - b.zIndex)) {
    if (obj.type === 'text' && !obj.text) continue;
    if (obj.type === 'freehand' && (!obj.points || obj.points.length < 2)) continue;
    const rect = boxOnPage(frame, view, await overlayExtent(obj, frame.height, resources));
    if (!rect) continue;
    // A scratch page that never joins the page tree collects the drawing.
    const scratch = PDFPage.create(doc);
    await drawOverlaysOnPage(scratch, [obj], resources, frame);
    const contents = scratch.node.Contents();
    const streamRef = contents instanceof PDFArray ? contents.get(0) : undefined;
    const stream = streamRef instanceof PDFRef ? context.lookup(streamRef) : undefined;
    const pageResources = scratch.node.Resources();
    context.delete(scratch.ref);
    if (!(streamRef instanceof PDFRef) || !(stream instanceof PDFStream) || !pageResources) {
      throw engineError('EXPORT_FAILED', `Unable to render overlay "${obj.id}" (${obj.type}).`);
    }
    stream.dict.set(PDFName.of('Type'), PDFName.of('XObject'));
    stream.dict.set(PDFName.of('Subtype'), PDFName.of('Form'));
    stream.dict.set(PDFName.of('BBox'), context.obj(rect));
    stream.dict.set(PDFName.of('Resources'), pageResources);
    const annot = context.register(context.obj({
      Type: 'Annot',
      Subtype: 'Stamp',
      Rect: rect,
      // Print (4) + ReadOnly (64) + Locked (128): printed, not clickable, not movable.
      F: 4 | 64 | 128,
      P: page.ref,
      NM: PDFString.of(`${MARK_ANNOTATION_PREFIX}${obj.id}`),
      Contents: PDFHexString.fromText(MARK_LABELS[obj.type] ?? 'Mark'),
      AP: { N: streamRef },
    }));
    page.node.addAnnot(annot);
    added += 1;
  }
  return added;
}

/**
 * Why a fillable copy can't be made from this page list, or null when it can.
 * Editable export keeps the original file's structure, so the pages must be
 * exactly one source's pages, in order (rotation is fine).
 */
export function editableExportBlocker(
  pages: PageNode[],
  settings?: Pick<ExportSettings, 'pageRange'>,
  sources?: Pick<SourceDocument, 'sourceId' | 'pageCount'>[],
): string | null {
  if (!pages.length) return 'There are no pages to save.';
  if (settings && settings.pageRange !== 'all') return 'Only a whole document can stay fillable.';
  if (pages.some(page => page.isBlank || page.sourceId === 'blank')) {
    return 'A blank page was added, so only a flattened copy can be made.';
  }
  if (new Set(pages.map(page => page.sourceId)).size > 1) {
    return 'Pages from another PDF were added, so only a flattened copy can be made.';
  }
  if (pages.some((page, index) => page.sourcePageIndex !== index)) {
    return 'Pages were moved, copied or removed, so only a flattened copy can be made.';
  }
  const source = sources?.find(item => item.sourceId === pages[0].sourceId);
  if (source && source.pageCount !== pages.length) {
    return 'Pages were removed, so only a flattened copy can be made.';
  }
  return null;
}

interface ProofInput {
  pdfBytes: Uint8Array;
  expectedPages: number;
  sources: SourceDocument[];
  sourceHashes: Map<string, string>;
  fill: FillReport[];
  overlayResources: OverlayResources;
  /**
   * Editable: the form must reopen with this many fields and carry this many
   * mark annotations. Flattened: no boxes may remain.
   */
  form: { mode: 'editable'; fieldCount: number; marks: number } | { mode: 'flattened'; hadFields: boolean };
}

async function proofPass(input: ProofInput): Promise<VerificationReport> {
  const { pdfBytes, expectedPages } = input;
  const outputSha = await computeSha256(pdfBytes);
  const checks: VerificationReport['checks'] = [];

  const headerStr = String.fromCharCode(...pdfBytes.slice(0, 5));
  const hasValidHeader = headerStr.startsWith('%PDF-');
  checks.push({
    name: 'PDF Header Integrity',
    passed: hasValidHeader,
    detail: hasValidHeader ? `Valid PDF structure (${headerStr})` : 'Invalid PDF Magic Header',
  });

  let reopenedCount = 0;
  let reopened: PDFDocument | undefined;
  try {
    reopened = await PDFDocument.load(pdfBytes);
    reopenedCount = reopened.getPageCount();
    checks.push({
      name: 'Structural Reopen Test',
      passed: reopenedCount === expectedPages,
      detail: `Reopened output: verified ${reopenedCount} pages matched target ${expectedPages}`,
    });
  } catch (err) {
    checks.push({
      name: 'Structural Reopen Test',
      passed: false,
      detail: `Failed to reopen staged output: ${err instanceof Error ? err.message : String(err)}`,
    });
  }

  if (input.form.mode === 'editable') {
    let count = -1;
    try {
      count = reopened && reopened.catalog.lookup(PDFName.of('AcroForm')) instanceof PDFDict
        ? reopened.getForm().getFields().length : 0;
    } catch {
      count = -1;
    }
    const expected = input.form.fieldCount;
    checks.push({
      name: 'Fillable Boxes Kept',
      passed: count === expected,
      detail: count === expected
        ? `Reopened form still has ${expected} ${expected === 1 ? 'field' : 'fields'}`
        : `Expected ${expected} fields, found ${count < 0 ? 'an unreadable form' : count}`,
    });
  } else if (input.form.hadFields) {
    let left = -1;
    try {
      left = reopened ? reopened.getPages().reduce((total, page) => total + (page.node.Annots()?.asArray() ?? [])
        .filter(ref => {
          const dict = reopened!.context.lookup(ref);
          return dict instanceof PDFDict && isWidgetAnnotation(dict);
        }).length, 0) : -1;
    } catch {
      left = -1;
    }
    checks.push({
      name: 'Answers Burned In',
      passed: left === 0,
      detail: left === 0 ? 'No fillable boxes remain; answers are part of the page' : `${left < 0 ? 'Some' : left} fillable boxes remain`,
    });
  }

  if (input.form.mode === 'editable' && input.form.marks > 0) {
    let found = -1;
    try {
      found = reopened ? reopened.getPages().reduce((total, page) => total + (page.node.Annots()?.asArray() ?? [])
        .filter(ref => {
          const dict = reopened!.context.lookup(ref);
          const name = dict instanceof PDFDict ? dict.lookup(PDFName.of('NM')) : undefined;
          return (name instanceof PDFString || name instanceof PDFHexString) && name.decodeText().startsWith(MARK_ANNOTATION_PREFIX);
        }).length, 0) : -1;
    } catch {
      found = -1;
    }
    const expected = input.form.marks;
    checks.push({
      name: 'Marks On Top',
      passed: found === expected,
      detail: found === expected
        ? `${expected} ${expected === 1 ? 'mark sits' : 'marks sit'} above the boxes, so no box background hides them`
        : `Expected ${expected} marks above the boxes, found ${found < 0 ? 'none readable' : found}`,
    });
  }

  const failed = input.fill.flatMap(report => report.failed);
  if (failed.length) {
    checks.push({
      name: 'Answers Drawn',
      passed: false,
      detail: `Could not draw the answer in ${failed.length} ${failed.length === 1 ? 'box' : 'boxes'}: ${failed.slice(0, 5).join(', ')}`,
    });
  }
  const keptLook = input.fill.flatMap(report => report.keptLook);
  if (keptLook.length) {
    checks.push({
      name: 'Boxes Kept As They Were',
      passed: true,
      detail: `${keptLook.length} ${keptLook.length === 1 ? 'box' : 'boxes'} you didn't change couldn't be redrawn and keep the look ${keptLook.length === 1 ? 'it' : 'they'} had in the file: ${keptLook.slice(0, 5).join(', ')}`,
    });
  }
  const boxChars = input.fill.reduce((total, report) => total + report.replacedChars, 0);
  const markChars = input.overlayResources.replacedChars;
  if (boxChars || markChars) {
    const count = (n: number) => `${n} ${n === 1 ? 'character' : 'characters'}`;
    const parts: string[] = [];
    if (boxChars) {
      parts.push(input.form.mode === 'editable'
        ? `${count(boxChars)} in the boxes show as "?" (the saved answers keep the real characters)`
        : `${count(boxChars)} in the boxes became "?"`);
    }
    if (markChars) parts.push(`${count(markChars)} in placed text became "?"`);
    checks.push({
      name: 'Characters',
      passed: true,
      detail: `The standard PDF fonts can't show every character: ${parts.join('; ')}`,
    });
  }

  let workingCopySafe = true;
  for (const src of input.sources) {
    const currentSrcHash = await computeSha256(src.bytes);
    if (currentSrcHash !== input.sourceHashes.get(src.sourceId)) workingCopySafe = false;
  }
  const fixes = input.sources.reduce((total, src) => total + (src.boxFixes ?? 0), 0);
  const edited = input.sources.some(src => (src.originalSha256 ?? src.sha256) !== src.sha256);
  checks.push({
    name: 'Your File Untouched',
    passed: workingCopySafe,
    detail: !workingCopySafe
      ? 'The working copy changed while this copy was being made'
      : edited
        ? `Your file on disk is never changed. This copy was made from a working copy that includes ${fixes || 'some'} box ${fixes === 1 ? 'fix' : 'fixes'} (unlinked boxes), so it is not byte-identical to the file you opened`
        : 'Your file on disk is never changed, and the working copy still matches the file you opened byte for byte (SHA-256)',
  });

  const hasSize = pdfBytes.byteLength > 100;
  checks.push({
    name: 'Output Payload Bounds',
    passed: hasSize,
    detail: `Staged byte payload: ${pdfBytes.byteLength.toLocaleString()} bytes`,
  });

  return {
    isValid: checks.every(c => c.passed),
    pageCount: reopenedCount || expectedPages,
    byteLength: pdfBytes.byteLength,
    sha256: outputSha,
    verifiedAt: Date.now(),
    checks,
  };
}

async function loadSourceCopy(src: SourceDocument) {
  try {
    // Loading a clone prevents any pdf-lib mutation from reaching the bytes
    // retained by the project state.
    return await PDFDocument.load(cloneBytes(src.bytes));
  } catch (error) {
    throw engineError('INVALID_SOURCE', `Unable to parse source "${src.fileName || src.sourceId}" during export.`, error);
  }
}

function applyRotation(page: PDFPage, delta: PageNode['rotationDelta']) {
  if (delta === 0) return;
  const current = page.getRotation().angle;
  page.setRotation(degrees((((current + delta) % 360) + 360) % 360));
}

export async function exportModifiedPdf(
  sources: SourceDocument[],
  pages: PageNode[],
  objects: OverlayObject[],
  formValues: Record<string, string | boolean>,
  settings: ExportSettings
): Promise<{ pdfBytes: Uint8Array; verification: VerificationReport }> {
  if (!settings || settings.format !== 'final' || settings.quality !== 'balanced' || typeof settings.flattenForms !== 'boolean') {
    throw engineError('INVALID_INPUT', 'Export settings must include a valid format and quality.');
  }
  const sourceMap = validateSourceDocuments(sources);
  validatePageGraph(pages, sourceMap);
  if (!Array.isArray(objects)) {
    throw engineError('INVALID_INPUT', 'Overlay objects must be an array.');
  }
  const pagesToProcess = selectPages(pages, settings);
  if (pagesToProcess.length === 0) {
    throw engineError('INVALID_PAGE_GRAPH', 'The selected page range contains no pages.');
  }
  const sourceHashes = new Map<string, string>();
  for (const src of sources) sourceHashes.set(src.sourceId, await computeSha256(src.bytes));

  if (!settings.flattenForms) {
    const blocker = editableExportBlocker(pagesToProcess, settings, sources);
    const source = sourceMap.get(pagesToProcess[0].sourceId);
    if (blocker || !source) {
      throw engineError('INVALID_INPUT', blocker ?? 'Pages were moved, copied or removed, so only a flattened copy can be made.');
    }
    return exportEditable(source, pagesToProcess, objects, formValues, sources, sourceHashes);
  }

  let outputDoc: PDFDocument;
  try {
    outputDoc = await PDFDocument.create();
  } catch (error) {
    throw engineError('EXPORT_FAILED', 'Unable to create output PDF document.', error);
  }
  const overlayResources = createOverlayResources(outputDoc);

  // Each source is filled, fitted and flattened on its own private copy:
  // copied pages carry widgets but not the form, so answers are burned in first.
  const sourceDocMap = new Map<string, PDFDocument>();
  const fillReports: FillReport[] = [];
  let hadFields = false;
  const usedSources = new Set(pagesToProcess.map(page => page.sourceId));
  for (const src of sources) {
    if (!usedSources.has(src.sourceId)) continue;
    const loadedSrc = await loadSourceCopy(src);
    try {
      const fill = await fillForm(loadedSrc, formValues);
      fillReports.push(fill);
      if (fill.fieldCount > 0) hadFields = true;
      flattenForm(loadedSrc);
    } catch {
      // A form pdf-lib can't read at all is copied as it looks.
    }
    sourceDocMap.set(src.sourceId, loadedSrc);
  }

  for (const pageNode of pagesToProcess) {
    let outputPage: PDFPage;
    if (pageNode.isBlank || !sourceDocMap.has(pageNode.sourceId)) {
      outputPage = outputDoc.addPage([pageNode.width || 612, pageNode.height || 792]);
    } else {
      const srcDoc = sourceDocMap.get(pageNode.sourceId)!;
      try {
        const [copiedPage] = await outputDoc.copyPages(srcDoc, [pageNode.sourcePageIndex]);
        outputPage = outputDoc.addPage(copiedPage);
      } catch (error) {
        throw engineError('EXPORT_FAILED', `Unable to copy source page ${pageNode.sourcePageIndex} for "${pageNode.pageId}".`, error);
      }
    }
    applyRotation(outputPage, pageNode.rotationDelta);
    await drawOverlaysOnPage(outputPage, objects.filter(obj => obj.pageId === pageNode.pageId), overlayResources);
  }

  let pdfBytes: Uint8Array;
  try {
    pdfBytes = await outputDoc.save({ useObjectStreams: true, updateFieldAppearances: false });
  } catch (error) {
    throw engineError('EXPORT_FAILED', 'Unable to write the flattened copy.', error);
  }
  const verification = await proofPass({
    pdfBytes,
    expectedPages: pagesToProcess.length,
    sources,
    sourceHashes,
    fill: fillReports,
    overlayResources,
    form: { mode: 'flattened', hadFields },
  });
  return { pdfBytes, verification };
}

/** Keeps the boxes fillable: edits a copy of the one source in place instead of composing a new file. */
async function exportEditable(
  source: SourceDocument,
  pagesToProcess: PageNode[],
  objects: OverlayObject[],
  formValues: Record<string, string | boolean>,
  sources: SourceDocument[],
  sourceHashes: Map<string, string>,
): Promise<{ pdfBytes: Uint8Array; verification: VerificationReport }> {
  const doc = await loadSourceCopy(source);
  let fill: FillReport;
  try {
    fill = await fillForm(doc, formValues);
  } catch (error) {
    throw engineError('EXPORT_FAILED', 'Unable to fill in the form.', error);
  }
  const overlayResources = createOverlayResources(doc);
  const docPages = doc.getPages();
  let marks = 0;
  for (const [index, pageNode] of pagesToProcess.entries()) {
    const page = docPages[index];
    applyRotation(page, pageNode.rotationDelta);
    marks += await stampOverlaysOnPage(page, objects.filter(obj => obj.pageId === pageNode.pageId), overlayResources);
  }
  let pdfBytes: Uint8Array;
  try {
    // Object streams are safe: fillForm's sanitizer moved inline streams (which
    // can't sit inside one) out into objects of their own.
    pdfBytes = await doc.save({ useObjectStreams: true, updateFieldAppearances: false });
  } catch (error) {
    throw engineError('EXPORT_FAILED', 'Unable to write the fillable copy.', error);
  }
  const verification = await proofPass({
    pdfBytes,
    expectedPages: pagesToProcess.length,
    sources,
    sourceHashes,
    fill: [fill],
    overlayResources,
    form: { mode: 'editable', fieldCount: fill.fieldCount, marks },
  });
  return { pdfBytes, verification };
}

export function downloadBlob(bytes: Uint8Array, fileName: string, mimeType = 'application/pdf') {
  const blob = new Blob([bytes], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName.endsWith('.pdf') ? fileName : `${fileName}.pdf`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
