import { CliError, type ParsedArgs } from './types';

/** Flags that never take a value in any command. Commands add theirs with `booleanFlags`. Everything else after `--name` consumes the next token unless it starts with `--`. */
const BOOLEAN_FLAGS = new Set(['json', 'help', 'quiet', 'force']);

export function parseArgs(argv: string[], booleanFlags: Iterable<string> = []): ParsedArgs {
  const bools = new Set([...BOOLEAN_FLAGS, ...booleanFlags]);
  const positionals: string[] = [];
  const flags: ParsedArgs['flags'] = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--') { positionals.push(...argv.slice(i + 1)); break; }
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      const name = eq === -1 ? token.slice(2) : token.slice(2, eq);
      if (!name) throw new CliError('Empty option name.', 2);
      if (eq !== -1) { flags[name] = token.slice(eq + 1); continue; }
      if (name.startsWith('no-')) { flags[name.slice(3)] = false; continue; }
      const next = argv[i + 1];
      if (bools.has(name) || next === undefined || next.startsWith('--')) flags[name] = true;
      else { flags[name] = next; i++; }
    } else if (token === '-h') flags.help = true;
    else positionals.push(token);
  }
  return { positionals, flags };
}

export function stringFlag(args: { flags: ParsedArgs['flags'] }, name: string): string | undefined {
  const v = args.flags[name];
  if (v === undefined || v === false) return undefined;
  if (v === true) throw new CliError(`--${name} needs a value.`, 2);
  return v;
}

export function intFlag(flags: ParsedArgs['flags'], name: string, fallback: number, min: number, max: number): number {
  const v = flags[name];
  if (v === undefined) return fallback;
  const n = typeof v === 'string' ? Number(v) : NaN;
  if (!Number.isInteger(n) || n < min || n > max) throw new CliError(`--${name} must be a whole number from ${min} to ${max}.`, 2);
  return n;
}

/** "1-3,5" -> [1,2,3,5]. */
export function parsePageRange(spec: string): number[] {
  const pages = new Set<number>();
  for (const part of spec.split(',')) {
    const m = /^\s*(\d+)(?:\s*-\s*(\d+))?\s*$/.exec(part);
    if (!m) throw new CliError(`Bad --pages value "${spec}". Use something like 1-3,5.`, 2);
    const a = Number(m[1]);
    const b = m[2] === undefined ? a : Number(m[2]);
    if (a < 1 || b < a) throw new CliError(`Bad --pages value "${spec}". Pages start at 1 and ranges go up.`, 2);
    if (b - a > 100000) throw new CliError('That page range is too large.', 2);
    for (let p = a; p <= b; p++) pages.add(p);
  }
  return [...pages].sort((x, y) => x - y);
}
