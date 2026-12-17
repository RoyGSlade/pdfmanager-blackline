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

## Reviewer round 1 (REVIEW-PHASE0.md points 1-4)

### Bands changed (every one; no other band touched)
- NEWS-01: threshold 4 from 0.055 to 0.05. Reason: sheet pass column says "Pass >= 4 (CER < 5%)".
- BOOK-02: new cap `unjoined_soft > 0 -> max score 4` (reviewer: capped at 4 if any ground-truth soft hyphen is left unjoined). Thresholds unchanged (1: 0.60 / 3: 0.90 / 5: 0.97); the metric under them changed (see below).
- MAN-06 and FORM-04: new cap `kept_revisions > 0 -> max score 2` (an output that keeps earlier revisions is a failure; both goals pass at 5). Thresholds unchanged. `measure` text updated for the three leak checks.

### Point 1 audit: stated numbers the bands ignore
Read the sheet "Pass/Fail Threshold & Notes" column for all 36 goals and every `expected_pass_condition` in rubric.json. The pass column carries a number only for NEWS-01 (changed). The other pass cells are "Pass >= N" scores; the numbers in the expected_pass_condition column (for example ">=95%", "SSIM >= 0.96", "tau >= 0.90") are the anchor-5 values, which the bands already use as threshold 5; they are not pass-level numbers (pass is score 3, 4 or 5), so no further band was changed. Reviewer to confirm that reading; the alternative (pass at the anchor-5 number for every goal) would collapse thresholds 4 and 5 and was not applied.

### Point 2: n and LOW-N
- Every record carries `n` (field in results.json, and "n=N" first in notes). Blocked/NoGroundTruth records say n=0. A measured record with n < 20 also says LOW-N and has `low_n: true`.
- run.py roll-up: `low_n` column in rollup.csv (goal ids with n), a LOW-N column in the printed table and a summary line.
- What n counts: snippets, phrases, codes, entries, table cells, form lines, values, math tokens, figures/charts, anchors (reading order), headings, steps+callouts, pages compared (SSIM goals), files (NEWS-06, MISC-05), words (BOOK-02).
- BOOK-02 rescored: clean-word rate over transcribed passages: the passage is located in the output, then jiwer word alignment gives words reproduced / ground-truth words (case and punctuation ignored, true hyphens kept inside the word, so "Fong- whang" is a miss). Hyphen-site accuracy, unjoined_soft count and OOV rate are secondary. Ground-truth shape (SCHEMA.md and ground_truth.schema.json edited, additive): optional file-level `passages: [{id, page, text}]` next to `items`. A file without `passages` (today's thin key) is scored on the `joined` word of each hyphen item and is LOW-N; with passages totalling 1,500+ words per book it is a full run. The curator fills `passages`; no harness change needed. Tested on both shapes.

### Point 3: redaction leak checks (MAN-06, FORM-04)
New `eval/harness/leakcheck.py`, reported separately as `leaked_text_layer`, `leaked_ocr`, `leaked_objects`, `leaked_earlier_revisions`, `kept_revisions`:
1. text layer (pypdf + pdftotext), 2. OCR re-read (tesseract.js), 3. every object of the output via pikepdf: all numbered objects including those in object streams, trailer/Info, XMP, form values, annotations, outlines, decoded streams (kerning-split TJ arrays, hex and UTF-16 strings handled), embedded files and embedded PDFs recursively, 4. revisions: more %%EOF than the file's expected count (1, or 2 if linearized) means kept earlier revisions; each earlier revision is cut at its %%EOF and searched too. A term leaks if any check finds it (union, stricter than the old max of two). Kept revisions cap the score at 2.
Not covered: text drawn with a font whose encoding is a custom subset CMap (only OCR sees it), and encrypted outputs (pikepdf cannot open without the password; reported as no objects found, so such an output should be treated as suspect by the reviewer).

### Point 4: image-only inputs
- `strip_text_layer` (v2) now removes BT..ET in page content and recursively in every Form XObject, drops the trailer ID and saves with a deterministic ID; `Ctx.image_only(name, pages)` (= `subset(strip_text=True)`) refuses (Failed) if any text extractor (pypdf or pdftotext) still finds a word character, and notes "input image-only" in the record. Cached under eval/.cache/subsets (gitignored), key includes the strip version.
- NEWS-02, RES-04, MISC-04 already stripped; BOOK-05 did not and now does (probe words for search recall come from the untouched file, the CLI input is image-only); NEWS-04 now also gets an image-only input. Checked on the real corpus: NEWS-02, RES-04, MISC-04 and BOOK-05 inputs go from thousands of text characters to 0 and keep their page images.
- Already image-only before this round: NEWS-01, NEWS-03, NEWS-05, MAN-01, MAN-02, MAN-03, MISC-01, MISC-02, MISC-03. Deliberately NOT stripped: BOOK-01/02/03 (they test cleaning of an existing text layer), BOOK-04/06, MAN-04/05, RES-01/02/03/05/06, MAN-06 (redaction operates on the file's own text), forms, NEWS-06/MISC-05 (batch completion only).

### Tests
`eval/tests/test_round1.py`: 22 tests on generated PDFs (planted string in content stream, kerning/hex, XMP, Info, annotation, form value, object stream, embedded file, incremental update, linearized control; hidden text layer incl. Form XObject; determinism; cache; refusal; BOOK-02 thin and rich keys and the cap; n/LOW-N; roll-up; NEWS-01 band).

## Review round 1 (redaction)
Source: REVIEW-R1-REDACTION.md, HARNESS section. The WP5 redactor left original page images in the output, and the old fixtures only used text-layer input, so MAN-06 and FORM-04 would have scored this bug a 5. Any earlier MAN-06 or FORM-04 score is void.

- New fifth leak signal `leaked_embedded_images` (eval/harness/imgleak.py, wired through `leakcheck.audit` / `embedded_images`). Every image stream is taken straight from the output with pikepdf whether or not a page paints it: all indirect Image objects (so forms, patterns, annotation appearances, soft masks, thumbnails, objects in object streams) plus inline images parsed from every content-like stream. Each is decoded (pikepdf PdfImage to PIL; fallback: paint it alone on a one-image PDF and render with pypdfium2), OCR'd with `ocr_probe.mjs` (normal and inverted, small images upscaled) and searched for the terms. Reported next to the other five as `leaked_embedded_images`; part of the union that defines a leaked term.
- Undecodable images: `audit(..., undecodable_is_leak=True)` counts every term as leaked ("cannot prove clean"). The scanned variants set it (a pixel redaction was certainly needed there); the text-layer variants only report the count.
- Scanned variant (`imgleak.scanned_cached`): each tested page rendered with pypdfium2 at 200 dpi into an image-only PDF (lossless Flate RGB, no text, deterministic id), cached under eval/.cache/scanned/ keyed by content, pages and dpi. The keyword or PII exists only in the page image.
- Scoring of the two variants: each variant scores as before (min of leak-free rate and hit recall; FORM-04: min of recall and 1 - leak rate); the test score is the WORSE of the two. Leak counts of both variants are summed into the reported keys, so any leak cap on those keys fires if either variant leaks. A variant where the CLI writes no file (refused) scores 0: nothing was redacted. FORM-04 also reports `pii_recall_text/scanned` and `leak_rate_text/scanned`.
- Two fixture fixes found on the way: (1) FORM-04 `inject` used to draw the PII underneath the form content, where the IRS header artwork covered it, so a rendered copy did not show it; it is now drawn on top on a white strip. (2) The object scan flagged numeric terms (EIN/SSN squash to 9 digits) inside embedded font programs, whose tables contain the run 0123456789; font programs (/Length1-3, Type1C, CIDFontType0C, OpenType) are now skipped by the object scan. Also fixed a crash on boolean indirect objects (`pdf.objects` yields Python bools).
- Tests: eval/tests/test_redact_images.py (unpainted original JPEG with a planted SSN flagged; inline image flagged; image in a form XObject / annotation appearance flagged; clean output passes; no-image PDF passes; undecodable image unproven only when a pixel redaction is expected; scanned variant image-only and deterministic; font digit table not a leak).
- Not done here: commands.py wiring (other agent). While wiring was missing I ran the goals with a temporary local edit (`--keywords-file`, `--pii all`), reverted, not committed.
