import { withHeadingEnv } from '../lib/headingEnv';
import path from 'node:path';
import { buildToc } from '../../src/engine/outline/toc';
import { renderIndexViewer } from '../../src/engine/viewer/html';
import { buildIndexModel } from '../../src/engine/viewer/model';
import { stringFlag } from '../lib/args';
import { CliError, type CliCommand, type CommandContext, type FileRunOptions } from '../lib/types';
import { asFileResult, COMMON_FLAGS_HELP, loadStructure, requireOne, resolveOut, writeOut } from './wp4-common';

const USAGE = `pdfmanager index-viewer <pdf> --out <dir|file.html> [--pdf-name name.pdf] [--pages 1-40] [--dpi N] [--workers 2] [--ocr auto|all] [--cache dir]

Writes one self-contained HTML file (no network, no external files) with an
instant filter over the document's headings, index entries and text lines, a page
jump link on every entry (#p12 anchors that always exist), and each page's text.
Also writes <name>.index.json with the same entries for scripts.
  --out       a folder (writes <name>.index.html and <name>.index.json) or an .html path
  --pdf-name  file name of the PDF beside the viewer; adds "open in PDF" links (page=N)
${COMMON_FLAGS_HELP}`;

async function work(ctx: CommandContext, input: string, flags: FileRunOptions['flags'], out: string) {
  const loaded = await loadStructure(ctx, input, flags);
  const toc = buildToc(loaded.structure.pages, withHeadingEnv(undefined) ? { headings: withHeadingEnv(undefined) } : {});
  const pdfName = stringFlag({ flags }, 'pdf-name');
  const model = buildIndexModel(loaded.structure.pages, toc.toc, toc.printed, { title: loaded.baseName, pageCount: loaded.structure.pageCount, pdfName });
  const htmlPath = out.toLowerCase().endsWith('.html') ? out : resolveOut(out, loaded.baseName + '.index', '.html')!;
  writeOut(htmlPath, renderIndexViewer(model));
  const jsonPath = htmlPath.replace(/\.html$/i, '.json');
  writeOut(jsonPath, JSON.stringify({ file: path.basename(input), sha256: loaded.sha256, pageCount: model.pageCount, entries: model.entries }, null, 2) + '\n');
  ctx.note(`wrote ${htmlPath} (${model.entries.length} entries)`);
  return { sha256: loaded.sha256, outputs: [htmlPath, jsonPath], entries: model.entries.length };
}

const command: CliCommand = {
  name: 'index-viewer',
  summary: 'Write a self-contained HTML index viewer with instant filter and page links',
  usage: USAGE,
  outputExtension: '.index.html',
  async run(ctx) {
    const input = requireOne(ctx, USAGE);
    const out = stringFlag(ctx.args, 'out');
    if (!out) throw new CliError(`index-viewer needs --out <dir|file.html>.\n\n${USAGE}`, 2);
    await work(ctx, input, ctx.args.flags, out);
    return 0;
  },
  async runFile(ctx, input, options) {
    return asFileResult(input, async () => {
      const r = await work(ctx, input, options.flags, options.outPath!);
      return { sha256: r.sha256, outputs: r.outputs, stats: { entries: r.entries } };
    });
  },
};

export default command;
