// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { parseArgs } from './args';
import { loadCommands } from './registry';

describe('parseArgs boolean flags', () => {
  it('a bare declared flag never swallows the next word', () => {
    const a = parseArgs(['--resume', 'dir', '--out', 'o'], ['resume']);
    expect(a.flags.resume).toBe(true);
    expect(a.positionals).toEqual(['dir']);
    expect(a.flags.out).toBe('o');
  });
  it('undeclared flags still take a value', () => {
    const a = parseArgs(['--workers', '3', 'dir']);
    expect(a.flags.workers).toBe('3');
    expect(a.positionals).toEqual(['dir']);
  });
  it('--no-x and --x=value still work for declared flags', () => {
    expect(parseArgs(['--no-merge', 'd'], ['merge']).flags.merge).toBe(false);
    expect(parseArgs(['--merge=true', 'd'], ['merge']).flags.merge).toBe('true');
  });
  it('global flags stay boolean', () => {
    expect(parseArgs(['--json', 'f.pdf']).positionals).toEqual(['f.pdf']);
  });
});

describe('commands declare their value-less flags', () => {
  it('every documented bare flag is declared', async () => {
    const commands = await loadCommands();
    const need: Record<string, string[]> = {
      batch: ['resume'], pipeline: ['resume'], archive: ['merge'], redact: ['whole-word', 'signatures', 'keep-metadata'],
      annotate: ['whole-word'], fill: ['synthetic'], index: ['dedupe'], 'make-fillable': ['replace'],
      searchable: ['keep-existing-text'], tts: ['include-captions'], reflow: ['page-markers', 'figure-markers'], clean: ['json'],
    };
    for (const [name, flags] of Object.entries(need)) {
      const declared = new Set([...(commands.get(name)?.booleanFlags ?? []), 'json', 'help', 'quiet', 'force']);
      for (const f of flags) expect(declared.has(f), `${name} --${f}`).toBe(true);
    }
  }, 30_000); // imports every command module; slow under machine load
});
