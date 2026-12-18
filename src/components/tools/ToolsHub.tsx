import { useEffect, useRef, useState } from 'react';
import {
  Archive, ArrowLeft, Highlighter, Search, BookMarked, Braces, Database, Eraser, FileLock2, FileText, FileType2, Layers, LayoutPanelTop, ListTree, Lock, ScanText, Scissors, ShieldOff, Table2, TextCursorInput, Volume2, Workflow, Wrench, X,
} from 'lucide-react';
import { ToolView } from './ToolView';
import { TOOLS } from './runners/tools';

const ICONS: Record<string, typeof FileText> = {
  searchable: ScanText, text: FileText, tables: Table2, bookmarks: BookMarked, split: Scissors, word: FileType2,
  fillable: TextCursorInput, redact: ShieldOff, batch: Layers,
  clean: Eraser, analyze: Search, annotate: Highlighter, recover: Wrench, ocr: ScanText, tts: Volume2, layout: LayoutPanelTop, 'index-viewer': ListTree, flatten: Lock,
  'form-schema': FileLock2, metadata: Braces, catalog: Database, listing: Database, index: ListTree, parquet: Database, archive: Archive, pipeline: Workflow,
};

/** Full-screen Tools hub: a card for each tool; opening one shows its panel. Everything runs on this device. */
export function ToolsHub({ onClose }: { onClose: () => void }) {
  const [activeId, setActiveId] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const active = TOOLS.find(t => t.id === activeId);
  const groups = [...TOOLS.reduce((m, t) => m.set(t.group ?? 'More', [...(m.get(t.group ?? 'More') ?? []), t]), new Map<string, typeof TOOLS>())];

  useEffect(() => {
    root.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !activeId) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeId, onClose]);

  return (
    <div ref={root} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Tools" className="fixed inset-0 z-50 flex flex-col overflow-hidden bg-[#0a0a0c] text-[#e8e8ea] outline-none">
      <header className="flex min-h-14 shrink-0 items-center justify-between gap-3 border-b border-[#2c2d32] px-4">
        <div className="flex min-w-0 items-center gap-2">
          {active && (
            <button type="button" onClick={() => setActiveId(null)} className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-[#a4a5ad] hover:bg-white/10 hover:text-white cursor-pointer" aria-label="Back to all tools">
              <ArrowLeft size={18} aria-hidden="true" />
            </button>
          )}
          <h1 className="truncate text-base font-semibold">{active ? active.title : 'Tools'}</h1>
        </div>
        <button type="button" onClick={onClose} className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-[#a4a5ad] hover:bg-white/10 hover:text-white cursor-pointer" aria-label="Close tools">
          <X size={18} aria-hidden="true" />
        </button>
      </header>
      <main className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-5xl px-4 py-5">
          {active ? (
            <ToolView key={active.id} tool={active} />
          ) : (
            <>
              <p className="mb-4 max-w-xl text-sm text-[#a4a5ad]">Pick a job. Each one runs on this device and makes a new copy; your original is never changed.</p>
              {groups.map(([group, tools]) => (
                <section key={group} aria-label={group} className="mb-6">
                  <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[#a4a5ad]">{group}</h2>
                  <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {tools.map(tool => {
                      const Icon = ICONS[tool.id] ?? FileText;
                      return (
                        <li key={tool.id}>
                          <button type="button" onClick={() => setActiveId(tool.id)} className="flex min-h-24 w-full cursor-pointer items-start gap-3 rounded-xl border border-[#2c2d32] bg-[#101013] p-4 text-left transition-colors hover:border-emerald-300/50 hover:bg-[#14151a]">
                            <Icon className="mt-0.5 size-5 shrink-0 text-emerald-300" aria-hidden="true" />
                            <span className="min-w-0">
                              <span className="block text-sm font-semibold">{tool.title}</span>
                              <span className="mt-1 block text-xs leading-relaxed text-[#a4a5ad]">{tool.blurb}</span>
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ))}
            </>
          )}
        </div>
      </main>
    </div>
  );
}
