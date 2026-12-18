import path from 'node:path';
import { makeFillable } from '../../src/engine/fielddetect/fillable';
import { checkFillable } from '../../src/engine/fielddetect/verify';
import { intFlag, parsePageRange, stringFlag } from '../lib/args';
import { readInput } from '../lib/files';
import { sha256Hex } from '../lib/runlog';
import { CliError, type CliCommand, type FileResult, type FileRunOptions } from '../lib/types';
import { stableJson, writeFileMkdir } from '../lib/wp5io';
import { PdfOpenError } from '../../src/engine/platform/types';
import type { Platform } from '../../src/engine/platform/types';

const USAGE = `pdfmanager make-fillable <pdf> --out <fillable.pdf> [--fields <fields.json>] [--pages 1-3] [--ocr auto|off] [--replace] [--plain-forms on|off] [--heading-rows on|off] [--grid-entry-line on|off] [--each-answer-line on|off]

Turns a flat form into a fillable one: finds text slots, comb boxes and check
boxes from the page's ruled lines, box outlines and printed text, names them
from the nearest label, and writes a valid AcroForm (no XFA, no overlapping
widgets). Reads only what the page draws, never an existing form.
  --out      the fillable PDF (required)
  --fields   write the detected fields (page, box in points from the top-left, name, kind) as JSON
  --pages    only these pages, e.g. 1-3,5 (default all)
  --ocr      auto: OCR pages without a text layer (default) | off
  --replace  remove fields the file already has (default: keep them, add only slots that do not touch them)
  --workers  most OCR workers (default 2)
  --plain-forms   on (default) | off: plain-form structure rules (open cells, stacks of ruled lines, signatures, slash dates)
  --heading-rows  on | off (default): drop an empty cell that is only the other half of a heading row (fitted guess, not yet checked on held-out forms)
  --each-answer-line on (default) | off: evenly spaced answer lines are one field each (grouped, "Name 1", "Name 2"); off gives one tall field per stack
  --grid-entry-line on | off (default): in a grid of two-line empty cells, put the field on the bottom line (fitted on three IRS tables, not yet checked on held-out forms)`;

export async function runMakeFillable(platform: Platform, input: string, out: string, flags: FileRunOptions['flags']) {
  const bytes = readInput(input);
  const pagesFlag = stringFlag({ flags }, 'pages');
  const ocr = stringFlag({ flags }, 'ocr') ?? 'auto';
  if (ocr !== 'auto' && ocr !== 'off') throw new CliError('--ocr must be auto or off.', 2);
  const onOff = (name: string, fallback: boolean) => {
    const v = stringFlag({ flags }, name);
    if (v === undefined) return fallback;
    if (v !== 'on' && v !== 'off') throw new CliError(`--${name} must be on or off.`, 2);
    return v === 'on';
  };
  let result;
  try {
    result = await makeFillable(platform, bytes, {
      pages: pagesFlag ? parsePageRange(pagesFlag) : undefined,
      ocr,
      plainForms: onOff('plain-forms', true),
      headingRows: onOff('heading-rows', false),
      gridEntryLine: onOff('grid-entry-line', false),
      eachAnswerLine: onOff('each-answer-line', true),
      keepExisting: flags.replace !== true,
      maxWorkers: flags.workers === undefined ? 2 : intFlag(flags, 'workers', 2, 1, 8),
    });
  } catch (e) {
    if (e instanceof PdfOpenError) throw new CliError(e.message);
    throw e;
  }
  const check = await checkFillable(result.bytes);
  if (check.overlaps.length || check.hasXfa || (result.fields.length > 0 && !check.hasAcroForm)) throw new CliError(`Result failed its own check: ${check.issues.join(' ')}`);
  writeFileMkdir(out, result.bytes);
  const fieldsOut = stringFlag({ flags }, 'fields');
  if (fieldsOut) {
    writeFileMkdir(fieldsOut, stableJson({
      file: path.basename(input), sha256: sha256Hex(bytes), report: result.report,
      fields: result.fields.map(f => ({ page: f.page, name: f.name, kind: f.kind, label: f.label, maxLength: f.maxLength, box: { x: round(f.box.x), y: round(f.box.y), w: round(f.box.w), h: round(f.box.h) }, pdfRect: f.pdfRect?.map(round), source: f.source, group: f.group, line: f.line })),
    }));
  }
  return { result, check, sha256: sha256Hex(bytes) };
}

const round = (n: number) => Math.round(n * 100) / 100;

const command: CliCommand = {
  name: 'make-fillable',
  booleanFlags: ['replace'],
  summary: 'Turn a flat form into a fillable AcroForm PDF',
  usage: USAGE,
  outputExtension: '.pdf',

  async run(ctx) {
    const [input, ...extra] = ctx.args.positionals;
    if (!input || extra.length) throw new CliError(`Give exactly one PDF.\n\n${USAGE}`, 2);
    const out = stringFlag(ctx.args, 'out');
    if (!out) throw new CliError(`make-fillable needs --out <file>.\n\n${USAGE}`, 2);
    const { result } = await runMakeFillable(ctx.platform, input, out, ctx.args.flags);
    const r = result.report;
    ctx.out(`${path.basename(input)}: ${r.fields} field(s) (${r.text} text, ${r.comb} comb, ${r.checkbox} check box) on ${r.pages} page(s) -> ${out}\n`);
    return 0;
  },

  async runFile(ctx, input, options): Promise<FileResult> {
    const started = Date.now();
    const out: FileResult = { input, sha256: '', status: 'ok', outputs: [], ms: 0 };
    try {
      if (!options.outPath) throw new CliError('make-fillable needs an output path.');
      const { result, sha256 } = await runMakeFillable(ctx.platform, input, options.outPath, options.flags);
      out.sha256 = sha256;
      out.outputs.push(options.outPath);
      out.stats = { fields: result.report.fields, text: result.report.text, comb: result.report.comb, checkbox: result.report.checkbox };
    } catch (e) {
      out.status = 'error';
      out.error = e instanceof CliError ? e.message : `Unexpected problem: ${(e as Error).message}`;
    }
    out.ms = Date.now() - started;
    return out;
  },
};

export default command;
