// Dev tool (round 6): confusion table of detectKind over JSON dumps made by dump-laid-pages.ts.
// usage: npx tsx scripts/kind-table.ts <dumpDir> <list.txt of category/file lines> [-v]
import fs from 'node:fs';
import path from 'node:path';
import { detectKind, type KindPage } from '../src/engine/layout/kind';

const [dir, list, v] = process.argv.slice(2);
const table: Record<string, Record<string, number>> = {};
for (const line of fs.readFileSync(list, 'utf8').split('\n').filter(Boolean)) {
  const [cat, file] = line.split('/');
  const f = path.join(dir, file + '.json');
  if (!fs.existsSync(f)) continue;
  const d = JSON.parse(fs.readFileSync(f, 'utf8'));
  const pages: KindPage[] = d.pages.map((p: any) => ({ analysis: { width: p.width, height: p.height, words: p.words }, layout: { blocks: p.blocks }, evidence: { rules: new Array(p.rules), frames: new Array(p.frames) } }));
  const g = detectKind(pages);
  const key = g.label === g.kind ? g.kind : `${g.kind}(${g.label})`;
  (table[cat] ??= {})[key] = ((table[cat] ??= {})[key] ?? 0) + 1;
  if (v) console.log(cat.slice(0, 6), file.slice(0, 28).padEnd(28), key.padEnd(16), g.confidence.toFixed(2), g.reason, JSON.stringify(Object.fromEntries(Object.entries(g.features ?? {}).map(([k, x]) => [k, Math.round(x * 100) / 100]))));
}
console.log(JSON.stringify(table, null, 1));
