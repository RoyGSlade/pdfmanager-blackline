import fs from 'node:fs';
import path from 'node:path';
import { redactPdf, type RedactSpec } from '../../src/engine/redact/redact';
import type { PiiKind } from '../../src/engine/redact/patterns';
import { ALL_PII } from '../../src/engine/redact/patterns';
import { PdfOpenError } from '../../src/engine/platform/types';
import { intFlag, stringFlag } from '../lib/args';
import { readInput } from '../lib/files';
import { sha256Hex } from '../lib/runlog';
import { CliError, type CliCommand } from '../lib/types';
import { readJsonFile, stableJson, writeFileMkdir } from '../lib/wp5io';

const USAGE = `pdfmanager redact <pdf> --out <redacted.pdf> [targets] [--report <report.json>]

True redaction: matching text is removed from the page content (form XObjects
and hidden text layers included), form values and annotations under a
redaction are cleared, pixels of scanned pages are replaced, metadata copies
are stripped, and the result is verified by text extraction, string and
stream scans and an OCR read. If the proof fails nothing is written and the
exit code is 1.
Targets (combine freely):
  --pii <list>          ssn,ein,id9,account,card or "all"
  --keywords <list>     comma-separated words or phrases (case-insensitive)
  --keywords-file <f>   one keyword per line
  --regex <expr>        a JavaScript regular expression
  --box <p:x,y,w,h>     blank this area (page, then points from the top-left)
  --signatures          signature form fields and boxes beside a "Signature" label
  --spec <file.json>    {pii, keywords, regex[], boxes[], signatures, wholeWord, ignoreCase}
Options:
  --whole-word          keywords must match whole words
  --no-ocr              do not OCR scanned pages to find targets
  --verify-ocr <m>      matches (default) | all | off
  --raster-dpi <n>      resolution when a page's pixels are replaced (default 200)
  --keep-metadata       keep Info and XMP metadata (default: strip)
  --report <file>       write the full report (hit counts, checks, leaks) as JSON`;

function buildSpec(args: { positionals: string[]; flags: Record<string, string | boolean> }): RedactSpec {
  const spec: RedactSpec = stringFlag(args, 'spec') ? readJsonFile<RedactSpec>(stringFlag(args, 'spec')!) : {};
  const pii = stringFlag(args, 'pii');
  if (pii) {
    const list = pii === 'all' ? 'all' as const : pii.split(',').map(s => s.trim()).filter(Boolean) as PiiKind[];
    if (list !== 'all') for (const k of list) if (!ALL_PII.includes(k)) throw new CliError(`Unknown --pii kind "${k}". Use ${ALL_PII.join(', ')} or all.`, 2);
    spec.pii = list;
  }
  const kw = stringFlag(args, 'keywords');
  if (kw) spec.keywords = [...(spec.keywords ?? []), ...kw.split(',').map(s => s.trim()).filter(Boolean)];
  const kwFile = stringFlag(args, 'keywords-file');
  if (kwFile) {
    let text: string;
    try { text = fs.readFileSync(kwFile, 'utf8'); } catch { throw new CliError(`Cannot read "${kwFile}".`); }
    spec.keywords = [...(spec.keywords ?? []), ...text.split(/\r?\n/).map(s => s.trim()).filter(Boolean)];
  }
  const rx = stringFlag(args, 'regex');
  if (rx) spec.regex = [...(spec.regex ?? []), rx];
  const box = stringFlag(args, 'box');
  if (box) {
    const m = /^(\d+):(-?[\d.]+),(-?[\d.]+),([\d.]+),([\d.]+)$/.exec(box);
    if (!m) throw new CliError('--box must look like 1:72,100,200,20 (page, x, y, width, height in points from the top-left).', 2);
    spec.boxes = [...(spec.boxes ?? []), { page: Number(m[1]), x: Number(m[2]), y: Number(m[3]), w: Number(m[4]), h: Number(m[5]) }];
  }
  if (args.flags.signatures === true) spec.signatures = true;
  if (args.flags['whole-word'] === true) spec.wholeWord = true;
  return spec;
}

const command: CliCommand = {
  name: 'redact',
  booleanFlags: ['signatures', 'whole-word', 'keep-metadata'],
  summary: 'Truly redact PII, keywords, expressions, boxes or signatures (verified)',
  usage: USAGE,

  async run(ctx) {
    const [input, ...extra] = ctx.args.positionals;
    if (!input || extra.length) throw new CliError(`Give exactly one PDF.\n\n${USAGE}`, 2);
    const out = stringFlag(ctx.args, 'out');
    if (!out) throw new CliError(`redact needs --out <file>.\n\n${USAGE}`, 2);
    const spec = buildSpec(ctx.args);
    const verifyOcr = stringFlag(ctx.args, 'verify-ocr') ?? 'matches';
    if (verifyOcr !== 'matches' && verifyOcr !== 'all' && verifyOcr !== 'off') throw new CliError('--verify-ocr must be matches, all or off.', 2);
    const bytes = readInput(input);
    let result;
    try {
      result = await redactPdf(bytes, spec, {
        platform: ctx.platform, ocr: ctx.args.flags.ocr === false ? 'off' : 'auto', verifyOcr,
        rasterDpi: ctx.args.flags['raster-dpi'] === undefined ? undefined : intFlag(ctx.args.flags, 'raster-dpi', 200, 72, 600),
        keepMetadata: ctx.args.flags['keep-metadata'] === true,
      });
    } catch (e) {
      if (e instanceof PdfOpenError) throw new CliError(e.message);
      throw new CliError(e instanceof Error ? e.message : String(e));
    }
    const reportFile = stringFlag(ctx.args, 'report');
    if (reportFile) writeFileMkdir(reportFile, stableJson({ file: path.basename(input), sha256: sha256Hex(bytes), spec, report: result.report }));
    const r = result.report;
    if (!result.bytes) {
      ctx.out(`${path.basename(input)}: NOT WRITTEN. The redaction failed its own check (${r.verification.leaks.length} leak(s): ${[...new Set(r.verification.leaks.map(l => l.where))].join(', ')}).\n`);
      return 1;
    }
    writeFileMkdir(out, result.bytes);
    ctx.out(`${path.basename(input)}: ${r.totalHits} match(es), ${r.glyphsRemoved} glyph(s) removed, ${r.formValuesCleared} form value(s) cleared, verified clean -> ${out}\n`);
    return 0;
  },
};

export default command;
