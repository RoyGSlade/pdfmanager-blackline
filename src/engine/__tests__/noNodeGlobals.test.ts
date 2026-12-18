import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// Engine modules run in the browser and in Node. They must not name a Node global or a Node module, so importing them can never throw in a page.
// (There is no ESLint in this repo; this is the lint rule. The browser import check is tests/e2e/engine-imports.spec.ts.)
const root = path.resolve(__dirname, '..');
const ALLOWED = new Set(['doc/testFixtures.ts', 'platform/node.ts']);

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap(n => {
    const f = path.join(dir, n);
    if (statSync(f).isDirectory()) return n === '__tests__' ? [] : walk(f);
    return /\.tsx?$/.test(n) && !/\.test\.tsx?$/.test(n) ? [f] : [];
  });
}
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
const FORBIDDEN: [RegExp, string][] = [
  [/\bprocess\.(env|versions|argv|cwd|platform|stdout|stderr|exit)\b/, 'process'],
  [/\btypeof process\b/, 'process'],
  [/\bBuffer\b/, 'Buffer'],
  [/\brequire\s*\(/, 'require'],
  [/\b__dirname\b|\b__filename\b/, '__dirname'],
  [/from ['"]node:|import\(['"]node:/, 'node: import'],
];

describe('engine modules are free of Node globals', () => {
  const files = walk(root).map(f => path.relative(root, f).split(path.sep).join('/')).filter(f => !ALLOWED.has(f));
  it('has files to check', () => expect(files.length).toBeGreaterThan(50));
  for (const f of files) {
    it(f, () => {
      const code = strip(readFileSync(path.join(root, f), 'utf8'));
      const hits = FORBIDDEN.filter(([re]) => re.test(code)).map(([, name]) => name);
      expect(hits).toEqual([]);
    });
  }
});
