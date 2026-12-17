import fs from 'node:fs';
import path from 'node:path';
import { stringFlag } from '../lib/args';
import { loadCommands } from '../lib/registry';
import { toolVersion, writeRunLog, type RunLog } from '../lib/runlog';
import { CliError, type CliCommand, type FileResult } from '../lib/types';

const USAGE = `pdfmanager batch <command> <dir> --out <dir> [command options]

Runs a command on every PDF in <dir> (sorted by name, not recursive) and writes
one result file per PDF into --out, plus run-log.json there. Options after the
directory are passed to the command (for example --ocr force --pages 1-2).
Exit code is 0 only if every file succeeded. Only commands that support batch
(those with a per-file mode) can be used.`;

const command: CliCommand = {
  name: 'batch',
  summary: 'Run a command on every PDF in a folder, with a run log',
  usage: USAGE,

  async run(ctx) {
    const [name, dir, ...extra] = ctx.args.positionals;
    if (!name || !dir || extra.length) throw new CliError(`Give a command and a folder.\n\n${USAGE}`, 2);
    const outDir = stringFlag(ctx.args, 'out');
    if (!outDir) throw new CliError(`batch needs --out <dir>.\n\n${USAGE}`, 2);
    const inner = (await loadCommands()).get(name);
    if (!inner || name === 'batch') throw new CliError(`Unknown command "${name}".`, 2);
    if (!inner.runFile) throw new CliError(`"${name}" does not support batch.`, 2);
    let entries: string[];
    try {
      entries = fs.readdirSync(dir).filter(f => f.toLowerCase().endsWith('.pdf')).sort();
    } catch {
      throw new CliError(`Cannot read folder "${dir}".`);
    }
    if (entries.length === 0) throw new CliError(`No PDF files in "${dir}".`);
    fs.mkdirSync(outDir, { recursive: true });

    const started = Date.now();
    const log: RunLog = {
      tool: 'pdfmanager',
      toolVersion: toolVersion(),
      command: 'batch',
      args: process.argv.slice(2),
      startedAt: new Date(started).toISOString(),
      totalMs: 0,
      files: [],
      errors: [],
      exitCode: 0,
    };
    const flags = { ...ctx.args.flags };
    delete flags.out;
    for (const file of entries) {
      const input = path.join(dir, file);
      const outPath = path.join(outDir, file.replace(/\.pdf$/i, '') + (inner.outputExtension ?? '.out'));
      ctx.note(`${name} ${file}`);
      let result: FileResult;
      try {
        result = await inner.runFile(ctx, input, { outPath, flags });
      } catch (error) {
        result = { input, sha256: '', status: 'error', outputs: [], ms: 0, error: (error as Error).message };
      }
      if (result.status === 'error') ctx.note(`  failed: ${result.error}`);
      log.files.push(result);
    }
    const failed = log.files.filter(f => f.status === 'error').length;
    log.exitCode = failed === 0 ? 0 : 1;
    log.totalMs = Date.now() - started;
    writeRunLog(path.join(outDir, 'run-log.json'), log);
    ctx.note(`${log.files.length - failed} of ${log.files.length} succeeded; log: ${path.join(outDir, 'run-log.json')}`);
    return log.exitCode;
  },
};

export default command;
