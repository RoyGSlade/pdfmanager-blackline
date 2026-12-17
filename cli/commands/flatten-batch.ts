import fs from 'node:fs';
import path from 'node:path';
import { flattenFilledForm, type FormValues } from '../../src/engine/forms/flattenBatch';
import { stringFlag } from '../lib/args';
import { readInput } from '../lib/files';
import { sha256Hex, toolVersion, writeRunLog, type RunLog } from '../lib/runlog';
import { CliError, type CliCommand, type FileResult } from '../lib/types';
import { baseName, pdfFilesIn, readJsonFile, stableJson, writeFileMkdir } from '../lib/wp5io';
import { parseValues } from './flatten';

const USAGE = `pdfmanager flatten-batch <dir> --out <dir> [--values <dir|file.json>]

Flattens every PDF in <dir> (sorted by name) into a locked PDF plus a values
JSON per form, in one pass. One bad file never stops the rest.
  --values   answers to write first: a folder holding <name>.json per form, or one JSON file
             {"<name>": {fieldName: value}}; forms without answers are flattened as they are
Outputs in --out: <name>.pdf (no AcroForm, no widgets, no XFA), <name>.values.json
({file, sha256, values}), summary.json (stable, no times), run-log.json (with times).
Exit 0 only when every file succeeded.`;

const command: CliCommand = {
  name: 'flatten-batch',
  summary: 'Flatten a folder of filled forms to locked PDFs plus values JSON',
  usage: USAGE,

  async run(ctx) {
    const [dir, ...extra] = ctx.args.positionals;
    if (!dir || extra.length) throw new CliError(`Give one folder.\n\n${USAGE}`, 2);
    const outDir = stringFlag(ctx.args, 'out');
    if (!outDir) throw new CliError(`flatten-batch needs --out <dir>.\n\n${USAGE}`, 2);
    const valuesArg = stringFlag(ctx.args, 'values');
    let valuesFor: (name: string) => FormValues | undefined = () => undefined;
    if (valuesArg) {
      const stat = fs.existsSync(valuesArg) ? fs.statSync(valuesArg) : undefined;
      if (!stat) throw new CliError(`Cannot find "${valuesArg}".`);
      if (stat.isDirectory()) {
        valuesFor = name => {
          const f = path.join(valuesArg, `${name}.json`);
          return fs.existsSync(f) ? parseValues(f) : undefined;
        };
      } else {
        const all = readJsonFile<Record<string, Record<string, unknown>>>(valuesArg);
        valuesFor = name => {
          const v = all[name];
          if (!v) return undefined;
          return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, typeof x === 'boolean' ? x : String(x ?? '')]));
        };
      }
    }
    const files = pdfFilesIn(dir);
    if (!files.length) throw new CliError(`No PDF files in "${dir}".`);
    fs.mkdirSync(outDir, { recursive: true });
    const started = Date.now();
    const log: RunLog = { tool: 'pdfmanager', toolVersion: toolVersion(), command: 'flatten-batch', args: process.argv.slice(2), startedAt: new Date(started).toISOString(), totalMs: 0, files: [], errors: [], exitCode: 0 };
    const summary: { file: string; status: string; flattened?: number; values?: number; unknownKeys?: string[]; error?: string }[] = [];
    for (const file of files) {
      const input = path.join(dir, file);
      const name = baseName(file);
      const t0 = Date.now();
      let result: FileResult = { input, sha256: '', status: 'ok', outputs: [], ms: 0 };
      try {
        const bytes = readInput(input);
        result.sha256 = sha256Hex(bytes);
        const flat = await flattenFilledForm(bytes, valuesFor(name) ?? {});
        const pdfOut = path.join(outDir, `${name}.pdf`);
        const jsonOut = path.join(outDir, `${name}.values.json`);
        writeFileMkdir(pdfOut, flat.bytes);
        writeFileMkdir(jsonOut, stableJson({ file, sha256: result.sha256, values: flat.values }));
        result.outputs = [pdfOut, jsonOut];
        result.stats = { flattened: flat.flattened, values: Object.keys(flat.values).length };
        summary.push({ file, status: 'ok', flattened: flat.flattened, values: Object.keys(flat.values).length, unknownKeys: flat.unknownKeys });
        ctx.note(`flattened ${file}`);
      } catch (e) {
        const msg = e instanceof CliError ? e.message : `Unexpected problem: ${(e as Error).message}`;
        result = { ...result, status: 'error', error: msg };
        summary.push({ file, status: 'error', error: msg });
        log.exitCode = 1;
      }
      result.ms = Date.now() - t0;
      log.files.push(result);
    }
    log.totalMs = Date.now() - started;
    writeFileMkdir(path.join(outDir, 'summary.json'), stableJson({ command: 'flatten-batch', files: summary }));
    writeRunLog(path.join(outDir, 'run-log.json'), log);
    const bad = summary.filter(s => s.status !== 'ok').length;
    ctx.out(`flatten-batch: ${files.length - bad} of ${files.length} form(s) flattened -> ${outDir}\n`);
    return bad ? 1 : 0;
  },
};

export default command;
