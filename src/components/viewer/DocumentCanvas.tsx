import React, { useRef, useEffect, useState } from 'react';
import { useEditor } from '../../context/EditorContext';
import { ArmedStamp, FormFieldInfo, FormWidgetInfo, OverlayObject, PageNode, Point } from '../../types';
import { renderPdfPageToCanvas } from '../../engine/pdfRenderer';
import { calculateRotatedDimensions, pdfToDomPoint } from '../../utils/coordinates';
import { generateId } from '../../utils/crypto';
import { markSegments, overlayTextWidth, TEXT_LINE_HEIGHT, todayStamp } from '../../engine/forms/marks';
import { announceFieldFocus, boxKey, onFieldFocus } from '../forms/fields/focusSync';
import { fieldFit } from '../forms/fields/fit';
import { fieldLabel } from '../../engine/forms/inventory';
import { onSignBoxRequest, requestSignBox, requestSignTool, type SignBoxRequest } from '../forms/fields/signTool';
import { SignatureModal } from '../modals/SignatureModal';
import { PenLine } from 'lucide-react';

/** Sign-mode tools that place something where you click. */
export const PLACING_TOOLS = ['text', 'checkmark', 'crossmark', 'date', 'signature', 'initials'] as const;
type PlacingTool = typeof PLACING_TOOLS[number];

const SIGN_TEXT_SIZE = 11;
const MARK_SIZE = 14;
const STAMP_WIDTH = { signature: 160, initials: 60 } as const;
const STAMP_MAX_HEIGHT = { signature: 70, initials: 36 } as const;

type StampKind = 'signature' | 'initials';
interface Rect { x: number; y: number; width: number; height: number }

function stampAspect(stamp: { pixelWidth: number; pixelHeight: number } | null) {
  return stamp && stamp.pixelWidth > 0 && stamp.pixelHeight > 0 ? stamp.pixelHeight / stamp.pixelWidth : 0.35;
}

/** The size an item will have when placed, in points. */
function placementSize(tool: PlacingTool, stamp: { pixelWidth: number; pixelHeight: number } | null) {
  if (tool === 'checkmark' || tool === 'crossmark') return { width: MARK_SIZE, height: MARK_SIZE };
  if (tool === 'text' || tool === 'date') {
    const text = tool === 'date' ? todayStamp() : '';
    return { width: Math.max(40, overlayTextWidth(text, SIGN_TEXT_SIZE) + 4), height: SIGN_TEXT_SIZE * TEXT_LINE_HEIGHT };
  }
  const kind = tool;
  const aspect = stampAspect(stamp);
  let width: number = STAMP_WIDTH[kind];
  let height = width * aspect;
  if (height > STAMP_MAX_HEIGHT[kind]) {
    height = STAMP_MAX_HEIGHT[kind];
    width = height / aspect;
  }
  return { width, height };
}

/** Where the item's top-left goes for a click: text starts at the click, marks and stamps centre on it. */
function placementOrigin(tool: PlacingTool, click: Point, size: { width: number; height: number }) {
  if (tool === 'text' || tool === 'date') return { x: click.x, y: click.y - size.height / 2 };
  return { x: click.x - size.width / 2, y: click.y - size.height / 2 };
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

/** A signature or initials inside a signature box: as large as fits (up to its usual size), centred. */
function stampInBox(kind: StampKind, stamp: { pixelWidth: number; pixelHeight: number } | null, box: Rect): Rect {
  const aspect = stampAspect(stamp);
  let width = Math.min(box.width, STAMP_WIDTH[kind]);
  let height = width * aspect;
  const maxHeight = Math.min(box.height, STAMP_MAX_HEIGHT[kind]);
  if (height > maxHeight) {
    height = maxHeight;
    width = height / aspect;
  }
  return { x: box.x + (box.width - width) / 2, y: box.y + (box.height - height) / 2, width, height };
}

/** A box's place on the page as displayed, in points from the top-left (before zoom). */
function widgetDisplayRect(rect: FormWidgetInfo['rect'], page: PageNode, rotation: number): Rect {
  const transform = { zoom: 1, pageWidth: page.width, pageHeight: page.height, rotation };
  const a = pdfToDomPoint(rect.x, page.height - rect.y - rect.height, transform);
  const b = pdfToDomPoint(rect.x + rect.width, page.height - rect.y, transform);
  return {
    x: Math.min(a.domX, b.domX),
    y: Math.min(a.domY, b.domY),
    width: Math.abs(b.domX - a.domX),
    height: Math.abs(b.domY - a.domY),
  };
}

/** Page rotation as displayed: the page's own /Rotate plus any rotation added here. */
function displayRotation(page: PageNode, ownRotation: number | undefined) {
  return ((((ownRotation ?? 0) + page.rotationDelta) % 360) + 360) % 360;
}

export const DocumentCanvas: React.FC = () => {
  const {
    state,
    inspections,
    setSelectedObjects,
    setSelectedPage,
    addObject,
    updateObject,
    armedStamp,
    setArmedStamp,
    setMode,
    setTool,
  } = useEditor();

  const containerRef = useRef<HTMLDivElement>(null);
  const ghostRef = useRef<HTMLDivElement>(null);
  const [activeDrawingId, setActiveDrawingId] = useState<string | null>(null);
  const [isCreatingShape, setIsCreatingShape] = useState(false);
  const [creationStart, setCreationStart] = useState<Point | null>(null);
  const [creationPageId, setCreationPageId] = useState<string | null>(null);
  const [draggedObjectId, setDraggedObjectId] = useState<string | null>(null);
  const [dragOffset, setDragOffset] = useState<Point>({ x: 0, y: 0 });
  const [resizingHandle, setResizingHandle] = useState<string | null>(null);
  const [resizeInitial, setResizeInitial] = useState<{ x: number; y: number; w: number; h: number; mouseX: number; mouseY: number } | null>(null);
  const [focusTextId, setFocusTextId] = useState<string | null>(null);
  const [signatureOpen, setSignatureOpen] = useState(false);
  // A click (or a signature box) waiting for the signature dialog to finish.
  const [pendingStamp, setPendingStamp] = useState<{ pageId: string; click: Point; kind: StampKind; box?: Rect } | null>(null);

  const selectedObject = state.objects.find(o => state.selectedObjectIds.includes(o.id));
  const placingTool = state.activeMode === 'form' && (PLACING_TOOLS as readonly string[]).includes(state.activeTool)
    ? state.activeTool as PlacingTool
    : null;
  const stampReady = placingTool && (placingTool === 'signature' || placingTool === 'initials')
    ? armedStamp?.kind === placingTool ? armedStamp : null
    : null;

  const pageRotation = (page: PageNode) =>
    displayRotation(page, page.isBlank ? 0 : inspections.get(page.sourceId)?.pages[page.sourcePageIndex]?.rotation);

  const displaySize = (page: PageNode) => calculateRotatedDimensions(page.width, page.height, pageRotation(page));

  /** The page's signature boxes, as displayed. */
  const signatureBoxes = (page: PageNode) => {
    if (page.isBlank) return [];
    const rotation = pageRotation(page);
    return (inspections.get(page.sourceId)?.formFields ?? [])
      .filter(field => field.type === 'signature')
      .flatMap(field => (field.widgets ?? []).flatMap((widget, widgetIndex) => (
        widget.pageIndex === page.sourcePageIndex && widget.rect.width > 0 && widget.rect.height > 0
          ? [{ name: field.name, widgetIndex, rect: widgetDisplayRect(widget.rect, page, rotation) }]
          : []
      )));
  };

  const signatureBoxAt = (page: PageNode, click: Point) => signatureBoxes(page).find(({ rect }) =>
    click.x >= rect.x && click.x <= rect.x + rect.width && click.y >= rect.y && click.y <= rect.y + rect.height)?.rect;

  /** Where a placed item goes: marks and text by the click; stamps snap into a signature box under it. */
  const placementRect = (tool: PlacingTool, page: PageNode, click: Point, stamp: ArmedStamp | null, box?: Rect): Rect => {
    if ((tool === 'signature' || tool === 'initials') && box) return stampInBox(tool, stamp, box);
    const bounds = displaySize(page);
    const size = placementSize(tool, stamp);
    const origin = placementOrigin(tool, click, size);
    return {
      x: clamp(origin.x, 0, bounds.width - size.width),
      y: clamp(origin.y, 0, bounds.height - size.height),
      ...size,
    };
  };

  const place = (tool: PlacingTool, page: PageNode, click: Point, box?: Rect) => {
    const stamp = tool === 'signature' || tool === 'initials' ? (armedStamp?.kind === tool ? armedStamp : null) : null;
    const target = box ?? (tool === 'signature' || tool === 'initials' ? signatureBoxAt(page, click) : undefined);
    const { x, y, ...size } = placementRect(tool, page, click, stamp, target);
    if (tool === 'text' || tool === 'date') {
      const id = addObject({
        pageId: page.pageId,
        type: 'text',
        x, y,
        width: size.width,
        height: size.height,
        text: tool === 'date' ? todayStamp() : '',
        fontSize: SIGN_TEXT_SIZE,
        fontFamily: 'Helvetica',
        fontColor: '#000000',
        fontWeight: 'normal',
      });
      if (tool === 'text') setFocusTextId(id);
    } else if (tool === 'checkmark' || tool === 'crossmark') {
      addObject({
        pageId: page.pageId,
        type: tool,
        x, y,
        width: size.width,
        height: size.height,
        strokeColor: '#000000',
        strokeWidth: 1.6,
      });
    } else if (stamp) {
      addObject({
        pageId: page.pageId,
        type: 'signature',
        x, y,
        width: size.width,
        height: size.height,
        imageDataUrl: stamp.dataUrl,
        signatureType: stamp.signatureType,
        signerName: stamp.signerName,
        signedAt: Date.now(),
      });
    }
  };

  // A signature made after clicking the page lands where that click (or box) was.
  // Closing the dialog without making one forgets the click.
  useEffect(() => {
    if (!pendingStamp) return;
    if (armedStamp?.kind === pendingStamp.kind) {
      const page = state.pages.find(item => item.pageId === pendingStamp.pageId);
      if (page) place(pendingStamp.kind, page, pendingStamp.click, pendingStamp.box);
      setPendingStamp(null);
    } else if (!signatureOpen) {
      setPendingStamp(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [armedStamp, pendingStamp, signatureOpen]);

  // "Sign here" on a signature box (page or form panel): sign that box.
  const signBox = (request: SignBoxRequest) => {
    const page = state.pages.find(item => item.pageId === request.pageId);
    const box = page && signatureBoxes(page).find(item => item.name === request.name && item.widgetIndex === request.widgetIndex)?.rect;
    if (!page || !box) return;
    if (state.activeMode !== 'form') setMode('form');
    if (state.activeTool !== 'signature') {
      requestSignTool('signature');
      setTool('signature');
    }
    if (armedStamp?.kind === 'signature') {
      place('signature', page, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, box);
      return;
    }
    if (armedStamp) setArmedStamp(null);
    setPendingStamp({ pageId: page.pageId, click: { x: box.x + box.width / 2, y: box.y + box.height / 2 }, kind: 'signature', box });
    setSignatureOpen(true);
  };
  const signBoxRef = useRef(signBox);
  signBoxRef.current = signBox;
  useEffect(() => onSignBoxRequest(request => signBoxRef.current(request)), []);

  // Handle pointer down on a page
  const handlePageMouseDown = (
    e: React.MouseEvent,
    page: PageNode,
    pageRect: DOMRect
  ) => {
    const target = e.target as HTMLElement;
    if (
      target.tagName === 'INPUT' ||
      target.tagName === 'SELECT' ||
      target.tagName === 'TEXTAREA' ||
      target.tagName === 'BUTTON' ||
      target.closest('.interactive-object')
    ) {
      return;
    }

    setSelectedPage(page.pageId);

    const scale = state.zoom;
    const clickX = (e.clientX - pageRect.left) / scale;
    const clickY = (e.clientY - pageRect.top) / scale;

    if (state.activeMode === 'form' && placingTool) {
      e.preventDefault();
      setSelectedObjects([]);
      if ((placingTool === 'signature' || placingTool === 'initials') && !stampReady) {
        const click = { x: clickX, y: clickY };
        setPendingStamp({ pageId: page.pageId, click, kind: placingTool, box: signatureBoxAt(page, click) });
        setSignatureOpen(true);
        return;
      }
      place(placingTool, page, { x: clickX, y: clickY });
      return;
    }

    if (state.activeMode === 'markup') {
      if (state.activeTool === 'text') {
        const id = addObject({
          pageId: page.pageId,
          type: 'text',
          x: Math.round(clickX),
          y: Math.round(clickY),
          width: 140,
          height: 32,
          text: 'Type text here...',
          fontSize: 12,
          fontColor: '#000000',
          fontWeight: 'normal',
        });
        setSelectedObjects([id]);
      } else if (state.activeTool === 'freehand') {
        const newObjId = generateId('obj');
        addObject({
          id: newObjId,
          pageId: page.pageId,
          type: 'freehand',
          x: clickX,
          y: clickY,
          width: 1,
          height: 1,
          points: [{ x: clickX, y: clickY }],
          strokeColor: '#000000',
          strokeWidth: 2.5,
          opacity: 1.0,
        });
        setActiveDrawingId(newObjId);
      } else if (
        state.activeTool === 'rectangle' ||
        state.activeTool === 'highlight' ||
        state.activeTool === 'line' ||
        state.activeTool === 'arrow'
      ) {
        setIsCreatingShape(true);
        setCreationStart({ x: clickX, y: clickY });
        setCreationPageId(page.pageId);
      }
    } else {
      setSelectedObjects([]);
    }
  };

  // Placement preview: follows the pointer so you see where the item will land.
  const moveGhost = (e: React.MouseEvent) => {
    const ghost = ghostRef.current;
    if (!ghost) return;
    const target = e.target as HTMLElement;
    const pageEl = placingTool && !target.closest('.interactive-object') ? target.closest<HTMLElement>('[data-page-wrapper]') : null;
    const page = pageEl ? state.pages.find(item => item.pageId === pageEl.dataset.pageWrapper) : undefined;
    if (!pageEl || !page || !placingTool) {
      ghost.style.display = 'none';
      return;
    }
    const rect = pageEl.getBoundingClientRect();
    const zoom = state.zoom;
    const click = { x: (e.clientX - rect.left) / zoom, y: (e.clientY - rect.top) / zoom };
    const box = placingTool === 'signature' || placingTool === 'initials' ? signatureBoxAt(page, click) : undefined;
    const { x, y, width, height } = placementRect(placingTool, page, click, stampReady, box);
    ghost.style.display = 'block';
    ghost.style.width = `${width * zoom}px`;
    ghost.style.height = `${height * zoom}px`;
    ghost.style.transform = `translate(${rect.left + x * zoom}px, ${rect.top + y * zoom}px)`;
  };

  // Handle pointer move
  const handleMouseMove = (e: React.MouseEvent) => {
    const scale = state.zoom;
    moveGhost(e);

    if (activeDrawingId) {
      const activeObj = state.objects.find(o => o.id === activeDrawingId);
      if (activeObj) {
        const pageEl = document.getElementById(`page-wrapper-${activeObj.pageId}`);
        if (pageEl) {
          const rect = pageEl.getBoundingClientRect();
          const curX = (e.clientX - rect.left) / scale;
          const curY = (e.clientY - rect.top) / scale;
          const updatedPoints = [...(activeObj.points || []), { x: curX, y: curY }];
          updateObject(activeDrawingId, { points: updatedPoints });
        }
      }
    } else if (draggedObjectId) {
      const obj = state.objects.find(o => o.id === draggedObjectId);
      if (obj) {
        const pageEl = document.getElementById(`page-wrapper-${obj.pageId}`);
        if (pageEl) {
          const rect = pageEl.getBoundingClientRect();
          const newX = Math.round((e.clientX - rect.left) / scale - dragOffset.x);
          const newY = Math.round((e.clientY - rect.top) / scale - dragOffset.y);
          updateObject(draggedObjectId, { x: newX, y: newY });
        }
      }
    } else if (resizingHandle && resizeInitial && selectedObject) {
      const deltaX = (e.clientX - resizeInitial.mouseX) / scale;
      const deltaY = (e.clientY - resizeInitial.mouseY) / scale;

      let newW = resizeInitial.w;
      let newH = resizeInitial.h;
      let newX = resizeInitial.x;
      let newY = resizeInitial.y;
      const minW = selectedObject.type === 'checkmark' || selectedObject.type === 'crossmark' ? 6 : 20;
      const minH = selectedObject.type === 'checkmark' || selectedObject.type === 'crossmark' ? 6 : 12;

      if (resizingHandle.includes('e')) newW = Math.max(minW, resizeInitial.w + deltaX);
      if (resizingHandle.includes('s')) newH = Math.max(minH, resizeInitial.h + deltaY);
      if (resizingHandle.includes('w')) {
        const potentialW = resizeInitial.w - deltaX;
        if (potentialW > minW) {
          newW = potentialW;
          newX = resizeInitial.x + deltaX;
        }
      }
      if (resizingHandle.includes('n')) {
        const potentialH = resizeInitial.h - deltaY;
        if (potentialH > minH) {
          newH = potentialH;
          newY = resizeInitial.y + deltaY;
        }
      }
      // Signatures keep their proportions.
      if (selectedObject.type === 'signature' && resizeInitial.w > 0) {
        newH = newW * (resizeInitial.h / resizeInitial.w);
      }

      updateObject(selectedObject.id, {
        x: Math.round(newX),
        y: Math.round(newY),
        width: Math.round(newW),
        height: Math.round(newH),
      });
    }
  };

  // Handle pointer up
  const handleMouseUp = (e: React.MouseEvent) => {
    if (activeDrawingId) setActiveDrawingId(null);
    if (draggedObjectId) setDraggedObjectId(null);
    if (resizingHandle) {
      setResizingHandle(null);
      setResizeInitial(null);
    }
    if (isCreatingShape && creationStart) {
      const activePage = state.pages.find(p => p.pageId === creationPageId);
      if (activePage) {
        const pageEl = document.getElementById(`page-wrapper-${activePage.pageId}`);
        if (pageEl) {
          const rect = pageEl.getBoundingClientRect();
          {
            const endX = (e.clientX - rect.left) / state.zoom;
            const endY = (e.clientY - rect.top) / state.zoom;

            const width = Math.max(10, Math.abs(endX - creationStart.x));
            const height = Math.max(10, Math.abs(endY - creationStart.y));
            const x = Math.min(creationStart.x, endX);
            const y = Math.min(creationStart.y, endY);

            if (state.activeTool === 'rectangle') {
              const id = addObject({
                pageId: activePage.pageId,
                type: 'rectangle',
                x: Math.round(x),
                y: Math.round(y),
                width: Math.round(width),
                height: Math.round(height),
                strokeColor: '#000000',
                strokeWidth: 2,
                fillColor: 'transparent',
                opacity: 1.0,
              });
              setSelectedObjects([id]);
            } else if (state.activeTool === 'highlight') {
              const id = addObject({
                pageId: activePage.pageId,
                type: 'highlight',
                x: Math.round(x),
                y: Math.round(y),
                width: Math.round(width),
                height: Math.round(height),
                fillColor: '#FFE814',
                opacity: 0.35,
              });
              setSelectedObjects([id]);
            } else if (state.activeTool === 'line' || state.activeTool === 'arrow') {
              const id = addObject({
                pageId: activePage.pageId,
                type: state.activeTool,
                x: Math.round(x),
                y: Math.round(y),
                width: Math.round(width),
                height: Math.round(height),
                strokeColor: '#000000',
                strokeWidth: 2,
                opacity: 1.0,
              });
              setSelectedObjects([id]);
            }
          }
        }
      }
      setIsCreatingShape(false);
      setCreationStart(null);
      setCreationPageId(null);
    }
  };

  return (
    <main
      ref={containerRef}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={() => { if (ghostRef.current) ghostRef.current.style.display = 'none'; }}
      className={`flex-1 overflow-auto bg-[#0a0a0c] sophisticated-grid flex flex-col items-center-safe p-8 lg:p-12 relative select-none ${
        placingTool ? 'cursor-crosshair' : ''
      }`}
    >

      {/* Real-time Drafting T-Square Coordinate Readout HUD */}
      {selectedObject && (
        <div className="fixed bottom-12 right-8 bg-black/90 border border-white/20 rounded-full px-5 py-2 font-mono text-[10px] text-white shadow-2xl z-30 flex items-center gap-4 backdrop-blur-md">
          <span className="text-white uppercase tracking-widest font-semibold">{selectedObject.type}</span>
          <span className="text-white/60">X: {Math.round(selectedObject.x)}pt</span>
          <span className="text-white/60">Y: {Math.round(selectedObject.y)}pt</span>
          <span className="text-white/60">W: {Math.round(selectedObject.width)}pt</span>
          <span className="text-white/60">H: {Math.round(selectedObject.height)}pt</span>
        </div>
      )}

      {/* Pages Container */}
      <div className="space-y-10 flex flex-col items-center-safe">
        {state.pages.map((page, pageIndex) => (
          <PageCanvasItem
            key={page.pageId}
            page={page}
            pageIndex={pageIndex}
            zoom={state.zoom}
            isSelected={page.pageId === state.selectedPageId}
            placing={!!placingTool}
            focusTextId={focusTextId}
            onTextFocused={() => setFocusTextId(null)}
            onPageMouseDown={handlePageMouseDown}
            setDraggedObjectId={setDraggedObjectId}
            setDragOffset={setDragOffset}
            setResizingHandle={setResizingHandle}
            setResizeInitial={setResizeInitial}
          />
        ))}
      </div>

      {/* Placement preview */}
      <div
        ref={ghostRef}
        aria-hidden="true"
        className="pointer-events-none fixed left-0 top-0 z-40"
        style={{ display: 'none' }}
      >
        {placingTool && <PlacementPreview tool={placingTool} zoom={state.zoom} stamp={stampReady} />}
      </div>

      <SignatureModal isOpen={signatureOpen} onClose={() => setSignatureOpen(false)} />
    </main>
  );
};

const PlacementPreview: React.FC<{ tool: PlacingTool; zoom: number; stamp: { dataUrl: string } | null }> = ({ tool, zoom, stamp }) => {
  if (tool === 'checkmark' || tool === 'crossmark') {
    return (
      <svg className="h-full w-full overflow-visible opacity-60" viewBox={`0 0 ${MARK_SIZE} ${MARK_SIZE}`}>
        {markSegments(tool, MARK_SIZE, MARK_SIZE).map(([start, end], index) => (
          <line key={index} x1={start.x} y1={start.y} x2={end.x} y2={end.y} stroke="#000" strokeWidth={1.6} strokeLinecap="round" />
        ))}
      </svg>
    );
  }
  if (tool === 'text' || tool === 'date') {
    return (
      <div
        className="h-full w-full whitespace-pre border-l-2 border-sky-500/80 pl-0.5 text-black/50"
        style={{ fontSize: SIGN_TEXT_SIZE * zoom, lineHeight: TEXT_LINE_HEIGHT, fontFamily: 'Helvetica, Arial, sans-serif' }}
      >
        {tool === 'date' ? todayStamp() : ''}
      </div>
    );
  }
  if (stamp) {
    return <img src={stamp.dataUrl} alt="" className="h-full w-full object-contain opacity-60" />;
  }
  return (
    <div className="flex h-full w-full items-center justify-center gap-1 rounded border border-dashed border-sky-500/80 bg-sky-100/40 text-[10px] text-sky-900">
      <PenLine className="h-3 w-3" /> Click to sign
    </div>
  );
};

interface PageCanvasItemProps {
  page: PageNode;
  pageIndex: number;
  zoom: number;
  isSelected: boolean;
  placing: boolean;
  focusTextId: string | null;
  onTextFocused: () => void;
  onPageMouseDown: (e: React.MouseEvent, page: PageNode, rect: DOMRect) => void;
  setDraggedObjectId: (id: string | null) => void;
  setDragOffset: (offset: Point) => void;
  setResizingHandle: (handle: string | null) => void;
  setResizeInitial: (init: any) => void;
}

const MARK_BOX_CLASSES = {
  proposed: 'ring-2 ring-amber-400 bg-amber-200/60',
  autofilled: 'ring-2 ring-amber-400 bg-amber-200/60',
  na: 'ring-2 ring-zinc-400 bg-zinc-300/60',
} as const;

const PageCanvasItem: React.FC<PageCanvasItemProps> = ({
  page,
  pageIndex,
  zoom,
  isSelected,
  placing,
  focusTextId,
  onTextFocused,
  onPageMouseDown,
  setDraggedObjectId,
  setDragOffset,
  setResizingHandle,
  setResizeInitial,
}) => {
  const {
    state,
    inspections,
    setSelectedObjects,
    setSelectedPage,
    updateObject,
    deleteObject,
    setFormFieldValue,
    fieldMarks,
    focusedField,
    setFocusedField,
  } = useEditor();

  const canvasRef = useRef<HTMLCanvasElement>(null);
  // Renders of this page's canvas run one after another: pdf.js can't draw on
  // one canvas twice at once, and a stale render (old zoom or rotation) would
  // otherwise land on top of the new one and no longer line up with the boxes.
  const renderQueue = useRef<Promise<unknown>>(Promise.resolve());
  const [flashBox, setFlashBox] = useState<string | null>(null);

  const sourceDoc = state.sources.find(s => s.sourceId === page.sourceId);
  const inspection = sourceDoc ? inspections.get(sourceDoc.sourceId) : undefined;
  const pageFormFields = inspection?.formFields || [];
  const rotation = displayRotation(page, page.isBlank ? 0 : inspection?.pages[page.sourcePageIndex]?.rotation);

  const { width: rotWidth, height: rotHeight } = calculateRotatedDimensions(
    page.width,
    page.height,
    rotation
  );

  const scaledWidth = rotWidth * zoom;
  const scaledHeight = rotHeight * zoom;

  useEffect(() => {
    if (page.isBlank || !sourceDoc || !canvasRef.current) return;

    let isCancelled = false;
    const canvas = canvasRef.current;
    renderQueue.current = renderQueue.current.then(() => {
      // A newer zoom, rotation or file replaced this one before its turn came.
      if (isCancelled) return;
      return renderPdfPageToCanvas(
        sourceDoc.sourceId,
        sourceDoc.bytes,
        page.sourcePageIndex,
        canvas,
        zoom,
        page.rotationDelta
      ).catch(err => {
        if (!isCancelled) {
          console.warn('PDF render fallback:', err);
        }
      });
    });

    return () => { isCancelled = true; };
  }, [sourceDoc, page.sourcePageIndex, page.rotationDelta, page.isBlank, zoom]);

  // The panel picked one of this page's boxes: briefly mark that exact box.
  useEffect(() => onFieldFocus(focus => {
    if (focus.origin !== 'panel') return;
    setFlashBox(boxKey(focus.name, focus.widgetIndex));
  }), []);
  useEffect(() => {
    if (!flashBox) return;
    const timer = window.setTimeout(() => setFlashBox(null), 1400);
    return () => window.clearTimeout(timer);
  }, [flashBox]);

  const pageObjects = state.objects.filter(o => o.pageId === page.pageId);
  const showFields = state.activeMode === 'form' || state.activeMode === 'select';

  const renderField = (field: FormFieldInfo) => (field.widgets ?? []).map((widget, widgetIndex) => {
    if (widget.pageIndex !== page.sourcePageIndex || field.type === 'button') return null;
    if (widget.rect.width <= 0 || widget.rect.height <= 0) return null;
    const val = state.formValues[field.name] ?? field.value;
    // The box keeps its own width and height and turns with the page, so typed
    // text reads the way the saved PDF shows it.
    const shown = widgetDisplayRect(widget.rect, page, rotation);
    const width = widget.rect.width * zoom;
    const height = widget.rect.height * zoom;
    const left = (shown.x + shown.width / 2) * zoom - width / 2;
    const top = (shown.y + shown.height / 2) * zoom - height / 2;
    const key = boxKey(field.name, widgetIndex);
    const focused = focusedField === field.name;
    const mark = fieldMarks[field.name];
    const box: React.CSSProperties = {
      left, top, width, height,
      transform: rotation ? `rotate(${rotation}deg)` : undefined,
      pointerEvents: placing ? 'none' : undefined,
      outline: focused ? `${flashBox === key ? 3 : 2}px solid #0ea5e9` : undefined,
      outlineOffset: focused ? 1 : undefined,
    };
    const stop = (event: React.MouseEvent) => event.stopPropagation();
    const onFocus = () => {
      setFocusedField(field.name);
      setSelectedPage(page.pageId);
      announceFieldFocus({ name: field.name, widgetIndex, origin: 'page' });
    };
    const title = fieldLabel(field);
    const markClass = mark ? MARK_BOX_CLASSES[mark] : '';
    if (field.type === 'checkbox' || field.type === 'radio') {
      const checked = field.type === 'radio' ? val === widget.option : Boolean(val);
      return (
        <input
          key={key}
          data-field-box={key}
          type={field.type}
          name={field.type === 'radio' ? `${page.pageId}-${field.name}` : undefined}
          aria-label={field.type === 'radio' ? `${title}: ${widget.option ?? ''}` : title}
          title={field.type === 'radio' ? `${title}: ${widget.option ?? ''}` : title}
          checked={checked}
          disabled={field.readOnly}
          onMouseDown={stop}
          onFocus={onFocus}
          onChange={event => setFormFieldValue(field.name, field.type === 'radio'
            ? (widget.option ?? '') : event.target.checked)}
          className={`absolute z-10 m-0 cursor-pointer appearance-none border border-sky-600/60 bg-sky-100/40 checked:border-black checked:bg-black checked:shadow-[inset_0_0_0_2px_white] ${field.type === 'radio' ? 'rounded-full' : 'rounded-[2px]'} ${markClass}`}
          style={box}
        />
      );
    }
    if (field.type === 'signature') {
      // Once a signature sits in the box, only its outline stays, and clicks
      // reach the signature (to move or delete it).
      const signed = pageObjects.some(obj => obj.type === 'signature'
        && obj.x < shown.x + shown.width && obj.x + obj.width > shown.x
        && obj.y < shown.y + shown.height && obj.y + obj.height > shown.y);
      return (
        <button
          key={key}
          type="button"
          data-field-box={key}
          aria-label={signed ? `${title}: signed` : `${title}: click to sign here`}
          title={signed ? `${title}: signed` : `${title}: click to sign here`}
          onMouseDown={stop}
          onFocus={onFocus}
          onClick={() => requestSignBox({ pageId: page.pageId, name: field.name, widgetIndex })}
          className={`absolute z-10 m-0 flex items-center justify-center gap-1 rounded-[2px] border border-dashed border-sky-600/70 text-sky-900 cursor-pointer ${
            signed ? 'bg-transparent' : 'bg-sky-100/30 hover:bg-sky-100/60'
          }`}
          style={{ ...box, pointerEvents: signed ? 'none' : box.pointerEvents, fontSize: Math.max(8, Math.min(11, height * 0.4)) }}
        >
          {!signed && <><PenLine style={{ width: '1em', height: '1em' }} /> Sign here</>}
        </button>
      );
    }
    const baseClass = `absolute z-10 m-0 rounded-[2px] border border-sky-500/40 bg-sky-100/40 text-black outline-none focus:border-sky-600 focus:bg-white/90 ${markClass}`;
    if (field.type === 'dropdown' || field.type === 'option') {
      return (
        <select
          key={key}
          data-field-box={key}
          aria-label={title}
          title={title}
          value={typeof val === 'string' ? val : ''}
          disabled={field.readOnly}
          onMouseDown={stop}
          onFocus={onFocus}
          onChange={event => setFormFieldValue(field.name, event.target.value)}
          className={`${baseClass} px-0.5`}
          style={{ ...box, fontSize: Math.max(7, Math.min(height * 0.7, 11 * zoom)), fontFamily: 'Helvetica, Arial, sans-serif' }}
        >
          <option value="" />
          {typeof val === 'string' && val && !(field.options ?? []).includes(val) && <option value={val}>{val}</option>}
          {(field.options ?? []).map(option => <option key={option} value={option}>{option}</option>)}
        </select>
      );
    }
    // Typed text uses the size the export will draw it at, so screen and PDF agree.
    const text = typeof val === 'string' ? val : '';
    const fit = fieldFit(field, text, inspection?.textSizes);
    const fontSize = fit.size * zoom;
    const shared = {
      'data-field-box': key,
      'aria-label': title,
      title,
      value: text,
      maxLength: field.maxLength,
      disabled: field.readOnly,
      onMouseDown: stop,
      onFocus,
      className: `${baseClass} ${fit.overflow && text ? 'border-rose-500/70' : ''}`,
      style: {
        ...box,
        fontSize,
        lineHeight: field.multiline ? 1.11 : 1,
        padding: `${field.multiline ? 1 * zoom : 0}px ${2 * zoom}px`,
        fontFamily: 'Helvetica, Arial, sans-serif',
      },
    };
    return field.multiline ? (
      <textarea key={key} {...shared} onChange={event => setFormFieldValue(field.name, event.target.value)} className={`${shared.className} resize-none overflow-hidden`} />
    ) : (
      <input key={key} type="text" {...shared} onChange={event => setFormFieldValue(field.name, event.target.value)} />
    );
  });

  return (
    <div
      id={`page-wrapper-${page.pageId}`}
      data-page-wrapper={page.pageId}
      onMouseDown={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        onPageMouseDown(e, page, rect);
      }}
      className={`relative bg-white shadow-2xl transition-all duration-200 ${
        isSelected ? 'ring-2 ring-white ring-offset-4 ring-offset-[#0a0a0c]' : 'ring-1 ring-white/10'
      }`}
      style={{
        width: `${scaledWidth}px`,
        height: `${scaledHeight}px`,
      }}
    >
      {/* 1. Underlying Canvas */}
      {!page.isBlank && (
        <canvas
          ref={canvasRef}
          className="absolute inset-0 pointer-events-none"
          style={{ width: `${scaledWidth}px`, height: `${scaledHeight}px` }}
        />
      )}

      {/* Blank page placeholder */}
      {page.isBlank && (
        <div className="absolute inset-0 flex items-center justify-center text-gray-300 font-serif italic text-lg pointer-events-none">
          Blank Page {pageIndex + 1}
        </div>
      )}

      {/* 2. Interactive Form Fields, drawn where each box sits on the page */}
      {showFields && pageFormFields.flatMap(renderField)}

      {/* 3. SVG Markup Layer */}
      <svg
        className="absolute inset-0 pointer-events-none"
        style={{ width: `${scaledWidth}px`, height: `${scaledHeight}px` }}
      >
        {pageObjects.map(obj => {
          if (obj.type === 'freehand' && obj.points && obj.points.length > 1) {
            const pathData = obj.points
              .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x * zoom} ${p.y * zoom}`)
              .join(' ');
            return (
              <path
                key={obj.id}
                d={pathData}
                stroke={obj.strokeColor || '#000000'}
                strokeWidth={(obj.strokeWidth || 2.5) * zoom}
                fill="none"
                strokeLinecap="round"
                strokeLinejoin="round"
                opacity={obj.opacity ?? 1.0}
              />
            );
          }
          if (obj.type === 'line' || obj.type === 'arrow') {
            return (
              <line
                key={obj.id}
                x1={obj.x * zoom}
                y1={obj.y * zoom}
                x2={(obj.x + obj.width) * zoom}
                y2={(obj.y + obj.height) * zoom}
                stroke={obj.strokeColor || '#000000'}
                strokeWidth={(obj.strokeWidth || 2) * zoom}
                opacity={obj.opacity ?? 1.0}
              />
            );
          }
          return null;
        })}
      </svg>

      {/* 4. Interactive Overlay Objects */}
      {pageObjects.map(obj => (
        <OverlayItem
          key={obj.id}
          obj={obj}
          page={page}
          zoom={zoom}
          selected={state.selectedObjectIds.includes(obj.id)}
          autoFocus={focusTextId === obj.id}
          onAutoFocused={onTextFocused}
          onSelect={() => {
            setSelectedPage(page.pageId);
            setSelectedObjects([obj.id]);
          }}
          onDragStart={offset => {
            setDraggedObjectId(obj.id);
            setDragOffset(offset);
          }}
          onResizeStart={(handle, mouse) => {
            setResizingHandle(handle);
            setResizeInitial({ x: obj.x, y: obj.y, w: obj.width, h: obj.height, mouseX: mouse.x, mouseY: mouse.y });
          }}
          onChange={patch => updateObject(obj.id, patch)}
          onRemove={() => deleteObject(obj.id)}
        />
      ))}

      {/* Page Number Badge */}
      <div className="absolute top-3 right-3 px-2 py-0.5 bg-black/80 text-white rounded-full text-[9px] font-mono pointer-events-none tracking-widest uppercase">
        Page {pageIndex + 1}
      </div>
    </div>
  );
};

interface OverlayItemProps {
  obj: OverlayObject;
  page: PageNode;
  zoom: number;
  selected: boolean;
  autoFocus: boolean;
  onAutoFocused: () => void;
  onSelect: () => void;
  onDragStart: (offset: Point) => void;
  onResizeStart: (handle: string, mouse: Point) => void;
  onChange: (patch: Partial<OverlayObject>) => void;
  onRemove: () => void;
}

const OverlayItem: React.FC<OverlayItemProps> = ({
  obj, zoom, selected, autoFocus, onAutoFocused, onSelect, onDragStart, onResizeStart, onChange, onRemove,
}) => {
  const textRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!autoFocus || !textRef.current) return;
    textRef.current.focus();
    onAutoFocused();
  }, [autoFocus, onAutoFocused]);

  const fontSize = obj.fontSize || 12;
  const family = obj.fontFamily === 'Times-Roman' ? 'Times New Roman, Times, serif'
    : obj.fontFamily === 'Courier' ? 'Courier New, Courier, monospace'
      : 'Helvetica, Arial, sans-serif';

  // Text boxes grow with what is typed, because the export doesn't wrap lines.
  const changeText = (text: string) => {
    const lines = text.split('\n').length;
    const needed = overlayTextWidth(text, fontSize, obj.fontFamily, obj.fontWeight === 'bold') + 4;
    onChange({
      text,
      width: Math.max(obj.width, Math.ceil(needed)),
      height: Math.max(obj.height, Math.ceil(lines * fontSize * TEXT_LINE_HEIGHT)),
    });
  };

  const resizeHandle = (handle: string, className: string) => (
    <div
      onMouseDown={(e) => {
        e.stopPropagation();
        onResizeStart(handle, { x: e.clientX, y: e.clientY });
      }}
      className={className}
    />
  );

  return (
    <div
      onClick={(e) => {
        e.stopPropagation();
        onSelect();
      }}
      onMouseDown={(e) => {
        e.stopPropagation();
        onSelect();
        onDragStart({
          x: (e.clientX - e.currentTarget.getBoundingClientRect().left) / zoom,
          y: (e.clientY - e.currentTarget.getBoundingClientRect().top) / zoom,
        });
      }}
      className={`interactive-object absolute cursor-move select-none ${
        selected
          ? 'ring-2 ring-black ring-offset-1 ring-offset-white'
          : 'hover:ring-1 hover:ring-black/40'
      }`}
      style={{
        left: `${obj.x * zoom}px`,
        top: `${obj.y * zoom}px`,
        width: `${obj.width * zoom}px`,
        height: `${obj.height * zoom}px`,
        zIndex: obj.zIndex + 10,
        opacity: obj.opacity ?? 1.0,
      }}
    >
      {obj.type === 'text' && (
        <textarea
          ref={textRef}
          value={obj.text || ''}
          wrap="off"
          spellCheck={false}
          aria-label="Text on the page"
          placeholder={autoFocus || !obj.text ? 'Type here' : undefined}
          onChange={e => changeText(e.target.value)}
          onBlur={() => { if (!obj.text?.trim()) onRemove(); }}
          className="block w-full h-full overflow-hidden bg-transparent resize-none p-0 focus:outline-none focus:bg-white/50 placeholder:text-black/30"
          style={{
            fontSize: `${fontSize * zoom}px`,
            lineHeight: TEXT_LINE_HEIGHT,
            whiteSpace: 'pre',
            fontFamily: family,
            color: obj.fontColor || '#000000',
            fontWeight: obj.fontWeight || 'normal',
            fontStyle: obj.fontStyle || 'normal',
            textAlign: obj.textAlign || 'left',
          }}
        />
      )}

      {obj.type === 'rectangle' && (
        <div
          className="w-full h-full"
          style={{
            border: `${(obj.strokeWidth || 2) * zoom}px solid ${obj.strokeColor || '#000000'}`,
            backgroundColor: obj.fillColor && obj.fillColor !== 'transparent' ? obj.fillColor : 'transparent',
          }}
        />
      )}

      {obj.type === 'highlight' && (
        <div
          className="w-full h-full rounded-xs"
          style={{
            backgroundColor: obj.fillColor || '#FFE814',
            opacity: 0.4,
          }}
        />
      )}

      {(obj.type === 'checkmark' || obj.type === 'crossmark') && (
        <svg className="h-full w-full overflow-visible" viewBox={`0 0 ${obj.width} ${obj.height}`} preserveAspectRatio="none">
          {markSegments(obj.type, obj.width, obj.height).map(([start, end], index) => (
            <line
              key={index}
              x1={start.x} y1={start.y} x2={end.x} y2={end.y}
              stroke={obj.strokeColor || (obj.type === 'checkmark' ? '#10B981' : '#000000')}
              strokeWidth={obj.strokeWidth || 3}
              strokeLinecap="round"
            />
          ))}
        </svg>
      )}

      {(obj.type === 'image' || obj.type === 'signature') && obj.imageDataUrl && (
        <img
          src={obj.imageDataUrl}
          alt={obj.type === 'signature' ? 'Signature' : 'Image stamp'}
          draggable={false}
          className="w-full h-full object-fill pointer-events-none"
        />
      )}

      {selected && (
        <>
          {resizeHandle('se', 'absolute -bottom-1.5 -right-1.5 w-3 h-3 bg-black border border-white rounded-full cursor-se-resize shadow-md')}
          {obj.type !== 'signature' && resizeHandle('e', 'absolute top-1/2 -translate-y-1/2 -right-1.5 w-2.5 h-2.5 bg-black border border-white rounded-full cursor-e-resize')}
          {obj.type !== 'signature' && resizeHandle('s', 'absolute -bottom-1.5 left-1/2 -translate-x-1/2 w-2.5 h-2.5 bg-black border border-white rounded-full cursor-s-resize')}
        </>
      )}
    </div>
  );
};
