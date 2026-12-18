import { expect, test } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';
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
  // Source modules are only served by Vite's dev server, so this test starts its own on a free port: it then runs the
  // same way whether the suite is pointed at a dev server or at the production build (as CI does).
  const server: ViteDevServer = await createServer({ server: { port: 0, host: '127.0.0.1', strictPort: false }, logLevel: 'error' });
  await server.listen();
  const url = server.resolvedUrls?.local[0];
  if (!url) throw new Error('vite dev server gave no local URL');
  try {
    await page.goto(url);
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
  } finally {
    await server.close();
  }
});
