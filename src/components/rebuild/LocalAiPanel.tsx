import { useEffect, useRef, useState } from 'react';
import { Bot, LoaderCircle, TriangleAlert } from 'lucide-react';
import type { FormFieldInfo } from '../../types';
import type { SourceLine } from '../../engine/rebuild/extract';
import type { RebuiltForm } from '../../engine/rebuild/model';
import {
  aiLines, checkEndpoint, loadOllamaSettings, restructureWithOllama, saveOllamaSettings, type OllamaSettings, type VerbatimReport,
} from '../../engine/rebuild/ollama';

const input = 'w-full min-h-9 rounded-md border border-white/15 bg-[#101415] px-2.5 py-1.5 text-sm text-white focus:border-sky-300 focus:outline-none';
const button = 'inline-flex min-h-9 items-center justify-center gap-2 rounded-lg border border-white/15 px-3 text-sm hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer';

interface Props {
  lines: SourceLine[];
  fields: FormFieldInfo[];
  onResult: (form: RebuiltForm) => void;
}

/** Optional: ask an AI running on this computer (Ollama) for a better structure. */
export function LocalAiPanel({ lines, fields, onResult }: Props) {
  const [settings, setSettings] = useState<OllamaSettings>(() => loadOllamaSettings());
  const [running, setRunning] = useState(false);
  const [message, setMessage] = useState<{ tone: 'ok' | 'warn'; text: string } | null>(null);
  const [report, setReport] = useState<VerbatimReport | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const controller = useRef<AbortController | null>(null);
  const check = checkEndpoint(settings.endpoint);
  // The answer arrives renders later: hand it to the latest onResult, which applies it to the form as it is then.
  const deliver = useRef(onResult);
  useEffect(() => {
    deliver.current = onResult;
  }, [onResult]);

  useEffect(() => () => controller.current?.abort(), []);
  // An answer about lines that were read again would not fit them.
  useEffect(() => () => controller.current?.abort(), [lines]);
  useEffect(() => {
    if (!running) return;
    const started = Date.now();
    setElapsed(0);
    const timer = window.setInterval(() => setElapsed(Math.round((Date.now() - started) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [running]);

  const update = (patch: Partial<OllamaSettings>) => {
    const next = { ...settings, ...patch };
    setSettings(next);
    saveOllamaSettings(next);
  };

  async function run() {
    if (running || !check.ok) return;
    const abort = new AbortController();
    controller.current = abort;
    setRunning(true);
    setMessage(null);
    setReport(null);
    try {
      const outcome = await restructureWithOllama(lines, fields, settings, { signal: abort.signal });
      if (abort.signal.aborted) return;
      if (outcome.ok === true) {
        deliver.current(outcome.form);
        const removed = outcome.report.unknownFields.length;
        setMessage({
          tone: 'ok',
          text: `Applied. Every line of the original is still there, word for word.${removed ? ` ${removed} made-up field ${removed === 1 ? 'name was' : 'names were'} removed.` : ''} Undo goes back to the version just before, with any changes you made while waiting.`,
        });
      } else if ('reason' in outcome) {
        setMessage({ tone: 'warn', text: `${outcome.reason} The automatic version is kept.` });
        if (outcome.report) setReport(outcome.report);
      }
    } finally {
      if (controller.current === abort) controller.current = null;
      setRunning(false);
    }
  }

  const sending = aiLines(lines).length;

  return (
    <div className="space-y-3 text-sm">
      <label className="flex items-start gap-2">
        <input type="checkbox" className="mt-1 accent-sky-300" checked={settings.enabled} onChange={event => update({ enabled: event.target.checked })} />
        <span>
          Use a local AI model (Ollama)
          <span className="block text-xs text-slate-400">Off by default. Nothing is sent until you press the button below.</span>
        </span>
      </label>
      {settings.enabled && (
        <>
          <label className="block space-y-1">
            <span className="text-xs text-slate-300">Address</span>
            <input className={input} value={settings.endpoint} spellCheck={false} onChange={event => update({ endpoint: event.target.value })} />
          </label>
          {'reason' in check && <p role="alert" className="text-xs text-amber-300">{check.reason}</p>}
          <label className="block space-y-1">
            <span className="text-xs text-slate-300">Model</span>
            <input className={input} value={settings.model} spellCheck={false} onChange={event => update({ model: event.target.value })} />
          </label>
          <p className="text-xs leading-relaxed text-slate-400">
            Sends the model at that address the {sending} lines read from this form (each line&apos;s text, id and page number, the names
            of the boxes on it, and how many unnamed tick boxes and blanks it has) and the form&apos;s field list (each field&apos;s name, type
            and options). It does not send the PDF, the page images, typed answers, tooltips or positions. Ollama has to allow this page: start it with <code className="rounded bg-white/10 px-1">OLLAMA_ORIGINS</code> set to this page&apos;s
            address. The hosted site only lets the page reach localhost and 127.0.0.1. The result is used only if it keeps every line word for word,
            in order and once, with every box beside the same words.
          </p>
          {running ? (
            <div role="status" className="flex items-center gap-2">
              <LoaderCircle className="size-4 animate-spin text-sky-300" aria-hidden="true" />
              <span className="flex-1 text-slate-300">Waiting for the local AI… {elapsed} s. A long form can take minutes.</span>
              <button type="button" className={button} onClick={() => controller.current?.abort()}>Cancel</button>
            </div>
          ) : (
            <button type="button" className={button} disabled={!check.ok || !settings.model.trim() || !sending} onClick={() => void run()}>
              <Bot className="size-4 text-sky-300" aria-hidden="true" /> Restructure with local AI
            </button>
          )}
        </>
      )}
      {message && (
        <p role="status" className={`text-xs ${message.tone === 'ok' ? 'text-emerald-300' : 'text-amber-300'}`}>
          {message.tone === 'warn' && <TriangleAlert className="mr-1 inline size-3.5" aria-hidden="true" />}
          {message.text}
        </p>
      )}
      {report && (report.dropped.length + report.moved.length + report.added.length + report.repeated.length + report.fields.length > 0) && (
        <div className="max-h-48 space-y-2 overflow-auto rounded-md border border-amber-300/30 bg-amber-300/5 p-2 text-xs">
          {report.dropped.length > 0 && (
            <div>
              <p className="font-semibold text-amber-200">Dropped or changed ({report.dropped.length})</p>
              <ul className="list-disc space-y-0.5 pl-4 text-slate-300">
                {report.dropped.slice(0, 30).map(line => <li key={line.id}>p.{line.page + 1}: {line.text}</li>)}
              </ul>
            </div>
          )}
          {report.moved.length > 0 && (
            <div>
              <p className="font-semibold text-amber-200">Out of order ({report.moved.length})</p>
              <ul className="list-disc space-y-0.5 pl-4 text-slate-300">
                {report.moved.slice(0, 30).map(line => <li key={line.id}>p.{line.page + 1}: {line.text}</li>)}
              </ul>
            </div>
          )}
          {report.added.length > 0 && (
            <div>
              <p className="font-semibold text-amber-200">Not in the original ({report.added.length})</p>
              <ul className="list-disc space-y-0.5 pl-4 text-slate-300">
                {report.added.slice(0, 30).map((text, index) => <li key={index}>{text}</li>)}
              </ul>
            </div>
          )}
          {report.repeated.length > 0 && (
            <div>
              <p className="font-semibold text-amber-200">Repeated ({report.repeated.length})</p>
              <ul className="list-disc space-y-0.5 pl-4 text-slate-300">
                {report.repeated.slice(0, 30).map((text, index) => <li key={index}>{text}</li>)}
              </ul>
            </div>
          )}
          {report.fields.length > 0 && (
            <div>
              <p className="font-semibold text-amber-200">Boxes ({report.fields.length})</p>
              <ul className="list-disc space-y-0.5 pl-4 text-slate-300">
                {report.fields.slice(0, 30).map((text, index) => <li key={index}>{text}</li>)}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
