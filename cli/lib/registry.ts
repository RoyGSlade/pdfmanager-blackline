import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { CliCommand } from './types';

/** Loads every cli/commands/*.ts (or .js/.mjs) default export. Sorted by name for stable help output. */
export async function loadCommands(): Promise<Map<string, CliCommand>> {
  const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../commands');
  const files = fs.readdirSync(dir).filter(f => /\.(ts|mjs|js)$/.test(f) && !f.endsWith('.d.ts') && !f.includes('.test.')).sort();
  const commands = new Map<string, CliCommand>();
  for (const file of files) {
    const mod = (await import(pathToFileURL(path.join(dir, file)).href)) as { default?: CliCommand };
    const cmd = mod.default;
    if (!cmd || typeof cmd.name !== 'string' || typeof cmd.run !== 'function') continue;
    if (commands.has(cmd.name)) throw new Error(`Two commands are named "${cmd.name}" (${file}).`);
    commands.set(cmd.name, cmd);
  }
  return commands;
}

/** Loads one command by name from cli/commands/<name>.ts without importing the others. */
export async function loadCommand(name: string): Promise<CliCommand | undefined> {
  const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../commands');
  for (const ext of ['ts', 'mjs', 'js']) {
    const file = path.join(dir, `${name}.${ext}`);
    if (!fs.existsSync(file)) continue;
    const cmd = ((await import(pathToFileURL(file).href)) as { default?: CliCommand }).default;
    if (cmd && cmd.name === name && typeof cmd.run === 'function') return cmd;
  }
  return undefined;
}
