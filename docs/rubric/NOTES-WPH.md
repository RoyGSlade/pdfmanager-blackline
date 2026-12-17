# WPH Harness notes

## What exists
- `eval/bands.json`: 0-5 mapping per goal, from the sheet anchors (rule in its `_notes`; assumed numbers flagged ASSUMED). Written before any feature was scored.
- `eval/harness/`: core (context, CLI runner, records), metrics, degrade (blur/skew/speckle/bleed/low DPI, fixed seeds), recipes, formutil, robust, `commands.py` (the only place that knows CLI command names), 36 modules in `cases/`.
- `eval/ground_truth/SCHEMA.md` + `eval/harness/ground_truth.schema.json` + `validate_gt.py`: the format the ground-truth agent fills. sha256 mismatch means NoGroundTruth.
- `eval/run.py --all | --goal NEWS-01 | --corpus DIR | --run-id X`; writes results.json, results.csv (export schema), rollup.csv.
- Tests: `~/Desktop/pdfmanager-eval-venv/bin/python -m pytest eval/tests` (15 tests; pytest was pip-installed into the eval venv).

## Statuses
Blocked (CLI command missing; matched by "unknown command"/"not implemented" in output, score 0), NoGroundTruth (file missing, invalid, sha mismatch), Failed (ran but crashed, timed out, no output, or below the goal's pass score), Passed. A measured result below threshold 2 scores 1; 0 is only for the three non-measured states.

## Command contract (commands.py; update when features land)
`npm run --silent cli -- <command> <input> --out <file>` (or `--outdir`). Guessed names for features that do not exist yet: ocr, searchable, read, blocks, tables, reflow, clean-text, tts, docx, bookmarks, split, clean, redact, fillable, form-schema, convert, flatten, metadata, index-group, index-viewer, parquet. Batch uses the real `batch <command> <dir> --out <dir>`. Output shapes the tests accept are documented in the module docstrings and parsers (blocks JSON, tables CSV/JSON, split index.json, manifest.csv, form-schema JSON, metadata JSON).

## Design choices worth challenging
- Scan tests (NEWS-01/02, MAN-01/03/06 inputs, RES-04, MISC-01/03/04) feed pages with every text operator stripped (`ctx.subset(strip_text=True)`), so the hidden Internet Archive layer cannot give a pass without real OCR.
- Pages are subset into small PDFs to keep OCR runs short; page-number tests (BOOK-06, MAN-04) use the full file.
- FORM-02 uses pdf.js inside headless Chromium (annotationStorage + saveDocument) as the independent browser, not PDFManager's UI. Self-check: the original fillable IRS W-4 round-trips 48/48. Uses an installed Chromium from ~/.cache/ms-playwright (the venv's Playwright wants a build that is not installed; no downloads made).
- FORM-04/MAN-06 leak audits: text layer (pypdf + pdftotext) and OCR re-read with tesseract.js via `ocr_probe.mjs` (library only, no PDFManager code).
- FORM-01/02/03/06 flatten the original fillable form first (drop AcroForm, XFA, widgets); truth boxes come from the original with pypdf.
- Anchor numbers the sheet does not give are ASSUMED in bands.json for review.

## Measured baseline (run baseline-main, commit in results.json)
Total 0 / 430: 26 NoGroundTruth (ground truth not written yet), 10 Blocked (no CLI command yet). Robustness over corpus-damaged with `analyze --json`: 30/30 clean errors, no hang, crash or stack trace, 44 s whole run.

## Not done / limits
- Metric code for the 30-odd goals was exercised only through unit tests and the missing-feature paths; each recipe will meet real CLI output for the first time when features land, expect parser fixes in round 1.
- BOOK-02 OOV uses /usr/share/dict/american-english (old spellings inflate it; reported, not scored).
- No second determinism run for MISC-05; NEWS-06 runs batch twice.
- No new npm dependencies.
