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
| `clean <pdf> --out file.pdf [--pages] [--dpi 300] [--min-skew 1] [--quality 86] [--force] [--json]` | deskews skewed scans, never thresholds figures; level, layered and vector pages are copied untouched |
| `recover <pdf> --out file.pdf [--json]` | rebuilds a cut-off PDF and keeps every complete page |
| `bookmarks <pdf> --out <dir\|file.pdf> [--max-level 3]` | detect chapters/headings, write a PDF copy with nested bookmarks plus `<name>.toc.json` (WP4) |
| `split <pdf> --out <dir> [--format pdf\|md\|both] [--level 1-3]` | one PDF and/or Markdown file per section plus `index.json`; page ranges add up to the whole document (WP4) |
| `docx <pdf> --out <dir\|file.docx>` | editable DOCX (headings, emphasis, quotes, footnotes, tables, pictures, equations) plus Markdown and a report (WP4) |
| `index-viewer <pdf> --out <dir\|file.html> [--pdf-name x.pdf]` | one self-contained HTML index with instant filter and page-jump links, plus `<name>.index.json` (WP4) |
| `layout <pdf> [--pages 1-3] [--kind auto\|newspaper\|book\|paper\|manual] [--ocr auto\|force\|off] [--dpi 300] [--workers 2] [--blocks image\|words] [--no-image] [--out file.json]` | page layout: typed blocks (masthead, headline, body, ad, table, figure, caption, footnote, header, footer, pageNumber, classified, callout) with boxes in points, reading order and text, as a JSON block manifest |
| `reflow <pdf> [--format md\|html\|txt] [--kind ...] [--pages ...] [--ocr ...] [--page-markers] [--figure-markers] [--no-ads] [--no-clean] [--steps\|--no-steps] [--report file.json] [--out file]` | one reading stream: columns in order, running heads and page numbers dropped, paragraphs joined across columns and pages, hyphens repaired, ligatures and long s normalised; manuals keep numbered steps (nested) and WARNING/CAUTION/NOTE call-outs |
| `tts <pdf> [--format txt\|json\|ssml] [--max-chars 1000] [--include-captions] [--kind ...] [--pages ...] [--ocr ...] [--out file]` | text for read-aloud: no page numbers or symbol noise, notes moved to the chapter end, roman numerals spoken, sentence-safe chunks, built-in lint |
| `batch <command> <dir> --out <dir> [command options] [--resume]` | runs a command on every PDF in a folder; one result file per PDF plus `run-log.json` and `summary.csv`; `--resume` skips files already done with the same input hash and options |
| `pipeline <dir> --out <dir> [--steps recover,searchable,text,layout,bookmarks,split] [--pages] [--workers N] [--page-budget 120] [--resume] [--read-again] [--cache dir]` | batch pipeline (keeps a page's own usable text layer unless `--read-again`; reports pages kept, read and replaced): chains steps on every PDF in a folder, one OCR pass per page; per file a folder with the results and `provenance.json` (source, SHA-256, tool version, settings, output hashes); `summary.csv`, `timing.csv` (seconds per page), `run-log.json`; one bad file never stops the run; per-page time budget; resumable (WP6) |
| `archive <dir> --out <dir> [--merge [--name n]] [--split-every N] [--ocr missing\|all\|off] [--max-ocr-pages N]` | merge, split and normalise mixed PDFs into searchable archives; `manifest.csv` / `pages.csv` / `inputs.csv` / `manifest.json` account for every input page and are checked by reading the outputs back (WP6) |
| `tables <pdf> [--pages] [--source auto\|text\|ocr] [--out-dir dir]` | finds tables (borderless and ruled, multi-row headers, continued across pages) and writes JSON + one CSV per table |
| `index <pdf> [--pages] [--dedupe] [--out-dir dir]` | parses an index (entries, sub-entries, page refs, leaders, columns) and groups it A-Z with a duplicate and gap report |
| `catalog <pdf> [--pages] [--out-dir dir]` | reads numbered catalog items (heading, number, description, price, printed page) |
| `listing <pdf> [--pages] [--out-dir dir]` | reads dotted-leader listings and census tables into label + numbers rows |
| `metadata <pdf> [--pages 1-5] [--out-dir dir]` | report metadata: title, authors, report number, date, abstract, figure and table lists |
| `form-schema <pdf> [--pages] [--out-dir dir]` | form line numbers to labels (IRS 1040 schedules) |
| `parquet <file.parquet> [--out-dir dir] [--no-text]` | newspaper Parquet shard to page records and structured rows |
| `schema [record-type] [--out-dir dir]` | prints the JSON Schema of a data output |

**Pipeline: keeping a file's own text (round 6).** By default a scanned page that already carries a usable hidden text layer keeps it and is not read again; `--read-again` (app: "Read pages again") reads every scanned page with our reader and replaces the old layer. "Usable" means the layer looks like words (at least 10 words, at least 25% of them 2+ letters/digits, at least half its characters letters/digits, at most 10% junk characters); it is not a check that the text is correct. Known limits, from an independent check on unseen files (docs/rubric/NOTES-CHK-pipekeep.md): text-shaped garbage is kept; a layer from the wrong page or shifted on the page cannot be seen; dot-leader index and contents pages, equations and single-digit tables are read again when they need not be; Chinese/Japanese layers without spaces are read again; the 25% word floor sits close to real pages (lowest kept 0.254). On newspaper body text the archive layer and our reader are about equally accurate; on headlines and lead lines our reader was better on a small sample (8 snippets).

The data commands (`tables`, `index`, `catalog`, `listing`, `metadata`, `form-schema`, `parquet`) print JSON to
stdout, or with `--out-dir` write `<stem>.<command>.json` plus CSV/Markdown files. Every JSON output carries
`recordType` and `schemaVersion`, is checked against its JSON Schema before it is written (`--no-validate` to skip),
and is byte-identical across runs. Scans are read by OCR (`--workers 1-16`; default all cores but one, at most 12); a scan's hidden
text layer is never used. Full flags and outputs: `docs/rubric/CLI-WP3.md`.
| `make-fillable <pdf> --out <fillable.pdf> [--fields f.json] [--pages 1-3] [--ocr auto\|off] [--replace]` | flat form to fillable AcroForm: text slots, comb boxes and check boxes from ruled lines, boxes and labels; valid AcroForm, no XFA, no overlapping widgets |
| `fill <pdf> --out <filled.pdf> (--values v.json \| --synthetic) [--state s.json]` | writes answers into a fillable PDF and draws them; state JSON with the form's values afterwards |
| `roundtrip <fillable.pdf> --out <filled.pdf> [--values v.json] [--state s.json]` | types the values into the PDF.js form viewer in headless Chromium, saves from the browser and re-reads the file; exit 0 only if every value survived |
| `flatten <pdf> --out <flat.pdf> [--values v.json] [--values-out v.json]` | burns every form box into the page and removes the form (no AcroForm, no XFA, no widgets); values JSON of what the form held |
| `flatten-batch <dir> --out <dir> [--values dir\|file.json]` | flatten a folder of forms: `<name>.pdf` + `<name>.values.json` each, `summary.json`, `run-log.json` |
| `redact <pdf> --out <red.pdf> [--pii ssn,ein,id9,account,card\|all] [--keywords a,b] [--regex re] [--box p:x,y,w,h] [--signatures] [--report r.json]` | true redaction, verified by text extraction, string/stream scans and OCR; nothing is written if the proof fails |
| `annotate <pdf> --out <ann.pdf> [targets] [--mode highlight\|callout\|both] [--report r.json]` | highlight and/or callout annotations on keyword / pattern matches, with hit counts |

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
