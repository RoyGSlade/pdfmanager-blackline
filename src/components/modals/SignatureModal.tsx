import React, { useState, useRef, useEffect } from 'react';
import {
  Pen,
  Type,
  Upload,
  Check,
  X,
  Lock,
  Trash2,
} from 'lucide-react';
import { useEditor } from '../../context/EditorContext';

interface SignatureModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const SCRIPT_FONTS = [
  { id: 'dancing', name: 'Signature Cursive', font: 'Dancing Script, cursive' },
  { id: 'caveat', name: 'Casual Handscript', font: 'Caveat, cursive' },
  { id: 'pacifico', name: 'Bold Script', font: 'Pacifico, cursive' },
  { id: 'serif', name: 'Classic Executive', font: 'Playfair Display, serif' },
];

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

/** Crops a transparent canvas to its ink (plus a little margin) so placement is exact. */
function trimToInk(source: HTMLCanvasElement): { dataUrl: string; width: number; height: number } {
  const full = { dataUrl: source.toDataURL('image/png'), width: source.width, height: source.height };
  const ctx = source.getContext('2d');
  if (!ctx || !source.width || !source.height) return full;
  const { data, width, height } = ctx.getImageData(0, 0, source.width, source.height);
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (data[(y * width + x) * 4 + 3] > 8) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return full;
  const pad = 4;
  minX = Math.max(0, minX - pad);
  minY = Math.max(0, minY - pad);
  maxX = Math.min(width - 1, maxX + pad);
  maxY = Math.min(height - 1, maxY + pad);
  const out = document.createElement('canvas');
  out.width = maxX - minX + 1;
  out.height = maxY - minY + 1;
  const outCtx = out.getContext('2d');
  if (!outCtx) return full;
  outCtx.drawImage(source, minX, minY, out.width, out.height, 0, 0, out.width, out.height);
  return { dataUrl: out.toDataURL('image/png'), width: out.width, height: out.height };
}

function imageSize(dataUrl: string): Promise<{ width: number; height: number }> {
  return new Promise(resolve => {
    const image = new Image();
    image.onload = () => resolve({ width: image.naturalWidth || 300, height: image.naturalHeight || 100 });
    image.onerror = () => resolve({ width: 300, height: 100 });
    image.src = dataUrl;
  });
}

function initialsOf(name: string) {
  return name.trim().split(/\s+/).filter(Boolean).map(word => word[0]?.toUpperCase() ?? '').join('').slice(0, 4);
}

/**
 * Make or pick a signature (or initials). Choosing one arms it as a stamp: in
 * Sign mode each click on the page then places it, until Esc or another tool.
 */
export const SignatureModal: React.FC<SignatureModalProps> = ({ isOpen, onClose }) => {
  const {
    state,
    savedSignatures,
    saveSignatureToVault,
    deleteSavedSignature,
    setArmedStamp,
    setTool,
    setMode,
  } = useEditor();

  const kind: 'signature' | 'initials' = state.activeTool === 'initials' ? 'initials' : 'signature';
  const noun = kind === 'initials' ? 'initials' : 'signature';
  const [tab, setTab] = useState<'draw' | 'type' | 'upload' | 'vault'>('draw');
  const [typedName, setTypedName] = useState('');
  const [uploadError, setUploadError] = useState('');
  const [applying, setApplying] = useState(false);
  const [selectedFont, setSelectedFont] = useState(SCRIPT_FONTS[0].id);
  const [strokeColor, setStrokeColor] = useState('#000000');
  const [saveToVault, setSaveToVault] = useState(false);
  const [uploadedImage, setUploadedImage] = useState<string | null>(null);
  const [hasInk, setHasInk] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const isDrawingRef = useRef(false);
  const lastPointRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (tab === 'draw' && canvasRef.current) {
      const canvas = canvasRef.current;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = 2.5;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
      }
    }
  }, [tab, strokeColor, isOpen]);

  // Each opening starts with a clean drawing pad.
  useEffect(() => {
    if (!isOpen) return;
    setHasInk(false);
    setUploadError('');
  }, [isOpen]);

  // Esc closes the dialog and nothing else (it doesn't also put the tool away).
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  // The canvas is stretched by CSS; map the pointer into its own pixels.
  const canvasPoint = (
    canvas: HTMLCanvasElement,
    e: React.MouseEvent<HTMLCanvasElement> | React.TouchEvent<HTMLCanvasElement>,
  ) => {
    const rect = canvas.getBoundingClientRect();
    const clientX = 'touches' in e ? e.touches[0].clientX : e.clientX;
    const clientY = 'touches' in e ? e.touches[0].clientY : e.clientY;
    return {
      x: (clientX - rect.left) * (canvas.width / (rect.width || canvas.width)),
      y: (clientY - rect.top) * (canvas.height / (rect.height || canvas.height)),
    };
  };

  const startDrawing = (e: React.MouseEvent<HTMLCanvasElement> | React.TouchEvent<HTMLCanvasElement>) => {
    isDrawingRef.current = true;
    setHasInk(true);
    const canvas = canvasRef.current;
    if (!canvas) return;
    lastPointRef.current = canvasPoint(canvas, e);
  };

  const draw = (e: React.MouseEvent<HTMLCanvasElement> | React.TouchEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current || !canvasRef.current || !lastPointRef.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const currentPoint = canvasPoint(canvas, e);

    ctx.beginPath();
    ctx.moveTo(lastPointRef.current.x, lastPointRef.current.y);
    ctx.lineTo(currentPoint.x, currentPoint.y);
    ctx.stroke();

    lastPointRef.current = currentPoint;
  };

  const stopDrawing = () => {
    isDrawingRef.current = false;
    lastPointRef.current = null;
  };

  const clearCanvas = () => {
    if (canvasRef.current) {
      const ctx = canvasRef.current.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, canvasRef.current.width, canvasRef.current.height);
        setHasInk(false);
      }
    }
  };

  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    setUploadError('');
    if (e.target.files && e.target.files.length > 0) {
      const file = e.target.files[0];
      const isImage = file.type === 'image/png' || file.type === 'image/jpeg' || /\.(png|jpe?g)$/i.test(file.name);
      if (!isImage) {
        setUploadError('Use a PNG or JPEG image.');
        e.target.value = '';
        return;
      }
      if (file.size > MAX_UPLOAD_BYTES) {
        setUploadError('Use an image of 5 MB or less.');
        e.target.value = '';
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        setUploadedImage(reader.result as string);
      };
      reader.onerror = () => setUploadError('Could not read that image. Try another PNG or JPEG.');
      reader.readAsDataURL(file);
    }
  };

  const typedText = kind === 'initials' ? (typedName.trim().includes(' ') ? initialsOf(typedName) : typedName.trim()) : typedName.trim();

  const renderTyped = () => {
    const canvas = document.createElement('canvas');
    canvas.width = 900;
    canvas.height = 220;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;
    ctx.fillStyle = strokeColor;
    ctx.font = `italic 96px ${SCRIPT_FONTS.find(f => f.id === selectedFont)?.font || 'cursive'}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(typedText, 450, 110, 880);
    return trimToInk(canvas);
  };

  const handleApplySignature = async (dataUrl?: string, sigType: 'drawn' | 'typed' | 'imported' = 'drawn', title?: string) => {
    if (applying) return;
    let image: { dataUrl: string; width: number; height: number } | undefined;
    if (dataUrl) {
      image = { dataUrl, ...(await imageSize(dataUrl)) };
    } else if (tab === 'draw' && canvasRef.current && hasInk) {
      image = trimToInk(canvasRef.current);
    } else if (tab === 'type' && typedText) {
      image = renderTyped();
    } else if (tab === 'upload' && uploadedImage) {
      image = { dataUrl: uploadedImage, ...(await imageSize(uploadedImage)) };
    }
    if (!image) return;
    setApplying(true);
    try {
      setArmedStamp({
        kind,
        dataUrl: image.dataUrl,
        pixelWidth: image.width,
        pixelHeight: image.height,
        signatureType: sigType,
        signerName: typedName.trim() || title || undefined,
      });
      if (state.activeMode !== 'form') setMode('form');
      setTool(kind);
      if (saveToVault && !dataUrl) {
        saveSignatureToVault({
          title: typedName.trim() || (kind === 'initials' ? 'Initials' : 'Signature'),
          dataUrl: image.dataUrl,
          type: sigType,
        });
      }
      onClose();
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4 select-none" role="presentation">
      <div className="bg-[#050505] border border-white/15 w-full max-w-xl rounded-3xl shadow-2xl overflow-hidden flex flex-col" role="dialog" aria-modal="true" aria-labelledby="signature-dialog-title">
        
        {/* Modal Header */}
        <div className="h-16 px-8 border-b border-white/10 flex items-center justify-between bg-white/[0.02]">
          <div className="flex items-center gap-3">
            <span className="w-8 h-8 rounded-full bg-white/5 border border-white/10 flex items-center justify-center text-white">
              <Pen className="w-4 h-4" />
            </span>
            <div>
              <span className="text-[9px] uppercase tracking-[0.3em] text-white/40 font-mono block">
                {kind === 'initials' ? 'Initials' : 'Signature'}
              </span>
              <h3 id="signature-dialog-title" className="text-base font-serif italic font-normal text-white">
                {kind === 'initials' ? 'Your initials' : 'Your signature'}
              </h3>
            </div>
          </div>
          <button
            onClick={onClose}
            className="text-white/40 hover:text-white p-2 rounded-full hover:bg-white/10 cursor-pointer"
            aria-label="Close signature dialog"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tab Navigation */}
        <div className="flex border-b border-white/10 bg-white/[0.01] px-8 text-xs font-mono">
          <button
            onClick={() => setTab('draw')}
            className={`py-3.5 px-4 flex items-center gap-2 border-b-2 cursor-pointer transition-colors text-[10px] uppercase tracking-widest ${
              tab === 'draw'
                ? 'border-white text-white font-semibold'
                : 'border-transparent text-white/40 hover:text-white'
            }`}
          >
            <Pen className="w-3.5 h-3.5" />
            <span>Draw</span>
          </button>

          <button
            onClick={() => setTab('type')}
            className={`py-3.5 px-4 flex items-center gap-2 border-b-2 cursor-pointer transition-colors text-[10px] uppercase tracking-widest ${
              tab === 'type'
                ? 'border-white text-white font-semibold'
                : 'border-transparent text-white/40 hover:text-white'
            }`}
          >
            <Type className="w-3.5 h-3.5" />
            <span>Type</span>
          </button>

          <button
            onClick={() => setTab('upload')}
            className={`py-3.5 px-4 flex items-center gap-2 border-b-2 cursor-pointer transition-colors text-[10px] uppercase tracking-widest ${
              tab === 'upload'
                ? 'border-white text-white font-semibold'
                : 'border-transparent text-white/40 hover:text-white'
            }`}
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Upload</span>
          </button>

          {savedSignatures.length > 0 && (
            <button
              onClick={() => setTab('vault')}
              className={`py-3.5 px-4 flex items-center gap-2 border-b-2 cursor-pointer transition-colors text-[10px] uppercase tracking-widest ${
                tab === 'vault'
                  ? 'border-white text-white font-semibold'
                  : 'border-transparent text-white/40 hover:text-white'
              }`}
            >
              <Lock className="w-3.5 h-3.5" />
              <span>Vault ({savedSignatures.length})</span>
            </button>
          )}
        </div>

        {/* Tab Body */}
        <div className="p-8 space-y-5">
          
          {tab === 'draw' && (
            <div className="space-y-3">
              <div className="relative border border-white/20 rounded-2xl bg-white overflow-hidden shadow-inner">
                <canvas
                  ref={canvasRef}
                  width={500}
                  height={160}
                  onMouseDown={startDrawing}
                  onMouseMove={draw}
                  onMouseUp={stopDrawing}
                  onMouseLeave={stopDrawing}
                  onTouchStart={startDrawing}
                  onTouchMove={draw}
                  onTouchEnd={stopDrawing}
                  className="w-full h-40 cursor-crosshair touch-none"
                />
                <button
                  onClick={clearCanvas}
                  className="absolute top-3 right-3 px-3 py-1 text-[10px] uppercase tracking-wider font-mono bg-black/80 hover:bg-black text-white rounded-full border border-white/20 cursor-pointer shadow-sm"
                >
                  Clear
                </button>
              </div>
              <p className="text-[10px] uppercase tracking-widest font-mono text-white/40">
                Draw your {noun} with a mouse, finger or pen.
              </p>
            </div>
          )}

          {tab === 'type' && (
            <div className="space-y-5">
              <div>
                <label htmlFor="signature-typed-name" className="block text-[10px] uppercase tracking-widest font-mono text-white/40 mb-2">
                  {kind === 'initials' ? 'Your name or initials' : 'Your name'}
                </label>
                <input
                  id="signature-typed-name"
                  type="text"
                  value={typedName}
                  placeholder={kind === 'initials' ? 'Initials' : 'Full name'}
                  onChange={e => setTypedName(e.target.value)}
                  className="w-full px-4 py-2.5 bg-white/5 border border-white/15 rounded-xl text-white text-sm font-mono placeholder:text-white/25 focus:outline-none focus:border-white"
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                {SCRIPT_FONTS.map(f => (
                  <div
                    key={f.id}
                    onClick={() => setSelectedFont(f.id)}
                    className={`p-5 rounded-2xl border cursor-pointer transition-all ${
                      selectedFont === f.id
                        ? 'border-white bg-white/10'
                        : 'border-white/10 bg-white/[0.02] hover:border-white/25'
                    }`}
                  >
                    <div className="text-[9px] uppercase tracking-widest font-mono text-white/40 mb-1">{f.name}</div>
                    <div
                      className="text-2xl text-white truncate"
                      style={{ fontFamily: f.font }}
                    >
                      {typedText || (kind === 'initials' ? 'AB' : 'Your name')}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {tab === 'upload' && (
            <div className="space-y-4">
              <label className="border border-dashed border-white/20 hover:border-white/40 rounded-2xl p-8 flex flex-col items-center justify-center cursor-pointer bg-white/[0.02] hover:bg-white/[0.04] transition-colors">
                <input
                  type="file"
                  accept="image/png,image/jpeg"
                  className="hidden"
                  onChange={handleImageUpload}
                />
                <Upload className="w-8 h-8 text-white/60 mb-2" />
                <span className="text-xs font-mono text-white">
                  Choose a PNG or JPEG of your {noun}
                </span>
                <span className="mt-1 text-[10px] font-mono text-white/40">A transparent PNG looks best.</span>
              </label>
              {uploadError && <p role="alert" className="text-xs text-rose-300">{uploadError}</p>}

              {uploadedImage && (
                <div className="p-4 border border-white/10 rounded-2xl bg-white flex items-center justify-center">
                  <img src={uploadedImage} alt="Preview" className="max-h-24 object-contain" />
                </div>
              )}
            </div>
          )}

          {tab === 'vault' && (
            <div className="space-y-3 max-h-60 overflow-y-auto">
              {savedSignatures.map(sig => (
                <div
                  key={sig.id}
                  className="flex items-center justify-between p-4 border border-white/10 rounded-2xl bg-white/[0.02] hover:border-white/25"
                >
                  <div className="flex items-center gap-4">
                    <img src={sig.dataUrl} alt={sig.title} className="h-10 max-w-32 bg-white rounded-lg p-1 object-contain" />
                    <div>
                      <div className="text-xs font-serif italic text-white">{sig.title}</div>
                      <div className="text-[9px] uppercase tracking-wider font-mono text-white/40">Saved in this browser</div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => handleApplySignature(sig.dataUrl, sig.type, sig.title)}
                      className="px-4 py-1.5 bg-white text-black font-mono text-[10px] uppercase tracking-widest font-semibold rounded-full cursor-pointer"
                    >
                      Use
                    </button>
                    <button
                      onClick={() => deleteSavedSignature(sig.id)}
                      className="p-1.5 text-white/40 hover:text-red-400 rounded-full cursor-pointer"
                      aria-label={`Delete ${sig.title}`}
                      title="Delete from this browser"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {tab !== 'vault' && (
            <div className="pt-4 border-t border-white/10 flex items-center justify-between">
              <label className="flex items-center gap-2.5 text-xs font-mono text-white/60 cursor-pointer">
                <input
                  type="checkbox"
                  checked={saveToVault}
                  onChange={e => setSaveToVault(e.target.checked)}
                  className="w-4 h-4 rounded text-black cursor-pointer"
                />
                <span>Store in this browser for reuse</span>
              </label>

              <div className="flex items-center gap-2">
                <span className="text-[10px] font-mono text-white/40 uppercase tracking-wider">Ink:</span>
                {['#000000', '#1E3A8A', '#0F172A'].map(c => (
                  <button
                    key={c}
                    onClick={() => setStrokeColor(c)}
                    className={`w-4 h-4 rounded-full border cursor-pointer ${
                      strokeColor === c ? 'ring-2 ring-white' : 'border-white/30'
                    }`}
                    style={{ backgroundColor: c }}
                  />
                ))}
              </div>
            </div>
          )}

        </div>

        {/* Modal Footer */}
        <div className="h-16 px-8 border-t border-white/10 bg-white/[0.02] flex items-center justify-between">
          <span className="text-[10px] uppercase tracking-wider font-mono text-white/40">
            Then click the page where it goes
          </span>

          <div className="flex items-center gap-3">
            <button
              onClick={onClose}
              className="px-4 py-2 text-[10px] uppercase tracking-widest font-mono text-white/50 hover:text-white cursor-pointer"
            >
              Cancel
            </button>
            {tab !== 'vault' && (
              <button
                onClick={() => handleApplySignature(undefined, tab === 'type' ? 'typed' : (tab === 'upload' ? 'imported' : 'drawn'))}
                disabled={applying || (tab === 'draw' ? !hasInk : tab === 'type' ? !typedText : !uploadedImage)}
                className="px-6 py-2 bg-white hover:bg-white/90 text-black font-mono text-[10px] uppercase tracking-[0.2em] font-semibold rounded-full flex items-center gap-2 cursor-pointer shadow-lg disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Check className="w-3.5 h-3.5" />
                <span>Use {kind === 'initials' ? 'Initials' : 'Signature'}</span>
              </button>
            )}
          </div>
        </div>

      </div>
    </div>
  );
};
