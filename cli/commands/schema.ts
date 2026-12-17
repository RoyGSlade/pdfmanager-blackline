import fs from 'node:fs';
import path from 'node:path';
import { SCHEMAS, toJson } from '../../src/engine/data/outputs';
import { stringFlag } from '../lib/args';
import { CliError, type CliCommand } from '../lib/types';

const USAGE = `pdfmanager schema [record-type] [--out-dir dir]

Prints the JSON Schema (draft 2020-12) of an output record type, or with
--out-dir writes every schema as <record-type>.schema.json.
Record types: ${Object.keys(SCHEMAS).join(', ')}`;

const command: CliCommand = {
  name: 'schema',
  summary: 'Print the JSON Schema of a data output (tables, index, metadata, ...)',
  usage: USAGE,
  async run(ctx) {
    const [name] = ctx.args.positionals;
    const dir = stringFlag(ctx.args, 'out-dir');
    if (dir) {
      fs.mkdirSync(dir, { recursive: true });
      for (const [k, v] of Object.entries(SCHEMAS)) fs.writeFileSync(path.join(dir, `${k}.schema.json`), toJson(v));
      ctx.note(`wrote ${Object.keys(SCHEMAS).length} schemas to ${dir}`);
      return 0;
    }
    if (!name) { ctx.out(Object.keys(SCHEMAS).join('\n') + '\n'); return 0; }
    const s = SCHEMAS[name] ?? SCHEMAS[`pdfmanager.${name}`];
    if (!s) throw new CliError(`Unknown record type "${name}". Known: ${Object.keys(SCHEMAS).join(', ')}`, 2);
    ctx.out(toJson(s));
    return 0;
  },
};

export default command;
