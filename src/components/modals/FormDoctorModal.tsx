import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, FolderOpen, Sparkles, Wand2, Wrench, X } from 'lucide-react';
import { useEditor } from '../../context/EditorContext';
import { describeRepair, repairForm } from '../../engine/formDoctor/formRepair';
import { rebuildPdf, type RebuildReport } from '../../engine/formDoctor/pageRebuild';
import { openPreview, readPageLayouts } from '../../engine/formDoctor/reader';

const buttonShape = 'inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-white/15 px-3 text-sm disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer';
const button = `${buttonShape} hover:bg-white/10`;
const primary = `${buttonShape} bg-amber-300 font-semibold text-black hover:bg-amber-200`;

type Mode = 'repair' | 'rebuild';
interface Result { bytes: Uint8Array; lines: string[]; mode: Mode; uncertain: number }

export function FormDoctorModal({ onClose }: { onClose: () => void }) {
  const { state, openDocumentFromBytes } = useEditor();
  const source = state.sources[0];
  const dialog = useRef<HTMLDialogElement>(null);
  const running = useRef<AbortController | null>(null);
  const preview = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<Mode>('rebuild');
  const [rename, setRename] = useState(true);
  const [addMissing, setAddMissing] = useState(true);
  const [font, setFont] = useState<'serif' | 'sans'>('serif');
  const [readImage, setReadImage] = useState(false);
  const [progress, setProgress] = useState<{ label: string; value: number } | null>(null);
  const [error, setError] = useState('');
  const [result, setResult] = useState<Result | null>(null);
  const [pageNumber, setPageNumber] = useState(1);
  const [pageCount, setPageCount] = useState(0);
  const [opening, setOpening] = useState(false);

  useEffect(() => {
    dialog.current?.showModal();
    return () => running.current?.abort();
  }, []);

  useEffect(() => {
    if (!result) return;
    let cancelled = false;
    let close = () => {};
    openPreview(result.bytes).then(async document => {
      close = document.close;
      if (cancelled) return close();
      setPageCount(document.pages);
      const width = Math.min(preview.current?.clientWidth || 640, 760);
      const canvas = await document.render(Math.min(pageNumber, document.pages), width);
      if (cancelled) return;
      canvas.className = 'block h-auto w-full rounded-md';
      preview.current?.replaceChildren(canvas);
    }).catch(() => {
      if (!cancelled) setError('Could not show the preview. The download still works.');
    });
    return () => { cancelled = true; close(); };
  }, [result, pageNumber]);

  async function run() {
    if (running.current || !source) return;
    setError('');
    const controller = new AbortController();
    running.current = controller;
    try {
      setProgress({ label: 'Starting', value: 0 });
      const layouts = await readPageLayouts(source, {
        read: readImage ? 'image' : 'auto',
        // A rebuild needs exact word positions; a scan's hidden text layer is too rough.
        preferImageText: mode === 'rebuild',
      }, controller.signal, (label, value) => setProgress({ label, value: value * 0.9 }));
      setProgress({ label: mode === 'rebuild' ? 'Rebuilding pages' : 'Repairing the form', value: 0.92 });
      const options = { renameFields: rename, addMissingFields: addMissing, font };
      const output = mode === 'rebuild'
        ? await rebuildPdf(source.bytes, layouts, options)
        : await repairForm(source.bytes, layouts, options);
      if (controller.signal.aborted) return;
      const lines = describeRepair(output.report);
      const rebuilt = output.report as Partial<RebuildReport>;
      if (rebuilt.pagesRebuilt) lines.unshift(`${rebuilt.pagesRebuilt} ${rebuilt.pagesRebuilt === 1 ? 'page was' : 'pages were'} redrawn with clean text and lines.`);
      if (rebuilt.pagesKept) lines.push(`${rebuilt.pagesKept} ${rebuilt.pagesKept === 1 ? 'page had' : 'pages had'} no readable text and kept the original look.`);
      setPageNumber(1);
      setResult({ bytes: output.bytes, lines: lines.length ? lines : ['Nothing needed fixing.'], mode, uncertain: rebuilt.uncertainWords ?? 0 });
    } catch (failure) {
      if (!controller.signal.aborted) {
        setError(failure instanceof Error && failure.message ? `Could not fix this PDF: ${failure.message}` : 'Could not fix this PDF. Try again.');
      }
    } finally {
      running.current = null;
      if (!controller.signal.aborted) setProgress(null);
    }
  }

  const outputName = `${state.projectName || 'form'}-${result?.mode === 'rebuild' ? 'rebuilt' : 'fixed'}.pdf`;

  function download() {
    if (!result) return;
    const url = URL.createObjectURL(new Blob([result.bytes as BlobPart], { type: 'application/pdf' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = outputName;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  async function openResult() {
    if (!result || opening) return;
    setOpening(true);
    try {
      await openDocumentFromBytes(outputName, result.bytes);
      onClose();
    } catch {
      setError('Could not open the result here. Download it instead.');
      setOpening(false);
    }
  }

  const choice = (value: Mode, title: string, body: string, Icon: typeof Wrench) => (
    <label className={`flex cursor-pointer gap-3 rounded-xl border p-3 text-sm ${mode === value ? 'border-amber-300 bg-amber-300/10' : 'border-white/15 hover:bg-white/5'}`}>
      <input type="radio" name="form-doctor-mode" className="mt-1 accent-amber-300" checked={mode === value}
        onChange={() => setMode(value)} disabled={!!progress} />
      <Icon className="mt-0.5 size-4 shrink-0 text-amber-300" aria-hidden="true" />
      <span>
        <span className="block font-semibold">{title}</span>
        <span className="block text-slate-300">{body}</span>
      </span>
    </label>
  );

  return (
    <dialog
      ref={dialog}
      aria-labelledby="form-doctor-title"
      onCancel={event => { event.preventDefault(); onClose(); }}
      onKeyDown={event => event.stopPropagation()}
      className="m-auto max-h-[calc(100dvh-1rem)] w-[min(60rem,calc(100%-1rem))] max-w-none overflow-hidden rounded-2xl border border-white/15 bg-[#0b1112] p-0 text-white shadow-2xl backdrop:bg-black/80"
    >
      <div className="flex max-h-[calc(100dvh-1rem)] flex-col">
        <header className="flex shrink-0 items-start justify-between gap-4 border-b border-white/10 p-4 sm:px-6">
          <div className="flex min-w-0 items-start gap-3">
            <Wand2 className="mt-1 size-5 shrink-0 text-amber-300" aria-hidden="true" />
            <div className="min-w-0">
              <h2 id="form-doctor-title" className="text-lg font-semibold">Fix this form</h2>
              <p className="truncate text-sm text-slate-300">{state.projectName}.pdf</p>
            </div>
          </div>
          <button type="button" className={button} aria-label="Close form fixer" onClick={onClose}><X className="size-4" /></button>
        </header>

        <div className="min-h-0 overflow-auto p-4 sm:p-6">
          {!result ? (
            <form className="max-w-xl space-y-4" onSubmit={event => { event.preventDefault(); void run(); }}>
              <div className="grid gap-2">
                {choice('rebuild', 'Rebuild clean pages',
                  'Reads each page and redraws it with sharp text and straight lines, without scan specks or smudges. Then fixes the boxes so it is ready to fill in or print.',
                  Sparkles)}
                {choice('repair', 'Repair the boxes only',
                  'Keeps the page exactly as it looks. Splits boxes that copy each other, makes yes/no questions take one answer, adds missing boxes and fixes tab order.',
                  Wrench)}
              </div>
              <fieldset className="space-y-2 text-sm text-slate-200" disabled={!!progress}>
                <label className="flex items-start gap-2">
                  <input type="checkbox" className="mt-1 accent-amber-300" checked={rename} onChange={event => setRename(event.target.checked)} />
                  Name each box after the label printed next to it
                </label>
                <label className="flex items-start gap-2">
                  <input type="checkbox" className="mt-1 accent-amber-300" checked={addMissing} onChange={event => setAddMissing(event.target.checked)} />
                  Add boxes on blank lines and [ ] marks that have none
                </label>
                <label className="flex items-start gap-2">
                  <input type="checkbox" className="mt-1 accent-amber-300" checked={readImage} onChange={event => setReadImage(event.target.checked)} />
                  Read the text from the page image, even if the PDF has text
                </label>
                {mode === 'rebuild' && (
                  <label className="flex items-center gap-2">
                    Lettering
                    <select className="min-h-10 rounded-lg border border-white/20 bg-[#101415] px-3 text-sm text-white" value={font}
                      onChange={event => setFont(event.target.value as 'serif' | 'sans')}>
                      <option value="serif">Classic (Times)</option>
                      <option value="sans">Plain (Helvetica)</option>
                    </select>
                  </label>
                )}
              </fieldset>
              <p className="text-xs text-slate-400">
                Uses the file as you opened it; page moves and marks made here aren't included. Everything runs on this device.
                Scans are read by machine, so check names, numbers and dates in the result before you send it.
              </p>
              {error && <p role="alert" className="text-sm text-amber-300">{error}</p>}
              {progress ? (
                <div role="status" className="space-y-2">
                  <p className="text-sm">{progress.label}</p>
                  <progress className="h-2 w-full accent-amber-300" max={1} value={progress.value} />
                  <button type="button" className={button} onClick={() => { running.current?.abort(); running.current = null; setProgress(null); }}>Cancel</button>
                </div>
              ) : (
                <button type="submit" className={primary} disabled={!source}>
                  {mode === 'rebuild' ? <Sparkles className="size-4" /> : <Wrench className="size-4" />}
                  {mode === 'rebuild' ? 'Rebuild pages' : 'Repair form'}
                </button>
              )}
            </form>
          ) : (
            <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_18rem]">
              <div className="min-w-0 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm text-slate-300">Result, page {pageNumber} of {pageCount || '…'}</span>
                  <div className="flex gap-2">
                    <button className={button} aria-label="Previous page" disabled={pageNumber <= 1}
                      onClick={() => setPageNumber(number => number - 1)}><ChevronLeft className="size-4" /></button>
                    <button className={button} aria-label="Next page" disabled={!pageCount || pageNumber >= pageCount}
                      onClick={() => setPageNumber(number => number + 1)}><ChevronRight className="size-4" /></button>
                  </div>
                </div>
                <div ref={preview} className="max-h-[65dvh] overflow-auto rounded-lg bg-white/5 p-2" />
              </div>
              <div className="space-y-3 rounded-lg border border-white/10 p-3 text-sm">
                <h3 className="font-semibold">What changed</h3>
                <ul className="list-disc space-y-1 pl-4 text-slate-200">
                  {result.lines.map(line => <li key={line}>{line}</li>)}
                </ul>
                {result.uncertain > 0 && (
                  <p className="text-amber-300">{result.uncertain} {result.uncertain === 1 ? 'phrase was' : 'phrases were'} hard to read on the scan. Compare with the original before sending.</p>
                )}
                {error && <p role="alert" className="text-amber-300">{error}</p>}
                <div className="flex flex-col gap-2">
                  <button className={primary} onClick={download}><Download className="size-4" /> Download fillable PDF</button>
                  <button className={button} onClick={() => void openResult()} disabled={opening}>
                    <FolderOpen className="size-4" /> {opening ? 'Opening…' : 'Open it here to fill in'}
                  </button>
                  <button className={button} onClick={() => { setResult(null); setError(''); }}>Try other settings</button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </dialog>
  );
}
