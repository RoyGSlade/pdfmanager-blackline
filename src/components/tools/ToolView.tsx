import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Download, Loader2, XCircle } from 'lucide-react';
import type { ToolDef, InputFile } from './runners/tools';
import { CancelledError, type ToolFile, type ToolOptions, type ToolResult } from './runners/types';

const field = 'min-h-11 w-full rounded-lg border border-white/20 bg-[#101415] px-3 text-sm text-white placeholder:text-white/40';
const primary = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-emerald-300 px-4 text-sm font-semibold text-black hover:bg-emerald-200 disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer';
const secondary = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-white/20 px-4 text-sm hover:bg-white/10 cursor-pointer';

function defaults(tool: ToolDef): ToolOptions {
  return Object.fromEntries(tool.options.map(o => [o.id, o.default ?? (o.kind === 'checkbox' ? false : o.kind === 'select' ? o.choices?.[0]?.value ?? '' : '')]));
}

function DownloadLink({ file }: { file: ToolFile }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const made = URL.createObjectURL(new Blob([file.data as BlobPart], { type: file.mime }));
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [file]);
  const size = typeof file.data === 'string' ? file.data.length : file.data.length;
  return (
    <a href={url || undefined} download={file.name} className={`${secondary} w-full justify-start sm:w-auto`}>
      <Download size={16} aria-hidden="true" />
      <span className="min-w-0 truncate">{file.name}</span>
      <span className="shrink-0 text-xs text-white/50">{size >= 1_000_000 ? `${(size / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(size / 1000))} KB`}</span>
    </a>
  );
}

/** One tool: choose the PDF, set a few options, run with progress and cancel, then see the proof and download. */
export function ToolView({ tool }: { tool: ToolDef }) {
  const [files, setFiles] = useState<InputFile[]>([]);
  const [options, setOptions] = useState<ToolOptions>(() => defaults(tool));
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<{ label: string; value?: number } | null>(null);
  const [result, setResult] = useState<ToolResult | null>(null);
  const [error, setError] = useState('');
  const [hints, setHints] = useState<Record<string, string>>({});
  const controller = useRef<AbortController | null>(null);
  const previewCtl = useRef<AbortController | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; controller.current?.abort(); previewCtl.current?.abort(); };
  }, []);

  async function choose(list: FileList | null) {
    if (!list || !list.length) return;
    setError(''); setResult(null); setHints({});
    const read: InputFile[] = [];
    const exts = tool.accept?.extensions ?? ['.pdf'];
    for (const f of Array.from(list)) {
      const lower = f.name.toLowerCase();
      const okType = tool.accept ? exts.some(e => lower.endsWith(e)) : f.type === 'application/pdf' || lower.endsWith('.pdf');
      if (!okType) { setError(`"${f.name}" is not ${tool.accept ? `a ${tool.accept.label} file` : 'a PDF'}.`); return; }
      read.push({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) });
    }
    setFiles(read);
    if (tool.preview) {
      const ctl = new AbortController();
      previewCtl.current?.abort();
      previewCtl.current = ctl;
      try {
        const found = await tool.preview(read, ctl.signal);
        if (mounted.current && !ctl.signal.aborted) setHints(found);
      } catch { /* a failed quick look just leaves the choice as plain Auto */ }
    }
  }

  async function run() {
    if (running) return;
    const ctl = new AbortController();
    controller.current = ctl;
    setRunning(true); setError(''); setResult(null); setProgress({ label: 'Starting' });
    try {
      const r = await tool.run(files, options, { signal: ctl.signal, progress: (label, value) => { if (mounted.current) setProgress({ label, value }); } });
      if (mounted.current) setResult(r);
    } catch (e) {
      if (mounted.current) setError(e instanceof CancelledError ? 'Cancelled. Nothing was saved.' : (e as Error).message || 'Something went wrong.');
    } finally {
      if (mounted.current) { setRunning(false); setProgress(null); }
    }
  }

  const many = tool.needs === 'many';
  const fileLabel = tool.accept ? (many ? `${tool.accept.label} files` : `${tool.accept.label} file`) : many ? 'PDF files' : 'PDF file';
  return (
    <section aria-label={tool.title} className="grid gap-5 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
      <div className="grid content-start gap-4">
        <p className="text-sm text-[#a4a5ad]">{tool.blurb}</p>
        <label className="grid gap-1.5 text-sm">
          <span className="font-medium">{fileLabel}</span>
          <input type="file" accept={tool.accept ? tool.accept.extensions.join(',') : '.pdf,application/pdf'} multiple={many} aria-label={fileLabel} disabled={running} onChange={e => { void choose(e.currentTarget.files); }} className="block w-full cursor-pointer text-sm file:mr-3 file:min-h-11 file:cursor-pointer file:rounded-lg file:border-0 file:bg-white/10 file:px-4 file:text-sm file:text-white" />
        </label>
        {files.length > 0 && <p className="text-xs text-[#a4a5ad]" data-testid="chosen">{files.length === 1 ? files[0].name : `${files.length} files chosen`}</p>}
        {tool.options.map(o => (
          <div key={o.id} className="grid gap-1.5 text-sm">
            {o.kind === 'select' ? (
              <label className="grid gap-1.5">
                <span className="font-medium">{o.label}</span>
                <select className={field} value={String(options[o.id] ?? '')} disabled={running} onChange={e => setOptions(prev => ({ ...prev, [o.id]: e.target.value }))}>
                  {(o.choices ?? []).map(c => <option key={c.value} value={c.value}>{c.value === 'auto' && hints[o.id] ? `Auto: ${hints[o.id]}` : c.label}</option>)}
                </select>
                {o.help && <span className="text-xs text-[#a4a5ad]">{o.help}</span>}
              </label>
            ) : o.kind === 'checkbox' ? (
              <label className="grid gap-1">
                <span className="flex min-h-11 cursor-pointer items-center gap-3">
                  <input type="checkbox" className="size-5 accent-emerald-300" checked={options[o.id] === true} disabled={running} onChange={e => setOptions(prev => ({ ...prev, [o.id]: e.target.checked }))} />
                  <span>{o.label}</span>
                </span>
                {o.help && <span className="pl-8 text-xs text-[#a4a5ad]">{o.help}</span>}
              </label>
            ) : (
              <label className="grid gap-1.5">
                <span className="font-medium">{o.label}</span>
                {o.kind === 'textarea'
                  ? <textarea className={`${field} py-2`} rows={3} value={String(options[o.id] ?? '')} placeholder={o.placeholder} disabled={running} onChange={e => setOptions(prev => ({ ...prev, [o.id]: e.target.value }))} />
                  : <input type="text" className={field} value={String(options[o.id] ?? '')} placeholder={o.placeholder} disabled={running} onChange={e => setOptions(prev => ({ ...prev, [o.id]: e.target.value }))} />}
                {o.help && <span className="text-xs text-[#a4a5ad]">{o.help}</span>}
              </label>
            )}
          </div>
        ))}
        <div className="flex flex-wrap gap-2">
          <button type="button" className={primary} disabled={running || files.length === 0} onClick={() => void run()}>
            {running && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
            {tool.action}
          </button>
          {running && <button type="button" className={secondary} onClick={() => controller.current?.abort()}>Cancel</button>}
        </div>
        {running && progress && (
          <div role="status" aria-live="polite" className="grid gap-1.5">
            <p className="text-sm">{progress.label}</p>
            <div role="progressbar" aria-label="Progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress.value === undefined ? undefined : Math.round(progress.value * 100)} className="h-2 overflow-hidden rounded-full bg-white/10">
              <div className={`h-full bg-emerald-300 transition-all ${progress.value === undefined ? 'w-1/3 animate-pulse' : ''}`} style={progress.value === undefined ? undefined : { width: `${Math.max(3, Math.round(progress.value * 100))}%` }} />
            </div>
          </div>
        )}
        {error && <p role="alert" className="rounded-lg border border-red-400/40 bg-red-400/10 p-3 text-sm text-red-200">{error}</p>}
      </div>

      <div className="min-w-0">
        {result && (
          <div role="region" aria-label="Result" className="grid gap-4 rounded-xl border border-[#2c2d32] bg-[#101013] p-4">
            <h2 className={`text-base font-semibold ${result.refused ? 'text-red-200' : ''}`}>{result.headline}</h2>
            {result.checks.length > 0 && (
              <ul className="grid gap-1.5" aria-label="Checks">
                {result.checks.map((c, i) => (
                  <li key={i} className="flex items-start gap-2 text-sm">
                    {c.ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-300" aria-label="passed" /> : <XCircle className="mt-0.5 size-4 shrink-0 text-red-300" aria-label="failed" />}
                    <span><span>{c.label}</span>{c.detail && <span className="block text-xs text-[#a4a5ad]">{c.detail}</span>}</span>
                  </li>
                ))}
              </ul>
            )}
            {result.numbers && result.numbers.length > 0 && (
              <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-sm sm:grid-cols-2">
                {result.numbers.map((n, i) => (
                  <div key={i} className="flex justify-between gap-3 border-b border-white/5 py-1">
                    <dt className="text-[#a4a5ad]">{n.label}</dt>
                    <dd>{n.before ? `${n.before} → ${n.after}` : n.after}</dd>
                  </div>
                ))}
              </dl>
            )}
            {result.table && (
              <div className="max-h-72 overflow-auto rounded-lg border border-white/10">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-[#16171c]"><tr>{result.table[0].map((h, i) => <th key={i} className="px-2 py-1.5 font-medium">{h}</th>)}</tr></thead>
                  <tbody>{result.table.slice(1).map((r, i) => <tr key={i} className="border-t border-white/5">{r.map((c, j) => <td key={j} className="px-2 py-1 align-top">{c}</td>)}</tr>)}</tbody>
                </table>
              </div>
            )}
            {result.preview && <pre aria-label="Preview" className="max-h-64 overflow-auto whitespace-pre-wrap rounded-lg bg-black/40 p-3 text-xs leading-relaxed">{result.preview}</pre>}
            {result.files.length > 0 && (
              <div className="grid gap-2" aria-label="Downloads">
                {result.files.slice(0, 12).map(f => <DownloadLink key={f.name} file={f} />)}
                {result.files.length > 12 && <p className="text-xs text-[#a4a5ad]">{result.files.length - 12} more files not shown.</p>}
              </div>
            )}
          </div>
        )}
        {!result && !running && !error && <p className="rounded-xl border border-dashed border-[#2c2d32] p-4 text-sm text-[#a4a5ad]">The result and a download will show here.</p>}
      </div>
    </section>
  );
}
