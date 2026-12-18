import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { FileResult } from './types';

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Tool version from package.json. */
export function toolVersion(): string {
  const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../package.json');
  return (JSON.parse(fs.readFileSync(pkg, 'utf8')) as { version: string }).version;
}

export interface RunLog {
  tool: 'pdfmanager';
  toolVersion: string;
  /** The subcommand ('batch' for batch runs; the inner command is in args). */
  command: string;
  /** Command line arguments after the program name, as typed. */
  args: string[];
  /** ISO start time. Logs may carry time; command outputs never do. */
  startedAt: string;
  /** Total wall time in milliseconds. */
  totalMs: number;
  /** Per input file, in processing order. */
  files: FileResult[];
  /** Run-level errors not tied to one file. */
  errors: string[];
  /** 0 only when every file succeeded. */
  exitCode: number;
}

export function writeRunLog(file: string, log: RunLog): void {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(log, null, 2) + '\n');
}
