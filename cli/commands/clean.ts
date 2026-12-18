import fs from 'node:fs';
import path from 'node:path';
import { cleanPdf } from '../../src/engine/imaging/clean';
import type { PlatformCanvas } from '../../src/engine/platform/types';
import { PdfOpenError } from '../../src/engine/platform/types';
import { intFlag, parsePageRange, stringFlag } from '../lib/args';
import { readInput } from '../lib/files';
import { sha256Hex } from '../lib/runlog';
import { CliError, type CliCommand, type CommandContext, type FileResult, type FileRunOptions, type ParsedArgs } from '../lib/types';

const USAGE = `pdfmanager clean <pdf> --out <file.pdf> [--pages 1-3] [--dpi 300] [--min-skew 1] [--quality 86] [--force] [--json]

Straightens and tidies scanned pages without damaging figures.
  - born-digital / vector pages and pages made of several image layers: copied untouched
  - single-image scans that are level (skew below --min-skew degrees, default 1), free of speckle and compact: original image kept byte for byte
  - level, speckle-free gray-looking JPEG scans are re-encoded only when that is at least 25% smaller (oversized scans)
  - pages that carry a hidden text layer keep it (new image underneath, text in place); a skewed page with a text layer is left as is and the output says so
  - single-image scans that measure skewed or speckled: rotated level (angle measured to about 0.02 degrees, big dark edges and photos ignored),
    speckle removed when the page measurably has it, re-written at the scan's own resolution. 1-bit scans stay
    1-bit for text, with photo / halftone boxes kept as gray JPEG on top; gray and colour-source scans become one 8-bit image (JPEG)
  - --force re-writes every single-image scan regardless (whitens the paper); not needed, the page decides
An existing hidden text layer on a re-written page is dropped; run \`searchable\` afterwards to add a new one.
Rotated pages (/Rotate) are left untouched. Prints one line per run, or JSON with --json.`;

async function encodeJpeg(canvas: PlatformCanvas, quality: number): Promise<Uint8Array> {
  const c = canvas as unknown as { toBuffer(type: 'image/jpeg', quality: number): Buffer };
  return new Uint8Array(c.toBuffer('image/jpeg', quality));
}

async function run(ctx: CommandContext, input: string, outPath: string, flags: ParsedArgs['flags']) {
  const bytes = readInput(input);
  const spec = stringFlag({ flags }, 'pages');
  const result = await cleanPdf(ctx.platform, bytes, {
    dpi: intFlag(flags, 'dpi', 300, 100, 600),
    quality: intFlag(flags, 'quality', 86, 10, 100),
    minSkewDeg: flags['min-skew'] === undefined ? undefined : Number(stringFlag({ flags }, 'min-skew')),
    force: flags.force === true,
    pages: spec ? parsePageRange(spec) : undefined,
    encodeJpeg,
  });
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(outPath, result.bytes);
  return { result, sha256: sha256Hex(bytes) };
}

const command: CliCommand = {
  name: 'clean',
  booleanFlags: ['force', 'json'],
  summary: 'Deskew and tidy scanned pages, keep figures and vector pages intact',
  usage: USAGE,
  outputExtension: '.pdf',

  async run(ctx) {
    const [input, ...extra] = ctx.args.positionals;
    const out = stringFlag(ctx.args, 'out');
    if (!input || extra.length || !out) throw new CliError(`Give one PDF and --out <file.pdf>.\n\n${USAGE}`, 2);
    if (path.resolve(out) === path.resolve(input)) throw new CliError('--out must not be the input file.', 2);
    const { result } = await run(ctx, input, out, ctx.args.flags);
    const counts: Record<string, number> = {};
    for (const p of result.pages) counts[p.action] = (counts[p.action] ?? 0) + 1;
    if (result.pages.some(p => p.action === 'failed')) {
      ctx.note(result.pages.filter(p => p.action === 'failed').map(p => `page ${p.pageNumber}: ${p.note}`).join('\n'));
    }
    if (ctx.args.flags.json === true) {
      ctx.out(JSON.stringify({ file: path.basename(input), bytesIn: result.bytesIn, bytesOut: result.bytesOut, pages: result.pages }, null, 2) + '\n');
    } else {
      ctx.out(`${path.basename(out)}: ${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(', ')}; size x${(result.bytesOut / result.bytesIn).toFixed(3)}\n`);
      for (const p of result.pages) {
        if (p.action.startsWith('rerastered')) ctx.out(`  page ${p.pageNumber}: rewritten (${(p.reasons ?? []).join(', ') || 'forced'}${p.skewDeg ? `, ${p.skewDeg.toFixed(1)} deg` : ''})${p.note ? `; ${p.note}` : ''}\n`);
        else if (p.note && p.action !== 'failed') ctx.out(`  page ${p.pageNumber}: left as is; ${p.note}\n`);
      }
    }
    return result.pages.some(p => p.action === 'failed') ? 1 : 0;
  },

  async runFile(ctx, input, options: FileRunOptions): Promise<FileResult> {
    const started = Date.now();
    const res: FileResult = { input, sha256: '', status: 'ok', outputs: [], ms: 0 };
    try {
      if (!options.outPath) throw new CliError('clean needs an output path.', 2);
      const { result, sha256 } = await run(ctx, input, options.outPath, options.flags);
      res.sha256 = sha256;
      res.outputs.push(options.outPath);
      res.stats = { pages: result.pages.length, rerastered: result.pages.filter(p => p.action.startsWith('rerastered')).length, sizeRatio: Math.round((result.bytesOut / result.bytesIn) * 1000) / 1000 };
      const failed = result.pages.filter(p => p.action === 'failed');
      if (failed.length) { res.status = 'error'; res.error = `${failed.length} page(s) failed: ${failed[0].note}`; }
    } catch (e) {
      res.status = 'error';
      res.error = e instanceof CliError || e instanceof PdfOpenError ? e.message : `Unexpected problem: ${(e as Error).message}`;
    }
    res.ms = Date.now() - started;
    return res;
  },
};

export default command;
