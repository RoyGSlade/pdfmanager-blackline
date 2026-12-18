# Rubric build-out plan

Planner: Fable. Builders: Sonnet agents on Bulldozer. Reviewer: Fable.
Written 2026-12-17 from Donaven's Drive folder "pdfmanager data".

## Goal

Score as high as honestly possible on the 36 goals in `eval/rubric.json`
(430 weighted points, six document categories), measured by an automated
harness on the Drive test corpus, and ship every capability inside PDFManager
itself: the browser app and a command line tool that share one engine.

"Max score" means measured score. A number nobody can reproduce is worth
nothing, so the harness, the ground truth and the scoring bands are owned
separately from the feature code (see "Scoring honesty").

## What exists today (main at e4a1062)

React 19 + TypeScript + Vite, pdf-lib, pdfjs-dist, tesseract.js (bundled
English model). Browser only. It can: view and reorder pages, fill and flatten
AcroForms, repair old forms, rebuild a form into HTML or a fillable PDF, read
simple tables into CSV/XLSX, and OCR a page for those two features.

It cannot yet: write a searchable text layer, work out reading order across
columns, classify page regions, strip running headers, extract real data
tables, write DOCX, add bookmarks, split by section, truly redact, detect form
fields on a flat page, run in batch, or run without a browser. Estimated
current score on the rubric: under 40 of 430 (FORM-02 and FORM-06 partly).
This is an estimate, not a measurement; phase 0 produces the measured baseline.

## Findings that change the work

1. **30 of the 83 corpus PDFs are cut off.** They end mid-file with no
   trailer (`drive_copy = cut_off` in `eval/corpus_manifest.csv`). The copies in Drive have the sizes the
   manifest lists, so the cut happened when the corpus was gathered, not in
   transit. 19 of the 36 test cases name at least one cut file, and for 9 of them
   every sample file is cut.
   Plan: Bulldozer downloads the full originals from the manifest's source
   links into `corpus-full/`. The cut copies are kept as `corpus-damaged/` and
   become a robustness test: PDFManager must refuse or salvage them without
   crashing (a "Recover pages from a damaged PDF" tool is added in WP1).
2. **The IRS forms are already fillable** (AcroForm + XFA). FORM-01 asks for
   flat to fillable, so the harness flattens each form first and uses the
   original's own field boxes as ground truth for detection.
3. **Most scans already carry a hidden text layer** from Internet Archive or
   Google Books. PDFManager's OCR must not copy it. OCR output comes from the
   page image only; the old layer is removed when a new one is written.
4. **No ground truth ships with the corpus.** It has to be curated (below).

## Architecture decisions

- **One engine, two shells.** All new logic goes in `src/engine/` as pure
  TypeScript with no DOM access. A small platform layer
  (`src/engine/platform/`) supplies canvas, PDF.js and Tesseract for the
  browser (existing code) and for Node (`@napi-rs/canvas`, pdfjs legacy build,
  tesseract.js node worker). The React app and the CLI call the same functions.
- **CLI:** `cli/pdfmanager.ts`, run as `npx pdfmanager <command>`. One
  subcommand per capability plus `batch`. Exit code 0 only on full success;
  JSON log per run; deterministic output (no timestamps inside outputs unless
  asked, stable ordering, fixed seeds).
- **Privacy rule stays.** No network calls from the app or the CLI. No cloud
  OCR. Models and wasm are bundled. Optional local Ollama stays optional and
  off by default and is never needed for a rubric score.
- **Document model.** `src/engine/doc/model.ts` defines the shared shapes:
  `PageImage`, `Word` (text, box, confidence, baseline), `Line`, `Block`
  (type, box, lines, reading index), `Region` types (masthead, headline, body,
  ad, table, figure, caption, footnote, header, footer, pageNumber,
  classified, callout), `DocumentAnalysis`. Every work package reads and
  writes these shapes. WP0 owns the file; others propose changes through WP0.
- **Outputs never mutate inputs.** Same proof rule as the existing exporter.
- **Dependencies:** pure JS/wasm only, MIT/Apache/BSD licensed, bundled, no
  postinstall downloads. Candidates: `@napi-rs/canvas` (CLI only),
  `hyparquet` (parquet), `fflate` (already present; DOCX/EPUB zip). DOCX is
  written directly as OOXML; no heavy office library.

## Scoring honesty

- `eval/` is owned by the harness agent. Feature agents may not edit
  `eval/ground_truth/`, `eval/rubric.json`, `eval/bands.json` or test
  assertions. The reviewer diffs these paths every round.
- `eval/bands.json` turns each metric into a 0 to 5 score. It is written once
  from the sheet's anchors before any feature is scored, and reviewed by Fable.
- Ground truth is made from the page images, never from PDFManager's own
  output: an agent that is not building the feature under test transcribes
  sampled regions by reading rendered crops, and Fable spot-checks a sample of
  every file. Where an independent source exists it is used instead (IRS field
  boxes, NASA NTRS citation records, the PDF's printed page numbers).
- Each ground-truth file records who made it, from which page and crop, and
  the corpus file's SHA-256.
- Results are labelled measured or unverified. A score that looks too good is
  re-derived by hand on three samples before it is reported.

## Work packages

Each package owns its folders. Agents work in separate git worktrees on
branches `wp/<name>` cut from the integration branch
`claude/project-thread-9qje7m`, commit small, and the orchestrator merges.
Every package ships: engine code, unit tests on generated fixtures (no corpus
files in git), a CLI subcommand, and a note in `docs/rubric/NOTES-<wp>.md`
(what works, what does not, dead ends).

### Phase 0 (two agents in parallel, everything else waits on WP0)

**WP0 Foundation** owns `src/engine/platform/`, `src/engine/doc/`,
`src/engine/ocr/`, `cli/`.
- Node platform layer; prove an existing engine function runs under Node.
- `ocr/`: one OCR service for both shells: render page at chosen DPI, run
  Tesseract with page-segmentation mode passed in, return `Word[]` with
  boxes, confidence and baselines; worker pool sized to CPU cores.
- CLI skeleton with `analyze`, `batch` and the shared run log; `npm run cli`.
- `scripts/corpus.mjs`: verify corpus against the manifest (size, SHA-256,
  opens cleanly), list damaged files.
- Done when: `npx pdfmanager analyze <pdf> --json` works on a scan and a
  born-digital PDF under Node, unit tests and typecheck pass.

**WPH Harness** owns `eval/`.
- Python package `eval/harness` with one module per test case (36), using the
  libraries in the sheet's harness spec. Each test calls the CLI (or
  Playwright for FORM-02 and MISC-06), computes the metric, maps it through
  `bands.json`, and emits records in the sheet's export schema (`run_id,
  goal_id, test_case_id, score, status, metric_name, metric_value,
  latency_sec_per_page, notes`) as JSON and CSV, plus a category roll-up.
- Synthetic degradation suite from the spec (blur, skew, speckle,
  bleed-through, low DPI) with the listed guardrails.
- Ground truth curation as described above. This is the long pole; start it
  first and run it as its own sub-agent.
- `eval/run.py --all` and `--goal NEWS-01`. A test whose feature is missing
  reports status Blocked and score 0, never an exception.
- Done when: a full run completes on main's code and prints the baseline.

### Phase 1 (five agents in parallel)

**WP1 Imaging, OCR quality, searchable PDF** owns `src/engine/imaging/`,
`src/engine/searchable/`, `src/engine/recover/`.
Goals: NEWS-01, NEWS-02, BOOK-05, MAN-03, MAN-05, RES-04, RES-06, MISC-04.
- Preprocess for OCR only: deskew (projection profile or Hough, residual under
  0.5 degrees), despeckle, background and bleed-through normalisation, adaptive
  threshold, upscale tiny print to an effective 300+ DPI. The cleaned image
  feeds OCR; the visible page keeps its original pixels unless the user asks
  for the "clean" output.
- Column-aware OCR: segment into columns first (uses WP2's splitter when
  ready, own simple gutter finder until then), OCR each column as a block.
- Post-correction tuned for codes: keep alphanumeric IDs verbatim, resolve
  0/O and 1/l by context, never "correct" a token that matches an ID pattern.
- Searchable layer: add invisible text (render mode 3) positioned per word to
  the original page without re-encoding its image streams. Target at most
  1.1x size growth, SSIM 1.0 on the visible page, at least 95% phrase recall.
  Strip any earlier hidden layer first.
- Clean/optimise output for MAN-05 and RES-06: deskew and compress without
  binarising figures; detect figure regions and leave them grayscale; vector
  pages pass through untouched.
- Recover: rebuild the cross-reference table of a cut-off PDF and keep every
  page that is complete.

**WP2 Layout and reading order** owns `src/engine/layout/`,
`src/engine/reflow/`, `src/engine/textclean/`.
Goals: NEWS-03, NEWS-04, BOOK-01, BOOK-02, BOOK-03, MAN-01, RES-02.
- Page segmentation from word boxes plus ruled lines and whitespace rivers:
  columns, blocks, block type (the Region list above).
- Reading order: newspapers column by column within article boundaries
  (headline spans, rules, boxed ads); two-column papers with full-width
  title, abstract, tables, captions and footnotes placed logically.
- Book reflow: detect running headers, footers and page numbers by repetition
  across pages, drop them, join paragraphs across page breaks.
- Text cleanup: de-hyphenation across line ends using the bundled word list
  (keep true hyphens), long-s and ligature normalisation, quote and dash
  repair, with a before/after out-of-vocabulary measure.
- TTS stream: no page numbers, no orphan symbols, footnotes moved to the end
  of the chapter, roman-numeral references spoken sanely, sentence-safe chunks.
- Manuals: numbered steps and sub-steps kept in order with nesting; WARNING,
  CAUTION and NOTE blocks kept as callouts.
- Outputs: Markdown, HTML, plain text, and the block manifest JSON (NEWS-04).

**WP3 Tables and data** owns `src/engine/tables/`, `src/engine/data/`.
Goals: NEWS-05, MAN-02, RES-01, RES-05, MISC-01, MISC-02, MISC-03, FORM-03.
- Table finder for ruled and borderless tables; multi-row headers; cells keep
  signs, exponents, fractions and units; tables continued across pages.
- Dotted-leader and index-entry parsing (entry, sub-entry, page references).
- Alphabetical grouping with duplicate and gap report (MISC-03).
- Parquet reading (the three newspaper shards) into normalised records.
- Report metadata: title, authors, report number, date, abstract, lists of
  figures and tables, from born-digital and scanned NASA reports.
- Form schema: line number to label pairs (1a, 1b, 2 ...) for IRS forms.
- Outputs: CSV and JSON with a JSON Schema per record type.

**WP4 Structure and rebuild** owns `src/engine/outline/`,
`src/engine/split/`, `src/engine/docx/`, `src/engine/viewer/`.
Goals: BOOK-04, BOOK-06, MAN-04, RES-03, MISC-06.
- Heading and chapter detection (uses WP2 blocks; own heuristic until then).
- Bookmarks: nested PDF outline pointing at the exact page, plus TOC JSON.
- Section split: one PDF or Markdown file per section, index JSON, page
  ranges that add up to the whole document with no orphan pages.
- DOCX writer: headings, paragraphs, italics and bold, block quotes,
  footnotes, tables, images. Opens in python-docx and LibreOffice.
- Technical papers: Greek letters, sub and superscripts, operators kept as
  Unicode or LaTeX; an equation that can't be read cleanly goes in as a
  cropped image with a placeholder number. Numbered figures and tables kept.
- Index viewer: one self-contained HTML file with instant filter and page
  links, no network, no console errors.

**WP5 Forms and redaction** owns `src/engine/fielddetect/`,
`src/engine/redact/`, and may extend `src/engine/forms/`.
Goals: FORM-01, FORM-02, FORM-04, FORM-05, FORM-06, MAN-06.
- Flat page to fillable: find text slots, comb boxes and checkboxes from
  ruled lines and box shapes, name them from nearby labels, write a valid
  AcroForm with no overlapping widgets and no XFA.
- Round trip: generated forms fill, save and re-read in headless Chromium and
  in pypdf with every value intact, checkboxes included.
- True redaction: remove the matching text operators and any hidden text
  layer, remove annotations and form values under the box, rasterise the
  region when the glyphs are in an image, strip metadata copies, then verify
  by re-extracting text and by OCR of the output. A redaction that fails its
  own verification is not written.
- PII patterns: SSN, EIN, routing and account numbers, signature fields; plus
  keyword and regex targets; highlights and callout annotations.
- Fidelity: conversion and flattening leave the page background identical
  (SSIM at least 0.97, same page count and boxes).
- Batch flatten: filled forms to locked PDFs plus a values JSON per form.

### Phase 2 (one agent, after phase 1 merges)

**WP6 Batch and app** owns `cli/batch*`, `src/components/tools/**` additions,
`tests/e2e/`.
Goals: NEWS-06, MISC-05, and the app surface for everything above.
- Batch pipelines with provenance (source file, SHA-256, tool version,
  settings), summary CSV, per-file isolation so one bad file never stops the
  run, a page-level time budget, resumable.
- Merge, split and normalise mixed PDFs into searchable archives with an
  exact manifest (MISC-05).
- App: a Tools hub with Make searchable, Read as text, Extract tables,
  Bookmarks, Split, Export Word, Make fillable, Redact, Batch. Each tool is a
  thin panel over the engine function with progress, cancel, and a result
  proof. Playwright test per tool.

### Phase 3 Score, review, fix

1. Harness full run on Bulldozer. Scores exported to
   `eval/results/<run_id>/`.
2. Fable review in a separate checkout with the corpus: correctness review of
   the diff, harness tamper check, hand re-derivation of suspicious scores,
   and a sample of outputs read by eye per goal.
3. Fix rounds, one agent per failing goal group. Every round appends to
   `docs/rubric/ROUNDS.md`: why it was needed, why it could not have been
   right the first time, and what makes the next attempt a large step better.
4. Stop when a round raises the total by under 5 points or every goal is at 5.
5. Scores written back to the Drive sheet (Agent Score, Status, Notes) only
   after Fable accepts the run.

## Known risks (said now, not later)

- **OCR ceiling.** NEWS-01 asks for under 3% character error on 1890s
  microfilm and MISC-01/02 need tiny index print and census numerals. Bundled
  Tesseract may top out at 3 on these even with good preprocessing. We measure
  first. If the gap is the engine, the options are a better bundled model
  (larger download for users) or an optional local engine in the CLI. That is
  a product choice for Donaven, raised with numbers, not decided here.
- **FORM-01 on IRS layouts** (comb boxes, tiny checkboxes) is the hardest
  forms goal; 90% slot coverage with zero overlaps may take several rounds.
- **Speed.** NEWS-06 wants under 5 seconds a page; browser-grade OCR of a
  broadsheet at 300 DPI can exceed that. Column-parallel OCR is the plan.
- **Ground truth volume** bounds how trustworthy every OCR score is.

## Order and size

| Phase | Agents | Runs after |
| --- | --- | --- |
| 0: WP0, WPH | 2 Sonnet (+1 for ground truth) | corpus on Bulldozer |
| 1: WP1 to WP5 | 5 Sonnet in parallel | WP0 merged |
| 2: WP6 | 1 Sonnet | phase 1 merged |
| 3: score, review, fix | Fable review, Sonnet fixes | phase 2 |

Check machine load before starting each phase. Commit work-in-progress before
any long run.
