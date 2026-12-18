import fs from 'node:fs';
import path from 'node:path';
import { toReflowPages } from '../../src/engine/layout/run';
import { PdfOpenError } from '../../src/engine/platform/types';
import { buildReflow } from '../../src/engine/reflow/build';
import { renderHtml, renderMarkdown, renderText } from '../../src/engine/reflow/render';
import type { ReflowDocument } from '../../src/engine/reflow/model';
import { countLineEndHyphens, measureOov } from '../../src/engine/textclean/hyphen';
import { stringFlag } from '../lib/args';
import { readInput } from '../lib/files';
import { sha256Hex } from '../lib/runlog';
import { CliError, type CliCommand, type CommandContext, type FileResult, type FileRunOptions } from '../lib/types';
import { runPipelineFromFlags } from './layout';

const USAGE = `pdfmanager reflow <pdf> [--format md|html|txt] [--kind auto|newspaper|book|paper|manual] [--pages 1-9] [--ocr auto|force|off] [--page-markers] [--no-ads] [--no-clean] [--steps|--no-steps] [--report file.json] [--out file]

Reflows the document into one reading stream: columns in order, running
heads/feet and page numbers dropped, paragraphs joined across columns and
pages, end-of-line hyphens repaired, ligatures and long s normalised.
Newspapers: articles column by column; ads and classifieds are collected at
the end of each page. Manuals (--kind manual, or guessed): numbered steps keep
their order and nesting (verbatim markers), WARNING/CAUTION/NOTE become
call-outs ("> **WARNING:** ..." in Markdown).
  --format       md (default), html or txt
  --kind         document kind (default: guessed)
  --ocr          auto (default): scans are read by OCR from the page image, a hidden text layer is ignored | force | off
  --page-markers write "<!-- page N -->" between pages
  --figure-markers write a placeholder where a picture was
  --no-ads       leave ads and classifieds out
  --no-clean     skip the dictionary-checked OCR repairs and curly quotes
  --report       also write JSON numbers: OOV rate before/after clean-up, hyphens joined, running heads dropped, steps found
  --out          write to a file instead of stdout
Put the PDF path before the options.`;

export interface ReflowRun {
  doc: ReflowDocument;
  rawText: string;
  kind: string;
  textSource: 'ocr' | 'textLayer';
  pageCount: number;
  pagesRead: number;
}

export async function reflowFromFlags(ctx: CommandContext, input: string, flags: FileRunOptions['flags'], overrides: { curlyQuotes?: boolean } = {}): Promise<ReflowRun> {
  const { result } = await runPipelineFromFlags(ctx, input, flags);
  const pages = toReflowPages(result.pages);
  const doc = buildReflow(pages, {
    kind: result.kind,
    keepAds: flags.ads !== false,
    repairOcr: flags.clean !== false,
    curlyQuotes: overrides.curlyQuotes ?? flags.clean !== false,
    steps: flags.steps === undefined ? undefined : flags.steps !== false,
  });
  // baseline for the OOV measure: the raw text of the words in reading order, one line per laid-out line
  const rawText = result.pages
    .map(p => p.layout.blocks.filter(b => b.type !== 'figure').map(b => b.lines.map(l => l.text).join('\n')).join('\n'))
    .join('\n');
  return { doc, rawText, kind: result.kind, textSource: result.ocrPages ? 'ocr' : 'textLayer', pageCount: result.pageCount, pagesRead: result.pages.length };
}

function render(run: ReflowRun, flags: FileRunOptions['flags'], file: string): string {
  const format = stringFlag({ flags }, 'format') ?? 'md';
  const options = { pageMarkers: flags['page-markers'] === true, figureMarkers: flags['figure-markers'] === true, title: file };
  if (format === 'md') return renderMarkdown(run.doc, options);
  if (format === 'html') return renderHtml(run.doc, options);
  if (format === 'txt') return renderText(run.doc, options);
  throw new CliError('--format must be md, html or txt.', 2);
}

export function reportFor(run: ReflowRun, cleaned: string, file: string) {
  const before = measureOov(run.rawText);
  const after = measureOov(cleaned);
  const r = (n: number) => Math.round(n * 10000) / 10000;
  return {
    file,
    kind: run.kind,
    textSource: run.textSource,
    pagesRead: run.pagesRead,
    oov: { before: { tokens: before.tokens, oov: before.oov, rate: r(before.rate), rateIgnoringCapitalised: r(before.rateLower) }, after: { tokens: after.tokens, oov: after.oov, rate: r(after.rate), rateIgnoringCapitalised: r(after.rateLower) } },
    lineEndHyphensBefore: countLineEndHyphens(run.rawText),
    strayHyphenJoinsAfter: (cleaned.match(/[a-z]- [a-z]/g) ?? []).length,
    ...run.doc.stats,
  };
}

function writeFile(text: string, outPath: string, ctx: CommandContext) {
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(outPath, text);
  ctx.note(`wrote ${outPath}`);
}

const command: CliCommand = {
  name: 'reflow',
  booleanFlags: ['page-markers', 'figure-markers', 'ads', 'clean', 'steps'],
  summary: 'Reflow into one reading stream: Markdown, HTML or text',
  usage: USAGE,
  outputExtension: '.md',

  async run(ctx) {
    const [input, ...extra] = ctx.args.positionals;
    if (!input || extra.length) throw new CliError(`Give exactly one PDF.\n\n${USAGE}`, 2);
    const flags = ctx.args.flags;
    const run = await reflowFromFlags(ctx, input, flags);
    const text = render(run, flags, path.basename(input));
    const report = stringFlag(ctx.args, 'report');
    if (report) writeFile(JSON.stringify(reportFor(run, renderText(run.doc), path.basename(input)), null, 2) + '\n', report, ctx);
    const out = stringFlag(ctx.args, 'out');
    if (out) writeFile(text, out, ctx); else ctx.out(text);
    return 0;
  },

  async runFile(ctx, input, options): Promise<FileResult> {
    const started = Date.now();
    const out: FileResult = { input, sha256: '', status: 'ok', outputs: [], ms: 0 };
    try {
      const run = await reflowFromFlags(ctx, input, options.flags);
      out.sha256 = sha256Hex(readInput(input));
      const text = render(run, options.flags, path.basename(input));
      if (options.outPath) { writeFile(text, options.outPath, ctx); out.outputs.push(options.outPath); }
      out.stats = { pages: run.pagesRead, elements: run.doc.elements.length, kind: run.kind };
    } catch (error) {
      out.status = 'error';
      out.error = error instanceof CliError || error instanceof PdfOpenError ? error.message : `Unexpected problem: ${(error as Error).message}`;
    }
    out.ms = Date.now() - started;
    return out;
  },
};

export default command;
