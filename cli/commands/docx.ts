import path from 'node:path';
import { flowToMarkdown } from '../../src/engine/docx/markdown';
import { writeDocx } from '../../src/engine/docx/writer';
import { stringFlag } from '../lib/args';
import { type CliCommand, type CommandContext, type FileRunOptions } from '../lib/types';
import { asFileResult, buildFlowFor, COMMON_FLAGS_HELP, loadStructure, requireOne, resolveOut, writeOut } from './wp4-common';

const USAGE = `pdfmanager docx <pdf> --out <dir|file.docx> [--pages 1-20] [--dpi N] [--workers 2] [--ocr auto|all] [--cache dir] [--repair-units] [--bracket-script-space]

Rebuilds a PDF as an editable Word file: headings, paragraphs, italics and bold
(born-digital text), block quotes, footnotes, tables, pictures. Technical papers:
Greek letters, sub/superscripts and operators stay as Unicode text; an equation
that cannot be read cleanly is cropped as a picture with a placeholder number
([Equation 3]). Also writes a Markdown copy (LaTeX for readable equations), the
cropped pictures, and a small report JSON. Scans are read by OCR (the hidden
text layer of a scan is ignored); born-digital pages use their own text.
  --repair-units  scans only (off by default): write dropped unit exponents back (0.008 m3/s -> m³/s). A guess about OCR mistakes.
  --bracket-script-space  equations (off by default): a space after a bracket with a superscript (]⁻¹ P). Unproven outside one file.
  --out  a folder (writes <name>.docx, <name>.md, <name>.images/, <name>.docx.json) or a .docx path
${COMMON_FLAGS_HELP}`;

export interface DocxOutput { docx: string; md: string; report: string; sha256: string; stats: Record<string, number> }

async function work(ctx: CommandContext, input: string, flags: FileRunOptions['flags'], out: string): Promise<DocxOutput> {
  const loaded = await loadStructure(ctx, input, flags);
  {
    const { flow } = await buildFlowFor(ctx, loaded, { repairScanUnits: flags['repair-units'] === true || flags['repair-units'] === 'true', bracketScriptSpace: flags['bracket-script-space'] === true || flags['bracket-script-space'] === 'true' });
    const docxPath = out.toLowerCase().endsWith('.docx') ? out : resolveOut(out, loaded.baseName, '.docx')!;
    const stem = docxPath.replace(/\.docx$/i, '');
    const imgDirName = path.basename(stem) + '.images';
    const bytes = writeDocx(flow, { title: loaded.baseName });
    writeOut(docxPath, bytes);
    const mdPath = stem + '.md';
    writeOut(mdPath, flowToMarkdown(flow, { imageDir: imgDirName }));
    for (const b of flow.blocks) {
      if ((b.kind === 'image' || b.kind === 'equation') && b.image) writeOut(path.join(path.dirname(docxPath), imgDirName, b.image.name), b.image.png);
    }
    const count = (k: string) => flow.blocks.filter(b => b.kind === k).length;
    const stats = {
      pages: loaded.structure.pageCount,
      headings: count('heading'), paragraphs: count('paragraph'), quotes: count('quote'), tables: count('table'),
      figures: count('image'), equations: count('equation'),
      equationsAsText: flow.blocks.filter(b => b.kind === 'equation' && b.runs).length,
      equationsAsImage: flow.blocks.filter(b => b.kind === 'equation' && !b.runs).length,
      footnotes: flow.footnotes.length, captions: count('caption'),
    };
    const reportPath = stem + '.docx.json';
    writeOut(reportPath, JSON.stringify({ file: path.basename(input), sha256: loaded.sha256, ...stats }, null, 2) + '\n');
    ctx.note(`wrote ${docxPath}, ${mdPath}`);
    return { docx: docxPath, md: mdPath, report: reportPath, sha256: loaded.sha256, stats };
  }
}

const command: CliCommand = {
  name: 'docx',
  summary: 'Rebuild a PDF as an editable DOCX (plus Markdown) with headings, footnotes, tables, pictures',
  usage: USAGE,
  booleanFlags: ['repair-units', 'bracket-script-space'],
  outputExtension: '.docx',
  async run(ctx) {
    const input = requireOne(ctx, USAGE);
    const out = stringFlag(ctx.args, 'out');
    if (!out) throw new (await import('../lib/types')).CliError(`docx needs --out <dir|file.docx>.\n\n${USAGE}`, 2);
    await work(ctx, input, ctx.args.flags, out);
    return 0;
  },
  async runFile(ctx, input, options) {
    return asFileResult(input, async () => {
      const r = await work(ctx, input, options.flags, options.outPath!);
      return { sha256: r.sha256, outputs: [r.docx, r.md, r.report], stats: r.stats };
    });
  },
};

export default command;
