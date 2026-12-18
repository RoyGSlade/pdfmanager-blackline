import { expect, test } from '@playwright/test';
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';

// The engine must load in a browser: no module under src/engine may touch a Node global (process, Buffer, require, __dirname)
// while it is being imported. This imports every engine module through Vite in a real page and fails if any import throws.
// Excluded: tests, fixtures made with the Node canvas, and the Node platform itself (imported only by Node code).

const root = path.join(process.cwd(), 'src', 'engine');
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return name === '__tests__' ? [] : walk(full);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [full] : [];
  });
}
const SKIP = new Set(['doc/testFixtures.ts', 'platform/node.ts']);
const modules = walk(root).map(f => path.relative(root, f).split(path.sep).join('/')).filter(f => !SKIP.has(f) && !f.endsWith('.d.ts')).sort();

test('every engine module imports in a browser without throwing', async ({ page }) => {
  test.setTimeout(120_000);
  const pageErrors: string[] = [];
  page.on('pageerror', e => pageErrors.push(e.message));
  await page.goto('./');
  const failures = await page.evaluate(async (list: string[]) => {
    const bad: string[] = [];
    for (const m of list) {
      try { await import(/* @vite-ignore */ `/src/engine/${m}`); } catch (e) { bad.push(`${m}: ${(e as Error).message}`); }
    }
    return bad;
  }, modules);
  expect(modules.length).toBeGreaterThan(50);
  expect(failures).toEqual([]);
  expect(pageErrors).toEqual([]);
});
