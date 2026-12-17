import path from 'node:path';
import { flattenFilledForm, type FormValues } from '../../src/engine/forms/flattenBatch';
import { stringFlag } from '../lib/args';
import { readInput } from '../lib/files';
import { sha256Hex } from '../lib/runlog';
import { CliError, type CliCommand, type FileResult, type FileRunOptions } from '../lib/types';
import { readJsonFile, stableJson, writeFileMkdir } from '../lib/wp5io';

const USAGE = `pdfmanager flatten <pdf> --out <flat.pdf> [--values <values.json>] [--values-out <values.json>]

Burns every form box into the page and removes the form (no AcroForm, no XFA,
no widgets, no form scripts). Page content is untouched.
  --values      optional JSON object {fieldName: "text" | true/false} applied first
  --out         the flattened PDF (required)
  --values-out  where to write the values the form held (default <out> with .values.json)
Prints a one-line summary. Never changes the input file.`;

export function parseValues(file: string): FormValues {
  const data = readJsonFile<unknown>(file);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new CliError(`"${file}" must be a JSON object of field names to values.`, 2);
  const out: FormValues = {};
  for (const [k, v] of Object.entries(data as Record<string, unknown>)) {
    if (typeof v === 'string' || typeof v === 'boolean') out[k] = v;
    else if (typeof v === 'number') out[k] = String(v);
    else if (v === null) out[k] = '';
    else throw new CliError(`Value for "${k}" in "${file}" must be text, true/false or a number.`, 2);
  }
  return out;
}

export function defaultValuesPath(out: string): string {
  return out.replace(/\.pdf$/i, '') + '.values.json';
}

async function flattenOne(input: string, out: string, valuesIn: string | undefined, valuesOut: string) {
  const bytes = readInput(input);
  const values = valuesIn ? parseValues(valuesIn) : {};
  let result;
  try {
    result = await flattenFilledForm(bytes, values);
  } catch (e) {
    throw new CliError(`Could not flatten "${input}" (${(e as Error).message}).`);
  }
  writeFileMkdir(out, result.bytes);
  writeFileMkdir(valuesOut, stableJson({ file: path.basename(input), sha256: sha256Hex(bytes), values: result.values }));
  return { sha256: sha256Hex(bytes), result };
}

const command: CliCommand = {
  name: 'flatten',
  summary: 'Flatten a filled form to a locked PDF plus a values JSON',
  usage: USAGE,
  outputExtension: '.pdf',

  async run(ctx) {
    const [input, ...extra] = ctx.args.positionals;
    if (!input || extra.length) throw new CliError(`Give exactly one PDF.\n\n${USAGE}`, 2);
    const out = stringFlag(ctx.args, 'out');
    if (!out) throw new CliError(`flatten needs --out <file>.\n\n${USAGE}`, 2);
    const valuesOut = stringFlag(ctx.args, 'values-out') ?? defaultValuesPath(out);
    const { result } = await flattenOne(input, out, stringFlag(ctx.args, 'values'), valuesOut);
    ctx.out(`${path.basename(input)}: flattened ${result.flattened} box(es), ${Object.keys(result.values).length} value(s) -> ${out}\n`);
    if (result.unknownKeys.length) ctx.note(`no field named: ${result.unknownKeys.join(', ')}`);
    return 0;
  },

  async runFile(_ctx, input, options: FileRunOptions): Promise<FileResult> {
    const started = Date.now();
    const out: FileResult = { input, sha256: '', status: 'ok', outputs: [], ms: 0 };
    try {
      if (!options.outPath) throw new CliError('flatten needs an output path.');
      const valuesDir = stringFlag({ flags: options.flags }, 'values');
      const valuesIn = valuesDir ? path.join(valuesDir, path.basename(input).replace(/\.pdf$/i, '.json')) : undefined;
      const { sha256, result } = await flattenOne(input, options.outPath, valuesIn && (await import('node:fs')).existsSync(valuesIn) ? valuesIn : undefined, defaultValuesPath(options.outPath));
      out.sha256 = sha256;
      out.outputs.push(options.outPath, defaultValuesPath(options.outPath));
      out.stats = { flattened: result.flattened, values: Object.keys(result.values).length };
    } catch (e) {
      out.status = 'error';
      out.error = e instanceof CliError ? e.message : `Unexpected problem: ${(e as Error).message}`;
    }
    out.ms = Date.now() - started;
    return out;
  },
};

export default command;
