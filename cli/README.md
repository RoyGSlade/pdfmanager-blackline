# pdfmanager CLI

```
npm run cli -- <command> [options]
npx pdfmanager <command> [options]
```

Runs the same engine code as the web app, under Node, with no network: PDF.js
(legacy build), `@napi-rs/canvas`, and the bundled Tesseract English model.

## Commands

| command | what it does |
| --- | --- |
| `analyze <pdf> [--pages 1-3] [--ocr auto\|force\|off] [--dpi 300] [--psm 3] [--workers N] [--json] [--out file]` | document model: page size, rotation, text layer, OCR words (points, origin top-left) |
| `ocr <pdf> [--format text\|markdown\|words\|json] [--pages 1-3] [--dpi 300] [--psm N] [--workers N] [--no-deskew] [--no-columns] [--no-correct] [--out file]` | OCR from the page images with preprocessing, column-aware blocks and code-aware correction |
| `searchable <pdf> --out file.pdf [--pages] [--dpi] [--workers] [--keep-existing-text] [--force]` | adds an invisible (render mode 3) text layer from OCR; images are not re-encoded; an earlier hidden layer is removed first |
| `clean <pdf> --out file.pdf [--pages] [--dpi 300] [--min-skew 1.5] [--quality 80] [--force] [--json]` | deskews skewed scans, never thresholds figures; level, layered and vector pages are copied untouched |
| `recover <pdf> --out file.pdf [--json]` | rebuilds a cut-off PDF and keeps every complete page |
| `batch <command> <dir> --out <dir> [command options]` | runs a command on every PDF in a folder; one result file per PDF plus `run-log.json` |

Exit code is 0 only on full success; 1 for failures (damaged PDF, missing
file, any failed file in a batch); 2 for usage errors. Errors print as one
`error: ...` line on stderr, never a stack trace. Results go to stdout (or
`--out`); progress notes go to stderr. Output files contain no timestamps and
are byte-identical across runs; only `run-log.json` carries times.

## Adding a command

Drop a file in `cli/commands/` that default-exports a `CliCommand`
(see `cli/lib/types.ts`). The registry loads every `*.ts` there at start-up,
sorted by name; no other file needs editing.

```ts
import type { CliCommand } from '../lib/types';
import { CliError } from '../lib/types';

const command: CliCommand = {
  name: 'mycommand',                       // typed after `pdfmanager`
  summary: 'One line for the help list',
  usage: 'pdfmanager mycommand <pdf> ...', // shown by --help
  outputExtension: '.json',                // only if you support batch
  async run(ctx) {
    const [input] = ctx.args.positionals;
    if (!input) throw new CliError('Give a PDF.', 2);
    const doc = await ctx.platform.loadPdf(new Uint8Array(fs.readFileSync(input)));
    ctx.out(JSON.stringify({ pages: doc.numPages }) + '\n');
    return 0;                              // 0 only on full success
  },
  // Optional, makes `batch mycommand` work: process one file, return a FileResult.
  async runFile(ctx, input, { outPath, flags }) { /* ... */ },
};
export default command;
```

Rules for commands: throw `CliError` for expected problems (plain message, no
stack); never call `process.exit`; never mutate the input; keep output
deterministic (sorted, no times); use `ctx.platform` for canvas, PDF.js and
OCR, and `createOcrService(ctx.platform, ...)` from `src/engine/ocr` for OCR.
Tests for a command go in `cli/*.test.ts` or beside the engine code.

## Run log

`batch` writes `<out>/run-log.json`: command, args, tool version, start time,
total ms, and per file `{ input, sha256, status, outputs, ms, error?, stats? }`.
