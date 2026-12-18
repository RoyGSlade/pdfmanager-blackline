import path from 'node:path';
import { fillFormBytes } from '../../src/engine/forms/fillBytes';
import { stringFlag } from '../lib/args';
import { readInput } from '../lib/files';
import { sha256Hex } from '../lib/runlog';
import { CliError, type CliCommand } from '../lib/types';
import { stableJson, writeFileMkdir } from '../lib/wp5io';
import { parseValues } from './flatten';

const USAGE = `pdfmanager fill <pdf> --out <filled.pdf> (--values <values.json> | --synthetic) [--state <state.json>]

Writes answers into a fillable PDF and draws them so every viewer shows them.
  --values     JSON object {fieldName: "text" | true/false}
  --synthetic  fill every field with deterministic test answers instead
  --out        the filled PDF (required)
  --state      write the form's values after filling as JSON (default <out> with .state.json)
Fails with a plain message when the PDF has no form fields (run make-fillable first).`;

const command: CliCommand = {
  name: 'fill',
  booleanFlags: ['synthetic'],
  summary: 'Fill a fillable PDF from a values JSON (or synthetic test values)',
  usage: USAGE,

  async run(ctx) {
    const [input, ...extra] = ctx.args.positionals;
    if (!input || extra.length) throw new CliError(`Give exactly one PDF.\n\n${USAGE}`, 2);
    const out = stringFlag(ctx.args, 'out');
    if (!out) throw new CliError(`fill needs --out <file>.\n\n${USAGE}`, 2);
    const valuesFile = stringFlag(ctx.args, 'values');
    const synthetic = ctx.args.flags.synthetic === true;
    if (!valuesFile && !synthetic) throw new CliError(`Give --values <file> or --synthetic.\n\n${USAGE}`, 2);
    const bytes = readInput(input);
    const result = await fillFormBytes(bytes, synthetic ? 'synthetic' : parseValues(valuesFile!));
    if (result.report.fieldCount === 0) throw new CliError(`"${input}" has no form fields. Run make-fillable first.`);
    if (result.report.failed.length) throw new CliError(`Could not write: ${result.report.failed.join(', ')}.`);
    writeFileMkdir(out, result.bytes);
    const state = stringFlag(ctx.args, 'state') ?? out.replace(/\.pdf$/i, '') + '.state.json';
    writeFileMkdir(state, stableJson({ file: path.basename(input), sha256: sha256Hex(bytes), values: result.values, unknownKeys: result.unknownKeys }));
    ctx.out(`${path.basename(input)}: filled ${result.report.changed} of ${result.report.fieldCount} field(s) -> ${out}\n`);
    if (result.unknownKeys.length) ctx.note(`no field named: ${result.unknownKeys.join(', ')}`);
    return 0;
  },
};

export default command;
