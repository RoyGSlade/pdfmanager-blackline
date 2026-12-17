# WP6 notes: batch pipelines and the app surface

Branch `wp/batch-app`. Numbers are "measured (own check)" on this shared 16-core machine (load average 20 to 30 from other agents during every run, so seconds are pessimistic), 2 OCR workers, sampled pages. They are NOT harness scores.

## What exists
- `cli/batch/` (library): `common.ts` (CSV, stable JSON, damage check, per-page budget), `read.ts` (one reading pass: OCR for scans, text layer for born-digital pages, page layout, `BudgetedOcr`), `pipeline.ts` (steps, provenance, resume), `archive.ts` (MISC-05).
- Commands: `pipeline`, `archive`; `batch` extended with `summary.csv` and `--resume` (see `docs/rubric/CLI-WP6.md`).
- App: `src/components/tools/` (`ToolsHub.tsx`, `ToolView.tsx`, `runners/tools.ts` with the nine tools). A "Tools" button on the home screen and in the workbench rail opens the hub; each tool is a card, then one panel: choose the PDF, a few options, run with progress and Cancel, then a result proof (headline, checks with pass/fail, numbers, table or preview, downloads). Phone first (single column, 44 px targets), two and three columns on wider screens.
- Tests: `cli/wp6.test.ts` (5 tests, generated fixtures: chaining, bad-file isolation, provenance, determinism, resume, time budget, archive exactness, batch resume), `tests/e2e/tools.spec.ts` (12 tests: hub on a phone viewport, one per tool, a refusal case, cancel).

## Measured (own check)
- NEWS-06 sample: folder of `hawaiian-gazette-1896-11-27` (8 pages) and `portsmouth-daily-times-1894-06-27` (4 pages) from corpus-full plus one damaged Hawaiian Gazette copy, `pipeline --pages 1-2 --workers 2` (steps recover, searchable, text, layout): 3 of 3 files complete, 6 pages read in 130.1 s = **21.7 s/page** (18.1, 19.4, 34.2, 25.7, 17.0, 13.2 s per page). The damaged copy had no end-of-file marker, was recovered (5 of 5 pages kept) and processed like the others. This is NOT under the 5 s/page anchor: the OCR engine itself costs 13 to 34 s on a broadsheet page with 2 workers (same as WP1 saw),; the share taken by layout and the 100 dpi evidence render was not separated out (unmeasured). Completion, isolation, provenance, determinism and the CSV are in place; speed is bounded by OCR, not by the batch code.
- Isolation: a folder with two unrecoverable cut files (FM17-71, nasa_20250000680) and one healthy newspaper: both cut files recorded as `error` ("No complete page could be saved"), the newspaper finished, run completed, exit code 1.
- Determinism: unit test runs the pipeline twice; `summary.csv`, the searchable PDF and `provenance.json` are byte-identical (only `run-log.json` and `timing.csv` carry times).
- MISC-05: the 12 index/catalog files of `corpus-full/index_cards_and_misc` (226 pages), `archive --max-ocr-pages 2`: 12 of 12 archived, 226 pages in, 226 out, 17 s. Merged with one damaged copy added and `--merge --split-every 60`: 13 inputs, 267 pages in, 267 out in 5 part files. Checked independently with pypdf: sum of `len(PdfReader(f).pages)` over the outputs = 267, every `manifest.csv` row's expected pages equals pypdf's count, every SHA-256 matches, `pages.csv` has 267 rows. (Those 12 files already carry a hidden text layer or are Google Books scans; with `--ocr missing` only the 4 Google Books style files get OCR, sampled to 2 pages here. A full OCR run of the scans was not done.)
- App (Chromium, Playwright, generated fixtures): all 12 tests pass; full suite 22 of 22 (`npx playwright test --workers=2`). Make searchable on a one-line scan in the browser: about 4 s including model load. The hub fits a 390 px wide screen without sideways scroll (screenshot `~/Desktop/pdfmanager-data/_screens/wp6-tools-hub-phone.png`).
- `npm run typecheck`, `npm run test:unit` (58 files, 485 tests), `npm run build` pass.

## Gotchas and dead ends
- **Cross-package edit (one line):** `src/engine/tables/pageWords.ts` `loadOps()` imported pdf.js with a variable specifier, which cannot be resolved in the browser ("Failed to resolve module specifier 'pdfjs-dist'"), so Extract tables failed in the app though it worked in Node. Changed the browser branch to a literal `import('pdfjs-dist')`; the Node branch is unchanged. WP3 owns that file: please keep the change.
- `browserPlatform` (WP0) had never run in a browser; it works as written (OCR, render, load).
- Object URLs for downloads must be created inside the effect: creating them in `useMemo` and revoking in the effect cleanup broke under React StrictMode (cleanup runs once at mount, the URL was already dead).
- Bare CLI flags eat the next word (`parseArgs` only knows json/help/quiet/force as booleans), so `--resume` and `--merge` must come after the folder or be written `--resume=true`. `cli/lib/args.ts` is shared, so it was left alone.
- Tesseract prints "Detected N diacritics" lines to stderr from its worker; not ours, not silenced.
- Cancel in the app stops waiting and closes the OCR workers; an engine call that is one big await (make fillable, redact) is abandoned rather than interrupted, so its CPU work finishes unseen.
- The page time budget cannot interrupt a page's CPU-bound render step; it abandons the page when OCR runs over and replaces the OCR readers.

## Not done / limits
- NEWS-06 speed anchor (<5 s/page) is not met for broadsheets; completion rate and the outputs are. Options for a later round: column-parallel OCR with more workers (the machine allows up to 4 per run), lower dpi (150 to 200) for the `text` step only, or sharing one OCR pass with `split`/`bookmarks` (today those two re-read the PDF; `--cache` shares the read between them but not with the searchable pass).
- `split` and `bookmarks` steps inside `pipeline` OCR a scan again (they use the WP4 reader). Not run on a corpus scan here.
- Pipeline `text` output uses the layout-based reflow of one OCR pass; text quality is whatever OCR gives (Hawaiian Gazette page 1 title block reads "Bawaitan Gazelle"); no ground-truth score claimed.
- The browser Batch tool zips results in memory: fine for a handful of files, not for hundreds of large scans. It has no resume (the CLI does).
- No keyboard shortcut or deep link for the Tools hub; it is a full-screen dialog (Escape closes it).

## Round lessons
1. Why a round was needed: the first Playwright run failed 9 of 12 tests. Why not right the first time: downloads (React StrictMode), a WP3 module that only breaks in a browser, and fixtures that did not match what the detectors accept (a flat form drawn with one underline per label is not a form the field finder recognises; its own fixture draws boxes and a write-on line). Next time: run each engine call in the browser once before building the panel around it, and borrow the owning package's test fixtures instead of drawing new ones.
2. Reading once and sharing it (one OCR pass for searchable, text and layout) was the only way to keep the chained pipeline from tripling the cost; build chained steps around a shared read from the start.

## New dependencies
None.
