import fs from 'node:fs';
import { parseArgs } from './lib/args';
import { loadCommand, loadCommands } from './lib/registry';
import { toolVersion } from './lib/runlog';
import { CliError, type CommandContext } from './lib/types';
import { PdfOpenError } from '../src/engine/platform/types';

function writeAll(fd: number, text: string) {
  const buf = Buffer.from(text);
  let off = 0;
  while (off < buf.length) {
    try {
      off += fs.writeSync(fd, buf, off);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EAGAIN') continue;
      if ((e as NodeJS.ErrnoException).code === 'EPIPE') return;
      throw e;
    }
  }
}

export async function main(argv: string[]): Promise<number> {
  const [name, ...rest] = argv;
  // Fast path: load only the requested command's module, so argument errors and
  // single commands do not pay for importing every engine (pdfjs, tesseract, ...).
  const single = name && /^[a-z][a-z0-9-]*$/.test(name) ? await loadCommand(name) : undefined;
  const commands = single ? new Map([[single.name, single]]) : await loadCommands();
  const help = () => {
    writeAll(1, `pdfmanager ${toolVersion()}\n\nCommands:\n${[...commands.values()].map(c => `  ${c.name.padEnd(10)} ${c.summary}`).join('\n')}\n\nRun "pdfmanager <command> --help" for details.\n`);
  };
  if (!name || name === '--help' || name === '-h' || name === 'help') { help(); return name ? 0 : 2; }
  if (name === '--version' || name === '-v') { writeAll(1, toolVersion() + '\n'); return 0; }
  const command = commands.get(name);
  if (!command) {
    writeAll(2, `error: unknown command "${name}".\n`);
    help();
    return 2;
  }
  try {
    let bools = command.booleanFlags ?? [];
    if (command.name === 'batch') {
      // batch passes its options to the inner command, so that command's flags are value-less here too.
      const innerName = rest.find(t => /^[a-z][a-z0-9-]*$/.test(t));
      const inner = innerName && innerName !== 'batch' ? await loadCommand(innerName) : undefined;
      bools = [...bools, ...(inner?.booleanFlags ?? [])];
    }
    const args = parseArgs(rest, bools);
    if (args.flags.help) { writeAll(1, command.usage + '\n'); return 0; }
    const { nodePlatform } = await import('../src/engine/platform/node');
    const ctx: CommandContext = {
      args,
      platform: nodePlatform,
      note: m => writeAll(2, m + '\n'),
      out: t => writeAll(1, t),
    };
    return await command.run(ctx);
  } catch (error) {
    if (error instanceof CliError) {
      writeAll(2, `error: ${error.message}\n`);
      return error.exitCode;
    }
    if (error instanceof PdfOpenError) {
      writeAll(2, `error: ${error.message}\n`);
      return 1;
    }
    writeAll(2, `error: unexpected problem: ${(error as Error)?.message ?? String(error)}\n`);
    return 1;
  }
}

const code = await main(process.argv.slice(2));
process.exit(code);
