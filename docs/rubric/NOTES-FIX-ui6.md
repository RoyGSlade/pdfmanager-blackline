# NOTES: round 6, app UI (branch wp/r6-ui)

Brief (Fable's ruling): (1) every scored engine tool must be reachable in the Tools hub; (2) a document-kind picker; (3) Playwright coverage; phone first.
Map: docs/rubric/APP-AUDIT.md. Labels below: measured = I ran it.

## What was done
1. Audit written (APP-AUDIT.md): 30 CLI commands, 23 scored. Before: 9 tools, 0 fully matching the CLI, 21 commands missing. After: 25 tools, 24 present, `pipeline` and generic `batch` partial, 4 unscored helpers not offered (fill, flatten-batch, roundtrip, schema).
2. New tools (all call the engine function the CLI calls, with the CLI defaults; plain labels):
   Tidy scans (clean, with the `--force` checkbox RES-06 needs), Rebuild a damaged PDF (recover), Check a PDF (analyze), Read as text (reflow: now with kind, format, markers, ads, clean), Read a scan (ocr), Read aloud text (tts), Page layout (layout), Index page (index-viewer), Read a form's lines / Read report details / Read a catalog / Read a listing / Read an index (form-schema, metadata, catalog, listing, index), Newspaper data file (parquet, takes `.parquet`), Flatten a form, Mark words (annotate), Archive.
   Changed to mirror the CLI: Make searchable (full reader, force / keep text / dpi / deskew / columns / correct), Extract tables (leader strip default, source, rules, records, JSON file), Bookmarks (full scan reader, max level, ocr, guesses), Split (md and level), Export Word (collectHeadings, options), Make fillable (`--ocr off`, fields JSON), Redact (regex, areas, whole word, keep metadata, verify, dpi), Batch (layout and bookmarks steps, kind, reflow text).
3. Kind picker: `src/components/tools/runners/kind.ts`. Select "What kind of document is it?" (Auto, Newspaper, Book, Paper or report, Manual or instructions) on Read as text, Page layout, Read aloud text, Batch. Auto shows the guess next to it ("Auto: looks like a book", from a quick look at up to 3 pages; scans say "decided when it is read"). The result page says what was used ("Auto: looks like a book" or "You chose a newspaper; Auto would have said a book"). guessKind is called once with its existing signature (`decideKind`); an optional `guessKindReason` export of `document.ts`, if the other agent adds one, is picked up if present and ignored if absent. My change to how the UI calls it is one call in `decideKind` and one in `previewKind`.
4. Hub: tools are grouped (Make searchable and tidy, Read and convert, Pull out data, Forms and privacy, Many files). ToolView got a select control, an `accept` type (parquet) and the preview hook.

## Finds
- The Tools hub (indeed the whole app) crashed on load in the browser at the base commit: `src/engine/outline/headings.ts` and `body.ts` read `process.env.PDFMANAGER_BODY_*` at module load, and a browser has no `process` ("process is not defined"). Introduced by the round-5 body-model commit (e9d9378). Every e2e test would have failed. Fixed without touching the engine files: `define` for the three keys in `vite.config.ts` (measured: app loads, 35 tools.spec + tools-r6 tests pass). Whoever owns outline/ may prefer a `typeof process` guard instead; either works.
- The app and the CLI ran different engine paths for the same goals (APP-AUDIT Part 4): searchable used the one-pass reader, Bookmarks did not use the full scan reader, Word used `detectHeadings`, Read as text had image evidence off, Extract tables did not strip dotted leaders. All six are now the CLI path. That means earlier "the app does the same as the CLI" claims were not true; the harness scores the CLI, so a user of the old app got different output for the same file.
- The harness `HINTS` table still records `ui_offered=False` for `--kind` and `--force`. With these controls that is no longer true. I did not edit eval/. Flipping it makes the hinted score official for those goals; that decision is the harness owner's.
- Harness note: with a repetitive generated page (the same words down every line) Auto guesses "newspaper" and the reflow repeats words in columns. Real text does not do this; I switched my fixtures to varied sentences. It shows that guessKind and column finding react to vertical word alignment, which is worth a held-out look by whoever owns layout.

## Dead ends and caveats
- `pipeline` is not matched: the CLI shares one OCR pass between searchable, text and layout, supports `split`, resume and cache. In the app Batch each step reads the page itself (slower on scans); no split step. Listed as partial.
- The data tools (form-schema, metadata, catalog, listing, index) copy the "build" mapping from `cli/commands/*.ts` into `more.ts` because the CLI keeps that code inside the command files. The two copies can drift. Cheap fix for a later round: move the five build functions into `src/engine/data/` and have both call them.
- The quick look for Auto reads the text layer only (no OCR), so for scans it cannot guess before the run; the result shows what was decided.
- Playwright was run against my own dev server on port 3101 (`PLAYWRIGHT_BASE_URL`), because port 3000 may be another agent's worktree and the config reuses an existing server.
- No new dependencies. No network calls added. eval/ untouched. Fixtures are generated (pdf-lib, testFixtures, the synthetic parquet fixture of the unit tests); nothing from the corpus.

## Numbers (measured)
- `npm run typecheck`: clean. `npm run test:unit`: 76 files, 680 tests pass.
- Playwright (`--trace off --workers 2`, capped 6 GB scope): tests/e2e/tools-r6.spec.ts 23 passed, 0 failed; tests/e2e/tools.spec.ts 12 passed, 0 failed (35 together in 50 s).
- Screenshots: /home/donaven/Desktop/pdfmanager-data/_tools/r6-ui/ hub-390.png, hub-desktop.png, read-as-text-390.png, read-as-text-desktop.png.

## Round questions
1. Why was this round needed? Scoring ran the CLI, but the product is the app; the app lacked 21 of the commands outright and ran a different engine path in 6 of the 9 it had, and a round-5 change stopped it from loading in a browser at all. Nobody had run the app end to end since that change, because the checks that gate a merge (typecheck, unit tests) never load the browser bundle.
2. Why could it not have been right the first time? The tools hub was written in round 3 as nine tools before most engine commands existed; later rounds added commands and options to the CLI only, and the harness (which drives the CLI) gave no signal that the app was falling behind. A node-only engine file reading `process.env` is invisible to node tests.
3. What makes the next attempt a large step better? (a) Every new CLI command or scored option must add its app tool in the same pull request, checked against APP-AUDIT.md. (b) The e2e spec that loads the hub should be part of the merge gate (it would have caught the crash in minutes). (c) Move the CLI's per-command build code into the engine so the CLI and the app cannot drift (listed above). (d) Have the harness read `ui_offered` from the real tool list instead of a hand-written claim.

---

# Part 2 (after the merge into claude/project-thread-9qje7m at 20c73c6)

Reviewer rulings: (1) fix the load crash properly, (2) one code path for the data builders, (3) Pipeline in the app. Merged the integration branch into wp/r6-ui first (fast-forward).

## 1. The engine reads no Node globals
- `process.env` reads removed from `src/engine/outline/headings.ts` and `body.ts`. The body-model switches are now options: `HeadingOptions.bodyModel` (default off), `bodySkip` (rule names), `bodyDebug`. `BODY_MODEL_DEFAULT` is gone. The CLI reads `PDFMANAGER_BODY_MODEL / _SKIP / _DEBUG` in `cli/lib/headingEnv.ts` and passes them in from bookmarks, split, index-viewer and the docx flow builder; with none set nothing is passed, so behaviour is unchanged. The app passes nothing.
- `typeof process` in `tables/pageWords.ts` (`loadOps`) removed too: the Node platform now calls `registerPdfOps(OPS)` when it loads pdf.js; the browser path imports `pdfjs-dist`. Node-only code stays in `platform/node.ts` (never imported by the app).
- vite `define` workaround removed.
- Enforcement, two ways (there is no ESLint in the repo, so no lint rule):
  a. `tests/e2e/engine-imports.spec.ts` imports every module under `src/engine` (except tests, `testFixtures.ts`, `platform/node.ts`) in a real page through Vite and fails if any import throws or the page reports an error. Measured: passes on the new code; with `export const X = process.env.PDFMANAGER_BODY_MODEL === '1'` appended to headings.ts it fails with "outline/bookmarks.ts, headings.ts, toc.ts, split/sections.ts, viewer/model.ts: process is not defined"; reverted, passes again.
  b. `src/engine/__tests__/noNodeGlobals.test.ts` (vitest, 145 cases): no engine file outside two allowed ones may name `process.*`, `typeof process`, `Buffer`, `require(`, `__dirname`/`__filename` or a `node:` import.
- Note for the next reader: my first run of the e2e used port 3101, where another agent's dev server (a different worktree) was already running; the check above is on my own port 3187.

## 2. One code path for the data builders
- New `src/engine/data/builders.ts`: `buildFormSchemaRecord`, `buildMetadataRecord`, `buildCatalogRecord`, `buildListingRecord`, `buildIndexRecord`, `buildTablesRecord`, `buildParquetRecord`. The CLI commands form-schema, metadata, catalog, listing, index, tables and parquet and the app's tools all call them. The copies in `more.ts` and `tools.ts` are gone.
- Measured: CLI output compared before and after on 12 command runs (catalog, listing, index (file and out-dir), metadata, tables, form-schema, three parquet shards, index-viewer, archive), 26 files, SHA-256 of every file identical ("BYTE-IDENTICAL").
- Harness goals re-run (run ids fx-ui6-*, deleted), identical to round 5: MISC-01 5 (entry_recall 0.9545, n=22); MISC-02 4 (numeric_cell_rate 0.9091, n=264); MISC-05 5 (manifest_accuracy 1.0, n=4); MISC-06 5 (link_validity 1.0, n=200); NEWS-05 1 Failed (row_recovery 0.0, n=321; same as round 5); RES-05 5 (metadata_f1 0.9125, n=2).

## 3. Pipeline in the app
- New tool "Pipeline" (`runners/pipeline.ts`): steps recover, searchable, text, layout, bookmarks, split; one shared reading pass for searchable, text and layout; provenance.json per file; summary.csv and timing.csv; resume.
- Resume uses IndexedDB (a browser cannot read an output folder): key = file SHA-256 + settings hash + app version; the finished outputs are stored with it and come back into the new zip. A change of settings is not a resume (tested).
- Not the same as the CLI, stated in APP-AUDIT.md Part 5: pages are read one at a time (no worker-thread pool), no `--cache` folder, no run-log.json, split folder naming. The reading pass is written twice (cli/batch/read.ts is tied to worker threads and node:os).
- Playwright: all steps on two files with one cut off; resume skips and still returns outputs; changed settings do not resume.

## Numbers (measured)
- typecheck clean; test:unit 77 files, 826 tests pass; Playwright on the merged branch, own port 3187, `--trace off`, 2 workers, capped scope: 48 passed, 0 failed (tools-r6 25, tools 12, engine-imports 1, plus the forms, smoke and spreadsheet specs).

## Round questions (this part)
1. Why was this round needed? The first fix hid the problem (a vite define) instead of removing its cause: engine code that reads the environment at import. And two parts of the earlier work copied code instead of sharing it (data builders, the pipeline), which let the app and CLI drift.
2. Why could it not have been right the first time? The brief was to make the tools reachable; the quickest safe fix to a crash that blocked all testing was the config line, and the CLI keeps its build code inside command files, so the copy was the cheap way to start. A global-reading module is invisible to Node tests, so nothing flagged it earlier.
3. What makes the next attempt a large step better? A browser-import test now fails the moment any engine module touches a Node global, and a vitest scan names the offender; builders live in the engine so a CLI change cannot skip the app; the audit lists the three remaining Pipeline differences in plain words, so the next step (move the per-page reading into the engine) is one task, not a hunt.
