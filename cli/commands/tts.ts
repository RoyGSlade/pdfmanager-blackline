import fs from 'node:fs';
import path from 'node:path';
import { PdfOpenError } from '../../src/engine/platform/types';
import { buildTts, lintTts, toSsml } from '../../src/engine/reflow/tts';
import { intFlag, stringFlag } from '../lib/args';
import { readInput } from '../lib/files';
import { sha256Hex } from '../lib/runlog';
import { CliError, type CliCommand, type CommandContext, type FileResult, type FileRunOptions } from '../lib/types';
import { reflowFromFlags } from './reflow';

const USAGE = `pdfmanager tts <pdf> [--format txt|json|ssml] [--max-chars 1000] [--include-captions] [--kind auto|newspaper|book|paper|manual] [--pages 1-9] [--ocr auto|force|off] [--out file]

Text for read-aloud: prose only. Page numbers, running heads, captions, figures,
tables and ads are left out; symbols that a voice would read as noise are
removed; footnotes move to the end of their chapter under "Notes."; roman
numerals are spoken ("Chapter IV" -> "Chapter four", "Henry VIII" ->
"Henry the eighth"); quotes are balanced; text is cut into chunks that end on
sentence boundaries.
  --format   txt (default: paragraphs, blank-line separated) | json (chunks, lint, counts) | ssml
  --max-chars  longest chunk (default 1000)
  --include-captions  read figure captions too
Put the PDF path before the options.`;

async function ttsFromFlags(ctx: CommandContext, input: string, flags: FileRunOptions['flags']) {
  // speech keeps plain quotes and apostrophes: they are what the text says, and voices read them the same
  const run = await reflowFromFlags(ctx, input, flags, { curlyQuotes: false });
  const tts = buildTts(run.doc, { maxChars: intFlag(flags, 'max-chars', 1000, 100, 5000), includeCaptions: flags['include-captions'] === true });
  const lint = lintTts(tts);
  const format = stringFlag({ flags }, 'format') ?? 'txt';
  let text: string;
  if (format === 'txt') text = tts.text;
  else if (format === 'ssml') text = toSsml(tts);
  else if (format === 'json') {
    text = JSON.stringify({ file: path.basename(input), kind: run.kind, textSource: run.textSource, pagesRead: run.pagesRead, chapters: tts.chapters, notesMoved: tts.notesMoved, skipped: tts.skipped, lintIssues: lint, chunkCount: tts.chunks.length, chunks: tts.chunks }, null, 2) + '\n';
  } else throw new CliError('--format must be txt, json or ssml.', 2);
  return { text, tts, lint, run };
}

function writeFile(text: string, outPath: string, ctx: CommandContext) {
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(outPath, text);
  ctx.note(`wrote ${outPath}`);
}

const command: CliCommand = {
  name: 'tts',
  booleanFlags: ['include-captions'],
  summary: 'Text-to-speech stream: clean prose in sentence-safe chunks',
  usage: USAGE,
  outputExtension: '.txt',

  async run(ctx) {
    const [input, ...extra] = ctx.args.positionals;
    if (!input || extra.length) throw new CliError(`Give exactly one PDF.\n\n${USAGE}`, 2);
    const { text, lint } = await ttsFromFlags(ctx, input, ctx.args.flags);
    const out = stringFlag(ctx.args, 'out');
    if (out) writeFile(text, out, ctx); else ctx.out(text);
    if (lint.length) ctx.note(`tts lint: ${lint.length} issue(s), first: ${lint[0].rule} ${lint[0].detail}`);
    return 0;
  },

  async runFile(ctx, input, options): Promise<FileResult> {
    const started = Date.now();
    const out: FileResult = { input, sha256: '', status: 'ok', outputs: [], ms: 0 };
    try {
      const { text, tts, lint } = await ttsFromFlags(ctx, input, options.flags);
      out.sha256 = sha256Hex(readInput(input));
      if (options.outPath) { writeFile(text, options.outPath, ctx); out.outputs.push(options.outPath); }
      out.stats = { chunks: tts.chunks.length, lintIssues: lint.length };
    } catch (error) {
      out.status = 'error';
      out.error = error instanceof CliError || error instanceof PdfOpenError ? error.message : `Unexpected problem: ${(error as Error).message}`;
    }
    out.ms = Date.now() - started;
    return out;
  },
};

export default command;
