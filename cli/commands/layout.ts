import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openAndLayout } from '../../src/engine/layout/run';
import type { PageKind } from '../../src/engine/layout/page';
import { buildManifest } from '../../src/engine/reflow/render';
import { PdfOpenError } from '../../src/engine/platform/types';
import { intFlag, parsePageRange, stringFlag } from '../lib/args';
import { readInput } from '../lib/files';
import { sha256Hex } from '../lib/runlog';
import { CliError, type CliCommand, type CommandContext, type FileResult, type FileRunOptions } from '../lib/types';

const USAGE = `pdfmanager layout <pdf> [--pages 1-3] [--kind auto|newspaper|book|paper|manual] [--ocr auto|force|off] [--dpi 300] [--workers 2] [--blocks image|words] [--no-image] [--out file.json]

Finds the layout of each page and writes the block manifest as JSON: every
block (masthead, headline, body, ad, table, figure, caption, footnote, header,
footer, pageNumber, classified, callout) with its box in page points (origin
top-left), reading index and text.
  --pages    pages to read, e.g. 1-3,5 (default: all)
  --kind     document kind; only changes a few thresholds (default: guessed)
  --ocr      auto (default): scans and text-less pages are read by OCR from the page image
             (a scan's hidden text layer is ignored) | force: OCR every page | off: use the text layer as is
  --dpi      OCR resolution (default 300)
  --workers  OCR workers (default 2)
  --column-grid  newspapers: join each printed column's running text by the detected column grid (off by default: built on one page, not yet checked on others)
  --blocks   newspapers: image (default) cuts broadsheet pages into blocks from the page picture (column rules, gutters, headline type, boxed ads) and reads each block; words cuts them from the OCR words only
  --no-image skip the page render used for rules, frames and pictures
  --out      write the JSON to a file instead of stdout
Put the PDF path before the options.`;

export function readKind(flags: FileRunOptions['flags']): PageKind {
  const v = stringFlag({ flags }, 'kind') ?? 'auto';
  if (!['auto', 'newspaper', 'book', 'paper', 'manual'].includes(v)) throw new CliError('--kind must be auto, newspaper, book, paper or manual.', 2);
  return v as PageKind;
}

export function readOcr(flags: FileRunOptions['flags']): 'auto' | 'force' | 'off' {
  const v = stringFlag({ flags }, 'ocr') ?? 'auto';
  if (v !== 'auto' && v !== 'force' && v !== 'off') throw new CliError('--ocr must be auto, force or off.', 2);
  return v;
}

/** Shared flag handling for the WP2 commands. */
export async function runPipelineFromFlags(ctx: CommandContext, input: string, flags: FileRunOptions['flags'], extra: { imageBlocks?: boolean } = {}) {
  const bytes = readInput(input);
  const pagesFlag = stringFlag({ flags }, 'pages');
  const pages = pagesFlag ? parsePageRange(pagesFlag) : undefined;
  const result = await openAndLayout(ctx.platform, bytes, {
    pages,
    kind: readKind(flags),
    ocr: readOcr(flags),
    dpi: intFlag(flags, 'dpi', 300, 72, 600),
    psm: flags.psm === undefined ? undefined : intFlag(flags, 'psm', 3, 0, 13),
    workers: intFlag(flags, 'workers', 2, 1, 4),
    cores: os.availableParallelism(),
    imageEvidence: flags.image !== false,
    columnGrid: flags['column-grid'] === true,
    imageBlocks: extra.imageBlocks === true && (stringFlag({ flags }, 'blocks') ?? 'image') !== 'words',
    note: m => ctx.note(m),
  });
  if (pages && result.pages.length === 0) throw new CliError(`"${input}" has ${result.pageCount} page(s); --pages ${pagesFlag} selects none of them.`, 2);
  return { result, sha256: sha256Hex(bytes) };
}

function write(text: string, outPath: string | undefined, ctx: CommandContext) {
  if (outPath) {
    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    fs.writeFileSync(outPath, text);
    ctx.note(`wrote ${outPath}`);
  } else ctx.out(text);
}

async function manifestFor(ctx: CommandContext, input: string, flags: FileRunOptions['flags']) {
  const { result, sha256 } = await runPipelineFromFlags(ctx, input, flags, { imageBlocks: true });
  const manifest = buildManifest(path.basename(input), result.pageCount, result.pages.map(p => ({
    pageNumber: p.analysis.pageNumber, width: p.analysis.width, height: p.analysis.height, bodyHeight: p.layout.bodyHeight, blocks: p.layout.blocks,
  })));
  return { text: JSON.stringify({ ...manifest, sha256, kind: result.kind, textSource: result.ocrPages ? 'ocr' : 'textLayer' }, null, 2) + '\n', result };
}

const command: CliCommand = {
  name: 'layout',
  booleanFlags: ['image', 'column-grid'],
  summary: 'Page layout: typed blocks with reading order as a JSON manifest',
  usage: USAGE,
  outputExtension: '.json',

  async run(ctx) {
    const [input, ...extra] = ctx.args.positionals;
    if (!input || extra.length) throw new CliError(`Give exactly one PDF.\n\n${USAGE}`, 2);
    const { text } = await manifestFor(ctx, input, ctx.args.flags);
    write(text, stringFlag(ctx.args, 'out'), ctx);
    return 0;
  },

  async runFile(ctx, input, options): Promise<FileResult> {
    const started = Date.now();
    const out: FileResult = { input, sha256: '', status: 'ok', outputs: [], ms: 0 };
    try {
      const { text, result } = await manifestFor(ctx, input, options.flags);
      out.sha256 = sha256Hex(readInput(input));
      if (options.outPath) { write(text, options.outPath, ctx); out.outputs.push(options.outPath); }
      out.stats = { pages: result.pages.length, blocks: result.pages.reduce((s, p) => s + p.layout.blocks.length, 0), kind: result.kind };
    } catch (error) {
      out.status = 'error';
      out.error = error instanceof CliError || error instanceof PdfOpenError ? error.message : `Unexpected problem: ${(error as Error).message}`;
    }
    out.ms = Date.now() - started;
    return out;
  },
};

export default command;
