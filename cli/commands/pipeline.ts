import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { intFlag, parsePageRange, stringFlag } from '../lib/args';
import { toolVersion, writeRunLog, type RunLog } from '../lib/runlog';
import { CliError, type CliCommand, type FileResult } from '../lib/types';
import { defaultWorkers, listPdfs, round, settingsHash, toCsv, writeFileMkdir } from '../batch/common';
import { DEFAULT_STEPS, processFile, secondsPerPage, settingsForProvenance, STEP_NAMES, SUMMARY_HEADER, summaryRow, type PipelineFileResult, type PipelineSettings, type StepName } from '../batch/pipeline';
import { ocrOptionsFromFlags } from './ocr';

const USAGE = `pdfmanager pipeline <dir> --out <dir> [--steps recover,searchable,text,layout] [--pages 1-2] [--dpi N]
                    [--workers N] [--page-budget 120] [--kind auto|newspaper|book|paper|manual]
                    [--resume] [--read-again] [--cache dir] [--no-image] [--no-deskew] [--no-columns] [--no-correct]

Runs a chain of steps on every PDF in <dir> (sorted by name, not recursive) and
writes, per file, a folder <out>/<name>/ with the results and a provenance.json
(source file, SHA-256, tool version, settings, outputs with their SHA-256).
One bad file never stops the run: it is recorded as an error and the next file
starts. The run also writes <out>/summary.csv (deterministic), <out>/timing.csv
(seconds per page) and <out>/run-log.json.
Steps (run in the order given):
  recover     rebuild a cut-off or unreadable PDF first (healthy files pass through)
  searchable  invisible OCR text layer on scanned pages     -> <name>.searchable.pdf
  text        one reading stream as plain text, page markers -> <name>.txt
  layout      typed block manifest (boxes in points)         -> <name>.blocks.json
  bookmarks   nested outline + TOC                           -> <name>.bookmarked.pdf, <name>.toc.json
  split       one PDF + Markdown per section                 -> split/<name>/...
searchable, text and layout share one reading pass: OCR runs once per page.
  --page-budget  seconds one page may take before it is given up (default 120, 0 = no limit);
                 that page is recorded as timed out and the file is marked partial
  --read-again   read (OCR) every scanned page again, replacing the hidden text layer it already has. Default: a page whose
                 own text is usable (10 or more words, mostly real words, little junk) keeps it, and only pages
                 without usable text are read. The run says which pages were kept, read and replaced.
  --resume       skip files already done with the same input hash, settings and tool version
  --pages        read only these pages (the rest of each PDF is copied unchanged)
  --workers      OCR workers, 1-16 (default: all cores but one, at most 12, and what free memory allows);
                 pages are read side by side in up to 6 threads. Results do not depend on the number.
Put the folder before the options. Exit code 0 only when every file is complete (resumed files count as complete).`;

export function parseSteps(spec: string | undefined): StepName[] {
  if (!spec) return [...DEFAULT_STEPS];
  const steps = spec.split(',').map(s => s.trim()).filter(Boolean);
  for (const s of steps) if (!(STEP_NAMES as readonly string[]).includes(s)) throw new CliError(`Unknown step "${s}". Steps: ${STEP_NAMES.join(', ')}.`, 2);
  if (!steps.length) throw new CliError('--steps needs at least one step.', 2);
  return [...new Set(steps)] as StepName[];
}

export function settingsFromFlags(flags: Record<string, string | boolean>): PipelineSettings {
  const kind = stringFlag({ flags }, 'kind') ?? 'auto';
  if (!['auto', 'newspaper', 'book', 'paper', 'manual'].includes(kind)) throw new CliError('--kind must be auto, newspaper, book, paper or manual.', 2);
  const pages = stringFlag({ flags }, 'pages');
  const budget = flags['page-budget'] === undefined ? 120 : Number(stringFlag({ flags }, 'page-budget'));
  if (!Number.isFinite(budget) || budget < 0) throw new CliError('--page-budget must be a number of seconds (0 = no limit).', 2);
  return {
    steps: parseSteps(stringFlag({ flags }, 'steps')),
    pages,
    pageList: pages ? parsePageRange(pages) : undefined,
    dpi: flags.dpi === undefined ? undefined : intFlag(flags, 'dpi', 300, 100, 600),
    workers: flags.workers === undefined ? defaultWorkers() : intFlag(flags, 'workers', 2, 1, 16),
    budgetSeconds: budget,
    kind: kind as PipelineSettings['kind'],
    imageEvidence: flags.image !== false,
    ocr: ocrOptionsFromFlags(flags),
    readAgain: flags['read-again'] === true || flags['read-again'] === 'true',
    cache: stringFlag({ flags }, 'cache'),
  };
}

const command: CliCommand = {
  name: 'pipeline',
  booleanFlags: ['resume', 'image', 'read-again'],
  summary: 'Batch pipeline: recover, searchable, text, layout, bookmarks, split on a folder, with provenance and a summary CSV',
  usage: USAGE,

  async run(ctx) {
    const [dir, ...extra] = ctx.args.positionals;
    if (!dir || extra.length) throw new CliError(`Give one folder.\n\n${USAGE}`, 2);
    const out = stringFlag(ctx.args, 'out');
    if (!out) throw new CliError(`pipeline needs --out <dir>.\n\n${USAGE}`, 2);
    if (path.resolve(out) === path.resolve(dir)) throw new CliError('--out must not be the input folder.', 2);
    const settings = settingsFromFlags(ctx.args.flags);
    const resume = ctx.args.flags.resume === true || ctx.args.flags.resume === 'true';
    let names: string[];
    try { names = listPdfs(dir); } catch { throw new CliError(`Cannot read folder "${dir}".`); }
    if (!names.length) throw new CliError(`No PDF files in "${dir}".`);
    fs.mkdirSync(out, { recursive: true });
    if (settings.cache) fs.mkdirSync(settings.cache, { recursive: true });

    const started = Date.now();
    const results: PipelineFileResult[] = new Array(names.length);
    // Two files at once: while one file's pages are being read by the OCR readers, the next file's pages are being prepared (page
    // preparation is single-threaded JavaScript, and a file of 4 pages leaves most cores idle during it). Outputs of a file do not
    // depend on what runs beside it; results keep the order of the names.
    // (each file's readers need about the memory that `defaultWorkers` budgets for them, so two files at once only when twice that is free)
    // Free memory is capped by the process's cgroup (a systemd scope with MemoryMax): os.freemem() alone ignores that cap and a
    // second lane got the run OOM-killed in a 10 GB scope. Per-worker peak measured at about 850 MB (6.8 GB for one 8-worker lane).
    const cap = typeof process.constrainedMemory === 'function' ? process.constrainedMemory() : 0;
    const available = cap > 0 && cap < os.totalmem() ? Math.min(os.freemem(), cap) : os.freemem();
    const lanes = names.length > 1 && settings.workers >= 4 && available >= 2 * settings.workers * 900 * 1024 * 1024 ? 2 : 1;
    let nextFile = 0;
    const lane = async () => {
      while (nextFile < names.length) {
        const i = nextFile++;
        const name = names[i];
        ctx.note(`[${i + 1}/${names.length}] ${name}`);
        // Without --resume a file is always redone (its folder is cleared first); with it, done files are skipped.
        const r = await processFile(ctx, path.join(dir, name), out, settings, resume);
        ctx.note(`  ${name}: ${r.status}${r.error ? `: ${r.error}` : ''}${r.status === 'ok' && r.pagesRead ? ` (${r.pagesRead} page(s), ${(r.ms / 1000 / Math.max(1, r.pagesRead)).toFixed(1)} s/page while sharing the machine with ${lanes - 1} other file(s))` : ''}`);
        results[i] = r;
      }
    };
    await Promise.all(Array.from({ length: lanes }, lane));
    const bad = results.filter(r => r.status === 'error' || r.status === 'partial');
    // Files overlap, so the speed is the whole run's wall time over the pages it read (not the sum of each file's own time).
    const sums = secondsPerPage(results);
    const wallSeconds = round((Date.now() - started) / 1000, 1);
    const spp = { pages: sums.pages, seconds: wallSeconds, secondsPerPage: sums.pages ? round(wallSeconds / sums.pages, 2) : 0 };

    writeFileMkdir(path.join(out, 'summary.csv'), toCsv(SUMMARY_HEADER, results.map(summaryRow)));
    writeFileMkdir(path.join(out, 'timing.csv'), toCsv(['file', 'page', 'source', 'seconds', 'words'], results.flatMap(r => r.timings.map(t => [r.file, t.page, t.source, round(t.ms / 1000, 2), t.words]))));
    const files: FileResult[] = results.map(r => ({
      input: r.input, sha256: r.sha256, status: r.status === 'error' || r.status === 'partial' ? 'error' : 'ok', outputs: r.outputs.map(o => path.join(out, o.file)), ms: r.ms,
      error: r.error ?? (r.status === 'partial' ? `partial: ${r.notes.join('; ')}` : undefined),
      stats: { status: r.status, pages: r.pageCount, pagesRead: r.pagesRead, pagesOcr: r.pagesOcr, pagesKept: r.pagesTextLayer, pagesReplaced: r.pagesReplaced, pagesTimedOut: r.pagesTimedOut, words: r.words, blocks: r.blocks, recovered: String(r.recovered), readSeconds: round(r.readMs / 1000, 1) },
    }));
    const log: RunLog & { settingsHash: string; settings: Record<string, unknown>; secondsPerPage: number; pagesRead: number; resumed: number } = {
      tool: 'pdfmanager', toolVersion: toolVersion(), command: 'pipeline', args: process.argv.slice(2), startedAt: new Date(started).toISOString(),
      totalMs: Date.now() - started, files, errors: [], exitCode: bad.length ? 1 : 0,
      settingsHash: settingsHash(settingsForProvenance(settings)), settings: settingsForProvenance(settings),
      secondsPerPage: spp.secondsPerPage, pagesRead: spp.pages, resumed: results.filter(r => r.status === 'skipped').length,
    };
    writeRunLog(path.join(out, 'run-log.json'), log);
    ctx.out(`${results.length - bad.length} of ${results.length} file(s) complete, ${results.filter(r => r.status === 'skipped').length} resumed; ${spp.pages} page(s) read in ${spp.seconds} s = ${spp.secondsPerPage} s/page\n`);
    for (const r of results) {
      const layers = r.notes.find(n => n.startsWith('text layers: '));
      if (layers) ctx.out(`  ${r.file}: ${layers.slice('text layers: '.length)}\n`);
    }
    for (const r of bad) ctx.out(`  ${r.status}: ${r.file}: ${r.error ?? r.notes.join('; ')}\n`);
    return log.exitCode;
  },
};

export default command;
