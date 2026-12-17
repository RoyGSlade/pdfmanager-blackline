import { useState } from 'react';
import { CircleCheck, TriangleAlert } from 'lucide-react';
import type { CoverageReport } from '../../engine/rebuild/coverage';
import type { SourceLine } from '../../engine/rebuild/extract';

const link = 'underline decoration-dotted underline-offset-2 hover:text-white cursor-pointer';
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

function LineList({ lines }: { lines: SourceLine[] }) {
  return (
    <ul className="mt-1 max-h-40 list-disc space-y-0.5 overflow-auto pl-4 text-slate-300">
      {lines.map(line => <li key={line.id}><span className="text-slate-500">p.{line.page + 1}</span> {line.text}</li>)}
    </ul>
  );
}

/**
 * Says whether every line of the original text made it into the new form.
 * `readerChanged` holds the ids of lines whose words the automatic version
 * already could not keep whole: those are the reader's doing, not the person's.
 */
export function CoverageBanner({ report, readerChanged = new Set(), onRestore, onReadImages }: {
  report: CoverageReport;
  readerChanged?: ReadonlySet<string>;
  onRestore: () => void;
  /** Offered when no text was read; left out when the page images were read already. */
  onReadImages?: () => void;
}) {
  const [open, setOpen] = useState<'missing' | 'twice' | 'edited' | 'reader' | 'omitted' | null>(null);
  const toggle = (what: typeof open) => setOpen(current => (current === what ? null : what));
  const problems = report.missing.length + report.duplicated.length;
  const byReader = report.changed.filter(line => readerChanged.has(line.id));
  const edited = report.changed.filter(line => !readerChanged.has(line.id));

  return (
    <div className="space-y-2 text-xs">
      {problems > 0 ? (
        <div role="alert" className="rounded-lg border border-amber-300/40 bg-amber-300/10 p-2.5 text-amber-100">
          <p className="flex items-start gap-2 font-medium">
            <TriangleAlert className="mt-px size-4 shrink-0 text-amber-300" aria-hidden="true" />
            <span>
              {report.missing.length > 0 && <>{plural(report.missing.length, 'line', 'lines')} of the original text {report.missing.length === 1 ? 'is' : 'are'} not in the new form. </>}
              {report.duplicated.length > 0 && <>{plural(report.duplicated.length, 'line appears', 'lines appear')} more than once.</>}
            </span>
          </p>
          <p className="mt-1 flex flex-wrap gap-x-3 pl-6">
            {report.missing.length > 0 && <button type="button" className={link} onClick={() => toggle('missing')}>{open === 'missing' ? 'Hide' : 'Show'} missing</button>}
            {report.missing.length > 0 && <button type="button" className={link} onClick={onRestore}>Put them back</button>}
            {report.duplicated.length > 0 && <button type="button" className={link} onClick={() => toggle('twice')}>{open === 'twice' ? 'Hide' : 'Show'} repeated</button>}
          </p>
          {open === 'missing' && <LineList lines={report.missing} />}
          {open === 'twice' && <LineList lines={report.duplicated.map(item => item.line)} />}
        </div>
      ) : report.total === 0 ? (
        <div role="status" className="rounded-lg border border-amber-300/40 bg-amber-300/10 p-2.5 text-amber-100">
          <p className="flex items-start gap-2 font-medium">
            <TriangleAlert className="mt-px size-4 shrink-0 text-amber-300" aria-hidden="true" />
            <span>No text was read from this PDF, so there is nothing to carry over yet.</span>
          </p>
          <p className="mt-1 pl-6">
            {onReadImages ? (
              <>If it is a scan, or its words are drawn as shapes, <button type="button" className={link} onClick={onReadImages}>read the page images</button> instead.</>
            ) : 'The page images were read too and gave no words. Compare with the original, or type the text into the new form.'}
          </p>
        </div>
      ) : report.changed.length ? (
        <p role="status" className="rounded-lg border border-white/10 p-2.5 text-slate-200">
          All {report.total} lines of the original have a place in the new form.
        </p>
      ) : (
        <p role="status" className="flex items-center gap-2 rounded-lg border border-emerald-300/30 bg-emerald-300/5 p-2.5 text-emerald-100">
          <CircleCheck className="size-4 shrink-0 text-emerald-300" aria-hidden="true" />
          All {report.total} lines of the original text are in the new form.
        </p>
      )}
      {byReader.length > 0 && (
        <div className="rounded-lg border border-amber-300/40 p-2.5 text-amber-100">
          <p>
            The reader could not keep every word of {plural(byReader.length, 'line', 'lines')} in place. Compare {byReader.length === 1 ? 'it' : 'them'} with the original.{' '}
            <button type="button" className={link} onClick={() => toggle('reader')}>{open === 'reader' ? 'Hide' : 'Show'} the original</button>
          </p>
          {open === 'reader' && <LineList lines={byReader} />}
        </div>
      )}
      {edited.length > 0 && (
        <div className="rounded-lg border border-white/10 p-2.5 text-slate-300">
          <p>
            You edited the words of {plural(edited.length, 'line', 'lines')}.{' '}
            <button type="button" className={link} onClick={() => toggle('edited')}>{open === 'edited' ? 'Hide' : 'Show'} the original</button>
          </p>
          {open === 'edited' && <LineList lines={edited} />}
        </div>
      )}
      {report.missingFields.length > 0 && (
        <p className="rounded-lg border border-white/10 p-2.5 text-slate-300">
          {plural(report.missingFields.length, 'box', 'boxes')} from the original form {report.missingFields.length === 1 ? 'is' : 'are'} not used: {report.missingFields.slice(0, 6).join(', ')}{report.missingFields.length > 6 ? '…' : ''}
        </p>
      )}
      {report.omitted.length > 0 && (
        <div className="px-1 text-slate-400">
          <p>
            {plural(report.omitted.length, 'repeated page header or page number was', 'repeated page headers and page numbers were')} left out.{' '}
            <button type="button" className={link} onClick={() => toggle('omitted')}>{open === 'omitted' ? 'Hide' : 'Show'}</button>
          </p>
          {open === 'omitted' && <LineList lines={report.omitted} />}
        </div>
      )}
    </div>
  );
}
