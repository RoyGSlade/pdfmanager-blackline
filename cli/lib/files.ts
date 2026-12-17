import fs from 'node:fs';
import { CliError } from './types';

/** Reads a PDF path, with plain errors for missing or unreadable files. */
export function readInput(file: string): Uint8Array {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
  } catch {
    throw new CliError(`Cannot find "${file}".`);
  }
  if (!stat.isFile()) throw new CliError(`"${file}" is not a file.`);
  if (stat.size === 0) throw new CliError(`"${file}" is empty.`);
  try {
    return new Uint8Array(fs.readFileSync(file));
  } catch (e) {
    throw new CliError(`Cannot read "${file}" (${(e as Error).message}).`);
  }
}
