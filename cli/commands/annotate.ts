import fs from 'node:fs';
import path from 'node:path';
import { annotatePdf, type AnnotateMode } from '../../src/engine/redact/annotate';
import { ALL_PII, type PiiKind, type TargetSpec } from '../../src/engine/redact/patterns';
import { PdfOpenError } from '../../src/engine/platform/types';
import { stringFlag } from '../lib/args';
import { readInput } from '../lib/files';
import { sha256Hex } from '../lib/runlog';
import { CliError, type CliCommand } from '../lib/types';
import { readJsonFile, stableJson, writeFileMkdir } from '../lib/wp5io';

const USAGE = `pdfmanager annotate <pdf> --out <annotated.pdf> [targets] [--mode highlight|callout|both] [--report <report.json>]

Marks every match with a highlight and/or a callout note (real PDF annotations
with their own appearance, so every viewer draws them). The text is not changed;
use "redact" to remove it.
Targets: --pii <list|all>  --keywords <list>  --keywords-file <f>  --regex <expr>  --spec <file.json>  --whole-word
  --mode    highlight (default) | callout | both
  --color   yellow (default) | green | pink | blue | orange
  --note    callout text; {target} and {match} are replaced (default {target})
  --no-ocr  do not OCR pages that have no text layer
  --report  JSON with the hit count per target`;

const command: CliCommand = {
  name: 'annotate',
  booleanFlags: ['whole-word'],
  summary: 'Highlight or add callout notes on keyword / pattern matches',
  usage: USAGE,

  async run(ctx) {
    const [input, ...extra] = ctx.args.positionals;
    if (!input || extra.length) throw new CliError(`Give exactly one PDF.\n\n${USAGE}`, 2);
    const out = stringFlag(ctx.args, 'out');
    if (!out) throw new CliError(`annotate needs --out <file>.\n\n${USAGE}`, 2);
    const spec: TargetSpec = stringFlag(ctx.args, 'spec') ? readJsonFile<TargetSpec>(stringFlag(ctx.args, 'spec')!) : {};
    const pii = stringFlag(ctx.args, 'pii');
    if (pii) {
      const list = pii === 'all' ? 'all' as const : pii.split(',').map(s => s.trim()).filter(Boolean) as PiiKind[];
      if (list !== 'all') for (const k of list) if (!ALL_PII.includes(k)) throw new CliError(`Unknown --pii kind "${k}".`, 2);
      spec.pii = list;
    }
    const kw = stringFlag(ctx.args, 'keywords');
    if (kw) spec.keywords = [...(spec.keywords ?? []), ...kw.split(',').map(s => s.trim()).filter(Boolean)];
    const kwFile = stringFlag(ctx.args, 'keywords-file');
    if (kwFile) {
      let text: string;
      try { text = fs.readFileSync(kwFile, 'utf8'); } catch { throw new CliError(`Cannot read "${kwFile}".`); }
      spec.keywords = [...(spec.keywords ?? []), ...text.split(/\r?\n/).map(s => s.trim()).filter(Boolean)];
    }
    const rx = stringFlag(ctx.args, 'regex');
    if (rx) spec.regex = [...(spec.regex ?? []), rx];
    if (ctx.args.flags['whole-word'] === true) spec.wholeWord = true;
    const mode = (stringFlag(ctx.args, 'mode') ?? 'highlight') as AnnotateMode;
    if (!['highlight', 'callout', 'both'].includes(mode)) throw new CliError('--mode must be highlight, callout or both.', 2);
    const bytes = readInput(input);
    let result;
    try {
      result = await annotatePdf(bytes, spec, { platform: ctx.platform, mode, color: stringFlag(ctx.args, 'color'), note: stringFlag(ctx.args, 'note'), ocr: ctx.args.flags.ocr === false ? 'off' : 'auto' });
    } catch (e) {
      if (e instanceof PdfOpenError) throw new CliError(e.message);
      throw new CliError(e instanceof Error ? e.message : String(e));
    }
    writeFileMkdir(out, result.bytes);
    const reportFile = stringFlag(ctx.args, 'report');
    if (reportFile) writeFileMkdir(reportFile, stableJson({ file: path.basename(input), sha256: sha256Hex(bytes), spec, report: result.report }));
    ctx.out(`${path.basename(input)}: ${result.report.total} match(es), ${result.report.highlights} highlight(s), ${result.report.callouts} callout(s) -> ${out}\n`);
    return 0;
  },
};

export default command;
