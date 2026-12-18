import { withHeadingEnv } from '../lib/headingEnv';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import type { FlowBlock, FlowDoc } from '../../src/engine/docx/flow';
import { flowToMarkdown } from '../../src/engine/docx/markdown';
import { buildToc } from '../../src/engine/outline/toc';
import { checkCoverage, planSections, slugify, type Section } from '../../src/engine/split/sections';
import { loadSource, writeSectionPdf } from '../../src/engine/split/writer';
import { stringFlag } from '../lib/args';
import { CliError, type CliCommand, type CommandContext, type FileRunOptions } from '../lib/types';
import { asFileResult, buildFlowFor, COMMON_FLAGS_HELP, loadStructure, requireOne, writeOut } from './wp4-common';

const USAGE = `pdfmanager split <pdf> --out <dir> [--format pdf|md|both] [--level 1-3] [--pages 1-40] [--dpi N] [--workers 2] [--ocr auto|all] [--cache dir]

Splits a PDF into one file per section (chapter, appendix, index...), found from
the detected headings. Section page ranges never overlap and add up to every
page of the document: pages before the first heading become a "Front matter"
section, so no page is left out. Writes <out>/<name>/NN-title.pdf and/or .md
(Markdown files start with a metadata header), plus <out>/<name>/index.json
(sections, page ranges, printed page numbers, coverage check, nested TOC).
  --format  pdf, md or both (default both)
  --level   deepest heading level that starts a section (default: 1, deeper while the split is too coarse)
${COMMON_FLAGS_HELP}`;

function blocksIn(flow: FlowDoc, s: Section): FlowDoc {
  const blocks = flow.blocks.filter((b: FlowBlock) => b.page >= s.startPage && b.page <= s.endPage);
  const used = new Set<number>();
  for (const b of blocks) if (b.kind === 'paragraph' || b.kind === 'quote' || b.kind === 'caption' || b.kind === 'heading') for (const r of b.runs) if (r.noteId !== undefined) used.add(r.noteId);
  return { blocks, footnotes: flow.footnotes.filter(f => used.has(f.id)) };
}

async function work(ctx: CommandContext, input: string, flags: FileRunOptions['flags'], outDir: string) {
  const format = stringFlag({ flags }, 'format') ?? 'both';
  if (!['pdf', 'md', 'both'].includes(format)) throw new CliError('--format must be pdf, md or both.', 2);
  const levelFlag = stringFlag({ flags }, 'level');
  if (levelFlag !== undefined && !['1', '2', '3'].includes(levelFlag)) throw new CliError('--level must be 1, 2 or 3.', 2);
  const loaded = await loadStructure(ctx, input, flags);
  if (stringFlag({ flags }, 'pages')) ctx.note('note: --pages limits what is read; sections only cover those pages.');
  const toc = buildToc(loaded.structure.pages, withHeadingEnv(undefined) ? { headings: withHeadingEnv(undefined) } : {});
  const pageCount = loaded.structure.pageCount;
  const sections = planSections(toc.toc, pageCount, { level: levelFlag ? Number(levelFlag) : undefined, printed: toc.printed });
  const dir = path.join(outDir, loaded.baseName);
  const source = format !== 'md' ? await loadSource(loaded.bytes) : undefined;
  const flow = format !== 'pdf' ? (await buildFlowFor(ctx, loaded)).flow : undefined;
  const outputs: string[] = [];
  const entries = [];
  for (const s of sections) {
    const stem = `${String(s.index).padStart(2, '0')}-${slugify(s.title)}`;
    const files: { pdf?: string; md?: string } = {};
    if (source) { files.pdf = `${stem}.pdf`; outputs.push(writeOut(path.join(dir, files.pdf), await writeSectionPdf(source as PDFDocument, s))); }
    if (flow) {
      files.md = `${stem}.md`;
      const header = ['---', `title: ${JSON.stringify(s.title)}`, `section: ${s.index}`, `source: ${JSON.stringify(path.basename(input))}`, `pages: ${s.startPage}-${s.endPage}`, ...(s.printedStart ? [`printed_pages: ${JSON.stringify(s.printedStart + (s.printedEnd && s.printedEnd !== s.printedStart ? '-' + s.printedEnd : ''))}`] : []), '---', ''].join('\n');
      const sub = blocksIn(flow, s);
      outputs.push(writeOut(path.join(dir, files.md), header + flowToMarkdown(sub, { imageDir: 'images' })));
      for (const b of sub.blocks) if ((b.kind === 'image' || b.kind === 'equation') && b.image) writeOut(path.join(dir, 'images', b.image.name), b.image.png);
    }
    entries.push({ index: s.index, title: s.title, level: s.level, startPage: s.startPage, endPage: s.endPage, pageCount: s.pageCount, printedStart: s.printedStart ?? null, printedEnd: s.printedEnd ?? null, contains: s.contains, files });
  }
  const coverage = checkCoverage(sections, pageCount);
  const indexPath = writeOut(path.join(dir, 'index.json'), JSON.stringify({
    file: path.basename(input), sha256: loaded.sha256, pageCount, sectionCount: sections.length, coverage, sections: entries, toc: toc.toc,
  }, null, 2) + '\n');
  outputs.push(indexPath);
  ctx.note(`wrote ${sections.length} section(s) to ${dir}; coverage ${coverage.ok ? 'ok' : 'NOT ok'}`);
  return { sha256: loaded.sha256, outputs, sections: sections.length, coverageOk: coverage.ok };
}

const command: CliCommand = {
  name: 'split',
  summary: 'Split a PDF into per-section PDF and Markdown files with an index JSON',
  usage: USAGE,
  outputExtension: '',
  async run(ctx) {
    const input = requireOne(ctx, USAGE);
    const out = stringFlag(ctx.args, 'out');
    if (!out) throw new CliError(`split needs --out <dir>.\n\n${USAGE}`, 2);
    const r = await work(ctx, input, ctx.args.flags, out);
    return r.coverageOk ? 0 : 1;
  },
  async runFile(ctx, input, options) {
    return asFileResult(input, async () => {
      const r = await work(ctx, input, options.flags, path.dirname(options.outPath!));
      return { sha256: r.sha256, outputs: r.outputs, stats: { sections: r.sections, coverageOk: String(r.coverageOk) } };
    });
  },
};

export default command;
