import fs from 'node:fs';
import path from 'node:path';
import { recoverPdf } from '../../src/engine/recover';
import { stringFlag } from '../lib/args';
import { readInput } from '../lib/files';
import { sha256Hex } from '../lib/runlog';
import { CliError, type CliCommand, type FileResult, type FileRunOptions } from '../lib/types';

const USAGE = `pdfmanager recover <pdf> --out <file.pdf> [--json]

Rebuilds a cut-off or damaged PDF (no trailer / cross-reference table) and keeps
every page that is complete: its content, images, fonts and resources all
present, every stream whole. Pages cut in the middle are dropped. Exit code 0
when at least one page was kept, 1 when none could be saved. The input is not
modified.
  --out    output PDF (required)
  --json   print the counts as JSON (default: one summary line)`;

async function recover(input: string, outPath: string) {
  const bytes = readInput(input);
  const r = await recoverPdf(bytes);
  if (r.bytes) {
    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    fs.writeFileSync(outPath, r.bytes);
  }
  return { r, sha256: sha256Hex(bytes), bytesIn: bytes.length };
}

const command: CliCommand = {
  name: 'recover',
  booleanFlags: ['json'],
  summary: 'Salvage the complete pages of a cut-off or damaged PDF',
  usage: USAGE,
  outputExtension: '.pdf',

  async run(ctx) {
    const [input, ...extra] = ctx.args.positionals;
    const out = stringFlag(ctx.args, 'out');
    if (!input || extra.length || !out) throw new CliError(`Give one PDF and --out <file.pdf>.\n\n${USAGE}`, 2);
    if (path.resolve(out) === path.resolve(input)) throw new CliError('--out must not be the input file.', 2);
    const { r, bytesIn } = await recover(input, out);
    const summary = { file: path.basename(input), bytesIn, bytesOut: r.bytes?.length ?? 0, pagesFound: r.pagesFound, pagesRecovered: r.pagesRecovered, pagesRebuilt: r.pagesRebuilt, pagesDropped: r.dropped.length, objectsParsed: r.objectsParsed, dropped: r.dropped, notes: r.notes };
    ctx.out(ctx.args.flags.json === true
      ? JSON.stringify(summary, null, 2) + '\n'
      : `${summary.file}: ${r.pagesRecovered} of ${r.pagesFound} page(s) recovered${r.pagesRebuilt ? `, ${r.pagesRebuilt} rebuilt from page images` : ''}${r.dropped.length ? ` (${r.dropped.length} cut off: ${r.dropped.slice(0, 3).map(d => `#${d.index} ${d.reason}`).join('; ')}${r.dropped.length > 3 ? '; ...' : ''})` : ''}${r.notes.length ? ` [${r.notes.join('; ')}]` : ''}\n`);
    if (!r.bytes) throw new CliError(`No complete page could be saved from "${input}".`);
    return 0;
  },

  async runFile(_ctx, input, options: FileRunOptions): Promise<FileResult> {
    const started = Date.now();
    const res: FileResult = { input, sha256: '', status: 'ok', outputs: [], ms: 0 };
    try {
      if (!options.outPath) throw new CliError('recover needs an output path.', 2);
      const { r, sha256 } = await recover(input, options.outPath);
      res.sha256 = sha256;
      res.stats = { pagesFound: r.pagesFound, pagesRecovered: r.pagesRecovered, pagesRebuilt: r.pagesRebuilt, pagesDropped: r.dropped.length };
      if (!r.bytes) throw new CliError('No complete page could be saved.');
      res.outputs.push(options.outPath);
    } catch (e) {
      res.status = 'error';
      res.error = e instanceof CliError ? e.message : `Unexpected problem: ${(e as Error).message}`;
    }
    res.ms = Date.now() - started;
    return res;
  },
};

export default command;
