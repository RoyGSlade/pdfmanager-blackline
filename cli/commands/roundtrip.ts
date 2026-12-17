import path from 'node:path';
import { browserRoundTrip } from '../lib/browserRoundTrip';
import { stringFlag } from '../lib/args';
import { readInput } from '../lib/files';
import { sha256Hex } from '../lib/runlog';
import { CliError, type CliCommand } from '../lib/types';
import { stableJson, writeFileMkdir } from '../lib/wp5io';
import { parseValues } from './flatten';

const USAGE = `pdfmanager roundtrip <fillable.pdf> --out <filled.pdf> [--values <values.json>] [--state <state.json>]

Opens the form in headless Chromium (the PDF.js form viewer), types the values
into the real inputs, clicks check boxes, saves the document from the browser,
and re-reads the saved file. Without --values every text box gets a synthetic
answer and every check box is ticked.
  --out    the filled PDF as saved by the browser (required)
  --state  JSON state dump: expected, actual, mismatches (default <out> with .state.json)
Exit 0 only when every filled field survived the save. Chromium must be installed (npx playwright install chromium).`;

const command: CliCommand = {
  name: 'roundtrip',
  summary: 'Fill, save and re-read a form in headless Chromium (round-trip proof)',
  usage: USAGE,

  async run(ctx) {
    const [input, ...extra] = ctx.args.positionals;
    if (!input || extra.length) throw new CliError(`Give exactly one PDF.\n\n${USAGE}`, 2);
    const out = stringFlag(ctx.args, 'out');
    if (!out) throw new CliError(`roundtrip needs --out <file>.\n\n${USAGE}`, 2);
    const valuesFile = stringFlag(ctx.args, 'values');
    const bytes = readInput(input);
    let result;
    try {
      result = await browserRoundTrip(bytes, valuesFile ? parseValues(valuesFile) : undefined);
    } catch (e) {
      throw new CliError(`Browser round trip failed (${(e as Error).message}).`);
    }
    writeFileMkdir(out, result.bytes);
    const state = stringFlag(ctx.args, 'state') ?? out.replace(/\.pdf$/i, '') + '.state.json';
    writeFileMkdir(state, stableJson({
      file: path.basename(input), sha256: sha256Hex(bytes), total: result.total, filled: result.filled, notShown: result.notShown,
      mismatches: result.mismatches, expected: result.expected, actual: result.actual,
    }));
    const kept = result.filled - result.mismatches.length;
    ctx.out(`${path.basename(input)}: ${kept} of ${result.filled} filled value(s) survived the browser save (${result.notShown.length} field(s) not shown as inputs) -> ${out}\n`);
    return result.mismatches.length === 0 && result.filled > 0 ? 0 : 1;
  },
};

export default command;
