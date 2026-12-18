import fs from 'node:fs';
import path from 'node:path';
import { intFlag, stringFlag } from '../lib/args';
import { CliError, type CliCommand } from '../lib/types';
import { defaultWorkers, listPdfs } from '../batch/common';
import { runArchive, type ArchiveSettings } from '../batch/archive';
import { ocrOptionsFromFlags } from './ocr';

const USAGE = `pdfmanager archive <dir> --out <dir> [--merge [--name archive]] [--split-every N] [--ocr missing|all|off]
                   [--max-ocr-pages N] [--no-recover] [--workers N] [--page-budget 120]

Normalises every PDF in <dir> (sorted by name) into a searchable archive with an
exact manifest. Each file is recovered if cut off, gets an OCR text layer on the
pages that have no text, and is rewritten with plain metadata and no dates.
  --merge         one merged PDF (default name "archive") with a bookmark per source file
  --split-every N cut every output into parts of at most N pages
  --ocr           missing (default): OCR pages with no text at all | all: also replace hidden layers | off
  --max-ocr-pages OCR at most N pages per file (the rest are kept as they are); 0 = all (default)
Writes <out>/pdf/*.pdf and, beside them:
  manifest.csv   one row per output PDF: sources, pages expected / read back from disk, pages with text, bytes, SHA-256
  pages.csv      one row per input page: where it went (output file and page) and where its text came from
  inputs.csv     one row per input file: SHA-256, pages in / out, recovered, error
  manifest.json  the same plus totals and the check (pages add up, every output opens)
The outputs are read back from disk and checked; exit code 0 only when every input
was archived and the page counts add up exactly.`;

const command: CliCommand = {
  name: 'archive',
  booleanFlags: ['merge', 'recover'],
  summary: 'Merge, split and normalise mixed PDFs into searchable archives with an exact manifest',
  usage: USAGE,
  async run(ctx) {
    const [dir, ...extra] = ctx.args.positionals;
    const out = stringFlag(ctx.args, 'out');
    if (!dir || extra.length || !out) throw new CliError(`Give one folder and --out <dir>.\n\n${USAGE}`, 2);
    if (path.resolve(out) === path.resolve(dir)) throw new CliError('--out must not be the input folder.', 2);
    const flags = ctx.args.flags;
    const ocr = stringFlag(ctx.args, 'ocr') ?? 'missing';
    if (!['missing', 'all', 'off'].includes(ocr)) throw new CliError('--ocr must be missing, all or off.', 2);
    const budget = flags['page-budget'] === undefined ? 120 : Number(stringFlag(ctx.args, 'page-budget'));
    if (!Number.isFinite(budget) || budget < 0) throw new CliError('--page-budget must be a number of seconds.', 2);
    const settings: ArchiveSettings = {
      ocr: ocr as ArchiveSettings['ocr'],
      recover: flags.recover !== false,
      merge: flags.merge !== undefined && flags.merge !== false,
      mergeName: stringFlag(ctx.args, 'name') ?? 'archive',
      splitEvery: flags['split-every'] === undefined ? 0 : intFlag(flags, 'split-every', 0, 1, 100000),
      workers: flags.workers === undefined ? defaultWorkers() : intFlag(flags, 'workers', 2, 1, 16),
      budgetSeconds: budget,
      ocrOptions: ocrOptionsFromFlags(flags),
      maxOcrPages: flags['max-ocr-pages'] === undefined ? 0 : intFlag(flags, 'max-ocr-pages', 0, 0, 100000),
    };
    let names: string[];
    try { names = listPdfs(dir); } catch { throw new CliError(`Cannot read folder "${dir}".`); }
    if (!names.length) throw new CliError(`No PDF files in "${dir}".`);
    fs.mkdirSync(out, { recursive: true });
    const run = await runArchive(ctx, dir, out, settings, names);
    ctx.out(run.summaryLine + '\n');
    for (const f of run.failures) ctx.out(`  problem: ${f}\n`);
    return run.exitCode;
  },
};

export default command;
