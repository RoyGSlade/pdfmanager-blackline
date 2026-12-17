import type { Platform } from '../../src/engine/platform/types';

/** Parsed command line: positionals plus --flag value / --flag / --no-flag. */
export interface ParsedArgs {
  /** Words that are not flags, in order, after the command name. */
  positionals: string[];
  /** Flags by long name. Booleans for bare flags, strings otherwise. */
  flags: Record<string, string | boolean>;
}

/** What one file's run produced. Written to the run log. */
export interface FileResult {
  /** Path as given on the command line. */
  input: string;
  /** SHA-256 of the input bytes (hex), empty when the file could not be read. */
  sha256: string;
  status: 'ok' | 'error';
  /** Output files written, as paths. */
  outputs: string[];
  /** Wall time in milliseconds. */
  ms: number;
  /** Short plain-words reason when status is 'error'. */
  error?: string;
  /** Command-specific numbers (pages read, words found...). */
  stats?: Record<string, number | string>;
}

export interface CommandContext {
  args: ParsedArgs;
  platform: Platform;
  /** Writes a line to stderr (progress and notes; stdout is reserved for results). */
  note(message: string): void;
  /** Writes text to stdout. */
  out(text: string): void;
}

export interface FileRunOptions {
  /** Where to write the result file, or undefined to print to stdout. */
  outPath?: string;
  /** The command's flags (same object `analyze` sees). */
  flags: ParsedArgs['flags'];
}

/** A subcommand. Drop a file in cli/commands/ that default-exports one of these. */
export interface CliCommand {
  /** Name typed after `pdfmanager`. */
  name: string;
  /** One line for the help list. */
  summary: string;
  /** Usage text shown by `pdfmanager <name> --help`. */
  usage: string;
  /** Runs the command once. Returns the process exit code (0 only on full success). */
  run(ctx: CommandContext): Promise<number>;
  /**
   * Optional: makes the command usable under `batch`. Processes one input file
   * and returns its result. Must not call process.exit.
   */
  runFile?(ctx: CommandContext, inputPath: string, options: FileRunOptions): Promise<FileResult>;
  /** Extension (with dot) of the file `runFile` writes per input under batch, e.g. ".json". */
  outputExtension?: string;
}

/** Expected failure (bad file, bad option): message printed plainly, no stack. */
export class CliError extends Error {
  readonly exitCode: number;
  constructor(message: string, exitCode = 1) {
    super(message);
    this.name = 'CliError';
    this.exitCode = exitCode;
  }
}
