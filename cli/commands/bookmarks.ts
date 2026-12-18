import { withHeadingEnv } from '../lib/headingEnv';
import path from 'node:path';
import { writeBookmarks } from '../../src/engine/outline/bookmarks';
import { buildToc, flattenToc } from '../../src/engine/outline/toc';
import { stringFlag } from '../lib/args';
import { CliError, type CliCommand, type CommandContext, type FileRunOptions } from '../lib/types';
import { asFileResult, COMMON_FLAGS_HELP, loadStructure, requireOne, resolveOut, writeOut } from './wp4-common';

const USAGE = `pdfmanager bookmarks <pdf> --out <dir|file.pdf> [--max-level 3] [--pages 1-40] [--dpi N] [--workers 2] [--ocr auto|all] [--cache dir]

Finds chapter and section headings and writes a copy of the PDF with a nested
bookmark outline (each bookmark opens the exact page), plus a table of contents
as JSON. The input file is never changed. Scans are read by OCR; the hidden text
layer of scans is ignored.
  --out        a folder (writes <name>.bookmarked.pdf and <name>.toc.json) or a .pdf path
  --max-level  deepest heading level kept, 1-3 (default 3)
  --stack-cover        opt in: stack a cover title across junk lines (off by default)
  --reconcile-repeated opt in: repair a badly read display heading from its well-read twin (off by default)
${COMMON_FLAGS_HELP}
Without --out the table of contents JSON is printed.`;

export interface BookmarksOutput { pdf: string; toc: string; entries: number; fallback: boolean; sha256: string }

async function work(ctx: CommandContext, input: string, flags: FileRunOptions['flags'], out?: string): Promise<BookmarksOutput | undefined> {
  const maxLevel = Number(stringFlag({ flags }, 'max-level') ?? 3);
  if (![1, 2, 3].includes(maxLevel)) throw new CliError('--max-level must be 1, 2 or 3.', 2);
  const loaded = await loadStructure(ctx, input, flags, { fullOcr: true });
  const result = buildToc(loaded.structure.pages, { maxLevel, headings: withHeadingEnv({ stackAcrossJunk: flags['stack-cover'] === true, reconcileRepeated: flags['reconcile-repeated'] === true }) });
  const tocJson = JSON.stringify({
    file: path.basename(input), sha256: loaded.sha256, pageCount: loaded.structure.pageCount,
    headingSource: 'heuristic', fallbackTitleOnly: result.fallback,
    printedPages: result.printed.map((p, i) => ({ page: loaded.structure.pages[i].pageNumber, printed: p ?? null })),
    entries: result.toc,
  }, null, 2) + '\n';
  if (!out) { ctx.out(tocJson); return undefined; }
  const pdfPath = out.toLowerCase().endsWith('.pdf') ? out : resolveOut(out, loaded.baseName + '.bookmarked', '.pdf')!;
  const tocPath = pdfPath.replace(/(\.bookmarked)?\.pdf$/i, '') + '.toc.json';
  const written = await writeBookmarks(loaded.bytes, result.toc);
  writeOut(pdfPath, written.bytes);
  writeOut(tocPath, tocJson);
  ctx.note(`wrote ${pdfPath} (${written.count} bookmarks) and ${tocPath}`);
  return { pdf: pdfPath, toc: tocPath, entries: flattenToc(result.toc).length, fallback: result.fallback, sha256: loaded.sha256 };
}

const command: CliCommand = {
  name: 'bookmarks',
  summary: 'Add a nested bookmark outline from detected chapters, plus a TOC JSON',
  usage: USAGE,
  outputExtension: '.bookmarked.pdf',
  booleanFlags: ['stack-cover', 'reconcile-repeated'],
  async run(ctx) {
    const input = requireOne(ctx, USAGE);
    await work(ctx, input, ctx.args.flags, stringFlag(ctx.args, 'out'));
    return 0;
  },
  async runFile(ctx, input, options) {
    return asFileResult(input, async () => {
      const r = await work(ctx, input, options.flags, options.outPath);
      return { sha256: r?.sha256 ?? '', outputs: r ? [r.pdf, r.toc] : [], stats: r ? { bookmarks: r.entries, fallbackTitleOnly: String(r.fallback) } : undefined };
    });
  },
};

export default command;
