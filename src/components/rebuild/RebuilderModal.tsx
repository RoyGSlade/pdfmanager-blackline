import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot, ChevronRight, Download, FileCode, FileText, LayoutTemplate, LoaderCircle, Printer, RotateCcw, ScanLine, Undo2, X,
} from 'lucide-react';
import { useEditor } from '../../context/EditorContext';
import { readPageLayouts } from '../../engine/formDoctor/reader';
import { classify } from '../../engine/rebuild/classify';
import { coverage } from '../../engine/rebuild/coverage';
import { restoreLines } from '../../engine/rebuild/edit';
import { extractLines, type ExtractResult } from '../../engine/rebuild/extract';
import { allBlocks, blockFieldNames, countSlots, type RebuiltForm } from '../../engine/rebuild/model';
import { renderHtml } from '../../engine/rebuild/renderHtml';
import { renderPdf } from '../../engine/rebuild/renderPdf';
import { CoverageBanner } from './CoverageBanner';
import { LocalAiPanel } from './LocalAiPanel';
import { PreviewFrame } from './PreviewFrame';
import { StructureList } from './StructureList';
import { downloadFile, fileStem, printHtml } from './output';

const buttonShape = 'inline-flex min-h-9 items-center justify-center gap-2 rounded-lg border border-white/15 px-3 text-sm disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer';
const button = `${buttonShape} hover:bg-white/10`;
const primary = `${buttonShape} border-sky-300 bg-sky-300 font-semibold text-black hover:bg-sky-200`;

type Phase =
  | { kind: 'reading'; label: string; value: number }
  | { kind: 'stopped' }
  | { kind: 'failed'; message: string }
  | { kind: 'ready' };

interface ReadInfo {
  seconds: number;
  pages: number;
  scanned: boolean;
}

/** Phase 4: turn a legacy PDF form into a clean, modern HTML/PDF template. */
export const RebuilderModal: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { state, inspections } = useEditor();
  const source = state.sources[0];
  const fields = useMemo(() => (source ? inspections.get(source.sourceId)?.formFields ?? [] : []), [inspections, source]);
  const dialog = useRef<HTMLDialogElement>(null);
  const running = useRef<AbortController | null>(null);
  const hasForm = useRef(false);
  const history = useRef<RebuiltForm[]>([]);
  const lastEdit = useRef<string | undefined>(undefined);
  // The form as it is now, for changes that arrive later than the render that
  // asked for them (the local AI's answer): those build on the latest edits.
  const current = useRef<RebuiltForm | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: 'reading', label: 'Starting', value: 0 });
  const [extraction, setExtraction] = useState<ExtractResult | null>(null);
  const [automatic, setAutomatic] = useState<RebuiltForm | null>(null);
  const [form, setForm] = useState<RebuiltForm | null>(null);
  const [undoCount, setUndoCount] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [mode, setMode] = useState<'blank' | 'filled'>('blank');
  const [readInfo, setReadInfo] = useState<ReadInfo | null>(null);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'warn'; text: string } | null>(null);
  const [making, setMaking] = useState(false);

  useEffect(() => {
    dialog.current?.showModal();
    void read(false);
    return () => running.current?.abort();
    // Reads once when opened; "Read the page images" reads again on request.
  }, []);

  async function read(image: boolean) {
    if (!source) {
      setPhase({ kind: 'failed', message: 'Open a PDF form first.' });
      return;
    }
    running.current?.abort();
    const controller = new AbortController();
    running.current = controller;
    setNotice(null);
    setPhase({ kind: 'reading', label: 'Starting', value: 0 });
    const started = performance.now();
    // Pages with their own text are read from it; the scan reader only runs for the rest.
    let scanned = image;
    try {
      const layouts = await readPageLayouts(source, { read: image ? 'image' : 'auto', preferImageText: false }, controller.signal,
        (label, value) => {
          if (/scan/i.test(label)) scanned = true;
          setPhase({ kind: 'reading', label, value: value * 0.96 });
        });
      setPhase({ kind: 'reading', label: 'Finding headings, fields and choices', value: 0.97 });
      const result = extractLines(layouts, fields);
      const built = classify(result.lines, { fallbackTitle: state.projectName });
      if (controller.signal.aborted) return;
      history.current = [];
      lastEdit.current = undefined;
      setUndoCount(0);
      setExtraction(result);
      setAutomatic(built);
      show(built);
      setSelected(null);
      hasForm.current = true;
      setReadInfo({
        seconds: (performance.now() - started) / 1000,
        pages: layouts.length,
        scanned,
      });
      setPhase({ kind: 'ready' });
    } catch (failure) {
      if (controller.signal.aborted) {
        setPhase(hasForm.current ? { kind: 'ready' } : { kind: 'stopped' });
        return;
      }
      const detail = failure instanceof Error && failure.message ? `: ${failure.message}` : '.';
      setPhase({ kind: 'failed', message: `Could not read this form${detail}` });
    } finally {
      if (running.current === controller) running.current = null;
    }
  }

  function show(next: RebuiltForm) {
    current.current = next;
    setForm(next);
  }

  /** One undoable step from the form as it is now (never from an older render's copy). */
  const commit = (next: RebuiltForm, coalesce?: string) => {
    const now = current.current;
    if (!now || next === now) return;
    if (!coalesce || coalesce !== lastEdit.current) {
      history.current.push(now);
      if (history.current.length > 80) history.current.shift();
      setUndoCount(history.current.length);
    }
    lastEdit.current = coalesce;
    show(next);
  };

  const readImages = () => {
    if (undoCount && !window.confirm('Reading again starts a new version and drops your changes. Go on?')) return;
    void read(true);
  };

  const undo = () => {
    const previous = history.current.pop();
    if (!previous) return;
    lastEdit.current = undefined;
    setUndoCount(history.current.length);
    show(previous);
  };

  const report = useMemo(() => (form && extraction ? coverage(form, extraction.lines) : null), [form, extraction]);
  // Lines the automatic version already could not keep word for word: the reader's doing, not an edit.
  const readerChanged = useMemo(() => new Set(automatic && extraction ? coverage(automatic, extraction.lines).changed.map(line => line.id) : []),
    [automatic, extraction]);
  const uncertain = useMemo(() => new Set((extraction?.lines ?? []).filter(line => (line.confidence ?? 100) < 60).map(line => line.id)), [extraction]);
  const values = state.formValues;
  const answered = useMemo(() => {
    if (!form) return 0;
    const used = new Set(allBlocks(form).flatMap(blockFieldNames));
    return Object.entries(values).filter(([name, value]) => used.has(name) && value !== '' && value !== false).length;
  }, [form, values]);
  const html = useMemo(() => (form ? renderHtml(form, { mode, values, highlightId: selected ?? undefined }) : ''), [form, mode, values, selected]);
  const counts = useMemo(() => {
    const result: Record<string, number> = {};
    for (const block of form ? allBlocks(form) : []) result[block.type] = (result[block.type] ?? 0) + 1;
    return result;
  }, [form]);

  const stem = `${fileStem(state.projectName || source?.fileName || 'form')}-modern${mode === 'filled' ? '-filled' : ''}`;

  const downloadHtml = () => {
    if (!form) return;
    downloadFile(renderHtml(form, { mode, values }), `${stem}.html`, 'text/html;charset=utf-8');
  };
  const downloadWord = () => {
    if (!form) return;
    downloadFile(`﻿${renderHtml(form, { mode, values, flavor: 'word' })}`, `${stem}.doc`, 'application/msword');
  };
  const downloadPdf = async () => {
    if (!form || making) return;
    setMaking(true);
    setNotice(null);
    try {
      const result = await renderPdf(form, { mode, values });
      downloadFile(result.bytes, `${stem}.pdf`, 'application/pdf');
      const swaps = result.replacements.slice(0, 5).map(item => `${item.from} → ${item.to || '(nothing)'}`).join(', ');
      setNotice(result.replaced
        ? { tone: 'warn', text: `${result.replaced} ${result.replaced === 1 ? 'character' : 'characters'} the PDF's standard fonts can't print ${result.replaced === 1 ? 'was' : 'were'} swapped for the closest plain one: ${swaps}${result.replacements.length > 5 ? '…' : ''}. The HTML keeps them as they are.` }
        : { tone: 'ok', text: `Saved a ${result.pageCount}-page PDF with ${result.fieldCount} fillable ${result.fieldCount === 1 ? 'box' : 'boxes'}.` });
    } catch (failure) {
      setNotice({ tone: 'warn', text: `Could not make the PDF${failure instanceof Error && failure.message ? `: ${failure.message}` : '.'}` });
    } finally {
      setMaking(false);
    }
  };
  const print = () => {
    if (form) printHtml(renderHtml(form, { mode, values }));
  };

  const ready = phase.kind === 'ready' && form && extraction && report;

  return (
    <dialog
      ref={dialog}
      aria-labelledby="rebuilder-title"
      onCancel={event => { event.preventDefault(); onClose(); }}
      onKeyDown={event => event.stopPropagation()}
      className="m-0 h-dvh max-h-none w-dvw max-w-none overflow-hidden bg-[#0b1112] p-0 text-white backdrop:bg-black/80"
    >
      <div className="flex h-full flex-col">
        <header className="flex shrink-0 items-center gap-3 border-b border-white/10 px-4 py-3">
          <div className="flex min-w-40 flex-1 items-center gap-3">
            <LayoutTemplate className="size-5 shrink-0 text-sky-300" aria-hidden="true" />
            <div className="min-w-0">
              <h2 id="rebuilder-title" className="truncate text-base font-semibold">Modernize form</h2>
              <p className="truncate text-xs text-slate-400">{fileStem(state.projectName || source?.fileName || 'form')}.pdf · keeps every line of the original text</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {ready && (
              <>
                <div role="radiogroup" aria-label="Show the form" className="inline-flex rounded-lg border border-white/15 p-0.5 text-sm">
                  {(['blank', 'filled'] as const).map(value => (
                    <button key={value} type="button" role="radio" aria-checked={mode === value}
                      className={`rounded-md px-3 py-1 cursor-pointer ${mode === value ? 'bg-sky-300 font-semibold text-black' : 'text-slate-300 hover:bg-white/10'}`}
                      onClick={() => setMode(value)}
                      title={value === 'filled' ? `${answered} ${answered === 1 ? 'answer' : 'answers'} typed into this form` : 'Empty template'}>
                      {value === 'blank' ? 'Blank' : `Pre-filled${answered ? ` (${answered})` : ''}`}
                    </button>
                  ))}
                </div>
                <button type="button" className={button} onClick={undo} disabled={!undoCount} title="Undo the last change">
                  <Undo2 className="size-4" /> Undo
                </button>
                <button type="button" className={button} title="Go back to the automatic version" disabled={!automatic || form === automatic}
                  onClick={() => automatic && commit(automatic)}>
                  <RotateCcw className="size-4" /> Start over
                </button>
                <span className="mx-1 hidden h-6 w-px bg-white/10 sm:block" />
                <button type="button" className={button} onClick={downloadHtml}><FileCode className="size-4" /> HTML</button>
                <button type="button" className={button} onClick={downloadWord} title="A .doc copy that Word opens and edits">
                  <FileText className="size-4" /> Word-friendly
                </button>
                <button type="button" className={button} onClick={() => void downloadPdf()} disabled={making}>
                  {making ? <LoaderCircle className="size-4 animate-spin" /> : <Download className="size-4" />} Fillable PDF
                </button>
                <button type="button" className={primary} onClick={print}><Printer className="size-4" /> Print / Save as PDF</button>
              </>
            )}
            <button type="button" className={button} aria-label="Close modernize form" onClick={onClose}><X className="size-4" /></button>
          </div>
        </header>

        {!ready ? (
          <div className="flex flex-1 items-center justify-center p-6">
            <div className="w-full max-w-md space-y-4 text-sm">
              {phase.kind === 'reading' && (
                <div role="status" className="space-y-3">
                  <p className="font-medium">{phase.label}</p>
                  <div role="progressbar" aria-label="Reading" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(phase.value * 100)}
                    className="h-2 w-full overflow-hidden rounded-full bg-white/10">
                    <div className="h-full rounded-full bg-sky-300 transition-[width] duration-300" style={{ width: `${Math.round(phase.value * 100)}%` }} />
                  </div>
                  <p className="text-xs text-slate-400">
                    Reading happens on this device. Scanned pages are read letter by letter and take several seconds each.
                  </p>
                  <button type="button" className={button} onClick={() => running.current?.abort()}>Cancel</button>
                </div>
              )}
              {phase.kind === 'stopped' && (
                <div className="space-y-3">
                  <p>Stopped. Nothing was changed.</p>
                  <div className="flex gap-2">
                    <button type="button" className={primary} onClick={() => void read(false)}>Read again</button>
                    <button type="button" className={button} onClick={onClose}>Close</button>
                  </div>
                </div>
              )}
              {phase.kind === 'failed' && (
                <div className="space-y-3">
                  <p role="alert" className="text-amber-300">{phase.message}</p>
                  {source && (
                    <div className="flex flex-wrap gap-2">
                      <button type="button" className={primary} onClick={() => void read(false)}>Try again</button>
                      <button type="button" className={button} onClick={() => void read(true)}><ScanLine className="size-4" /> Read the page images</button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
            <aside className="flex min-h-0 flex-col border-white/10 max-lg:max-h-[45dvh] lg:w-[27rem] lg:shrink-0 lg:border-r">
              <div className="min-h-0 flex-1 space-y-3 overflow-auto p-3">
                <CoverageBanner report={report} readerChanged={readerChanged} onRestore={() => commit(restoreLines(form, report.missing, extraction.lines))}
                  onReadImages={readInfo?.scanned ? undefined : readImages} />
                {notice && (
                  <p role="status" className={`rounded-lg border p-2.5 text-xs ${notice.tone === 'ok' ? 'border-emerald-300/30 text-emerald-100' : 'border-amber-300/40 bg-amber-300/10 text-amber-100'}`}>
                    {notice.text}
                  </p>
                )}
                <div className="space-y-1 px-1 text-xs text-slate-400">
                  <p>
                    Read {readInfo?.pages} {readInfo?.pages === 1 ? 'page' : 'pages'} in {readInfo ? readInfo.seconds.toFixed(1) : '?'} s
                    {readInfo?.scanned ? ' from the page images.' : ' from the PDF\'s own text.'}{' '}
                    {countSlots(form)} places to write or tick.
                  </p>
                  <p>
                    {Object.entries(counts).map(([type, count]) => `${count} ${type === 'kvTable' ? 'field tables' : type === 'paragraph' ? 'text blocks' : `${type}s`}`).join(', ')}.
                  </p>
                  {extraction.uncertain > 0 && (
                    <p className="text-amber-300">{extraction.uncertain} {extraction.uncertain === 1 ? 'line was' : 'lines were'} hard to read. They are marked; compare them with the original.</p>
                  )}
                  {extraction.specks > 0 && <p>{extraction.specks} {extraction.specks === 1 ? 'speck' : 'specks'} the reader could not make into words {extraction.specks === 1 ? 'was' : 'were'} left out.</p>}
                  {!readInfo?.scanned && (
                    <button type="button" className="inline-flex items-center gap-1 text-sky-300 underline decoration-dotted underline-offset-2 hover:text-sky-200 cursor-pointer"
                      onClick={readImages}>
                      <ScanLine className="size-3.5" aria-hidden="true" /> Read the page images instead (slower; for scans with poor text)
                    </button>
                  )}
                </div>
                <StructureList form={form} lines={extraction.lines} selected={selected} uncertain={uncertain}
                  onSelect={setSelected} onChange={commit} />
                <details className="group rounded-xl border border-white/10 p-3">
                  <summary className="flex cursor-pointer list-none items-center gap-2 text-sm font-medium">
                    <ChevronRight className="size-4 transition-transform group-open:rotate-90" aria-hidden="true" />
                    <Bot className="size-4 text-sky-300" aria-hidden="true" /> Local AI (optional)
                  </summary>
                  <div className="pt-3">
                    <LocalAiPanel lines={extraction.lines} fields={fields} onResult={next => {
                      setSelected(null);
                      commit(next);
                    }} />
                  </div>
                </details>
              </div>
            </aside>
            <section aria-label="Preview" className="min-h-0 flex-1 p-3">
              <PreviewFrame html={html} selectedId={selected} />
            </section>
          </div>
        )}
      </div>
    </dialog>
  );
};
