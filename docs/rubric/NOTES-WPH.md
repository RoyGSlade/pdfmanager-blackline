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

## Wiring round (harness wired to the real CLI; WP1, WP2, WP3, WP4, WP5, WP6 merged)

Rules kept: bands, ground truth and rubric untouched; every change reads output, none relaxes a metric, band or pass condition. Run ids `wire-<GOAL>` (not committed; `eval/results/wire-*/` is in .gitignore). `commands.py` now has a `pick` glob so a command that writes a folder (tables, split, bookmarks, parquet) hands the test its one primary file; every command line puts the PDF first. 54 unit tests pass (`eval/tests/test_wiring.py` is new: parsers on synthetic outputs).

### Per goal (status after the wiring round; "n" and LOW-N as the harness reports them)
| goal | command | status | score | metric | n | LOW-N |
|---|---|---|---|---|---|---|
| BOOK-01 | `reflow --kind --format` | Failed | 2 | clean_flow=0.648874 | 37 |  |
| BOOK-02 | `reflow --kind --format` | Passed | 5 | clean_word_rate=0.976973 | 3561 |  |
| BOOK-03 | `tts --kind --format` | Failed | 1 | tts_cleanliness=0.623016 | 64 |  |
| BOOK-04 | `docx` | Failed | 1 | docx_fidelity=0.176923 | 13 | LOW-N |
| BOOK-05 | `searchable` | Failed | 2 | ssim=1.0 | 10 | LOW-N |
| BOOK-06 | `bookmarks` | Failed | 1 | bookmark_f1=0.0 | 6 | LOW-N |
| FORM-01 | `make-fillable` | Passed | 4 | field_f1=0.828319 | 278 |  |
| FORM-02 | `make-fillable` | Passed | 5 | roundtrip_match=1.0 | 179 |  |
| FORM-03 | `form-schema` | Passed | 5 | line_pairing=0.973684 | 228 |  |
| FORM-04 | `redact --pii --signatures` | Passed | 5 | pii_score=1.0 | 15 | LOW-N |
| FORM-05 | `flatten` | Passed | 5 | ssim=0.999883 | 7 | LOW-N |
| FORM-06 | `flatten --values-out` | Passed | 4 | flatten_match=0.989474 | 95 |  |
| MAN-01 | `reflow --kind --format` | Failed | 1 | step_accuracy=0.385714 | 36 |  |
| MAN-02 | `tables` | Failed | 1 | cell_exact_match=0.0 | 144 |  |
| MAN-03 | `ocr --format` | Failed | 2 | code_recall=0.568966 | 58 |  |
| MAN-04 | `split --format` | Passed | 4 | boundary_accuracy=0.833333 | 24 |  |
| MAN-05 | `clean` | Passed | 5 | figure_ssim=1.0 | 5 | LOW-N |
| MAN-06 | `redact --keywords-file` | Failed | 2 | redaction_score=0.578947 | 38 |  |
| MISC-01 | `catalog` | Passed | 4 | entry_recall=0.863636 | 22 |  |
| MISC-02 | `listing` | Failed | 1 | numeric_cell_rate=0.325758 | 264 |  |
| MISC-03 | `index` | Passed | 3 | group_quality=0.795837 | 186 |  |
| MISC-04 | `searchable` | Failed | 1 | query_recall=0.404762 | 42 |  |
| MISC-05 | `archive` | Passed | 5 | manifest_accuracy=1.0 | 4 | LOW-N |
| MISC-06 | `index-viewer` | Passed | 5 | link_validity=1.0 | 200 |  |
| NEWS-01 | `ocr --format` | Failed | 1 | cer=0.711657 | 35 |  |
| NEWS-02 | `searchable` | Failed | 1 | phrase_hit_rate=0.196721 | 122 |  |
| NEWS-03 | `reflow --kind --format` | Failed | 3 | kendall_tau=0.573453 | 133 |  |
| NEWS-04 | `layout --kind` | Failed | 1 | block_f1=0.051488 | 100 |  |
| NEWS-05 | `tables` | Failed | 1 | row_recovery=0.0 | 338 |  |
| NEWS-06 | `pipeline` | Passed | 4 | completion_rate=1.0 | 5 | LOW-N |
| RES-01 | `tables` | Failed | 3 | cell_exact_match=0.801688 | 237 |  |
| RES-02 | `reflow --kind --format` | Passed | 4 | kendall_tau=0.807406 | 50 |  |
| RES-03 | `docx` | Failed | 1 | symbol_fidelity=0.22 | 50 |  |
| RES-04 | `searchable` | Failed | 3 | term_recall=0.821429 | 28 |  |
| RES-05 | `metadata` | Passed | 4 | metadata_f1=0.748894 | 2 | LOW-N |
| RES-06 | `clean` | Passed | 5 | figure_ssim=1.0 | 7 | LOW-N |

Not wired because the CLI has no such flag: `--optimize` (BOOK-05), `--keep-vector` (RES-06), `--deskew-only` (DEGRADE:deskew) were dropped; `clean` copies vector pages untouched and never re-encodes level scans, `searchable` never re-encodes image streams. NEWS-06 uses `pipeline` (WP6); the earlier `batch ocr` wiring also measured Passed 4 (same cap). MISC-05 uses `archive` (WP6); before WP6 it was Blocked, then `batch searchable` gave manifest_accuracy 0 (no manifest.csv).

### Harness-side bugs found and fixed (reading output only)
- NEWS-04: `parse_blocks` took the `box` dict {x,y,w,h} as a 4-item box; now prefers `bbox` [x0,y0,x1,y1].
- Tables (NEWS-05, MAN-02, RES-01, MISC-02): `pdfmanager.tables` JSON has `header` plus cell objects; loader now builds header-row + cell text and ignores the sibling CSVs (same tables). `pdfmanager.listing` rows become [label]+values. The loader also accepts a single picked file.
- NEWS-05 parquet: records are in `pages[]`, not `records`.
- MAN-04: index keys are camelCase (`startPage`/`endPage`), index lives at `<out>/<name>/index.json`.
- RES-05: keys are camelCase (`reportId`, `reportNumber`); ground-truth date is a bare year ("1946") while the CLI gives `YYYY-MM`, so the date is compared at the precision of the ground truth (it was scored 0.5 for a correct year).
- MISC-01: catalog JSON is turned into lines "heading pageLabel number description price"; the ground truth is title case while the catalogue prints small capitals, so the entry match is case-blind (entry_recall 0.23 -> 0.86; the 0.23 was a case artefact, not OCR).
- MISC-03: entries are `heading` with `pages:[{text}]`. MISC-05: manifest columns `output_file`, `pages_expected`. batchcheck ignores `timing.csv` (wall-clock times by design) like `run-log.json`.
- RES-03: DOCX is scored; the sibling Markdown ($$LaTeX$$) is reported as `markdown_sibling_fidelity` only.
- leakcheck.py (owned by the redaction harness agent now): two bugs found while wiring FORM-04 and handed over as a patch rather than kept: `pdf.objects` yields plain `bool` for indirect booleans (AttributeError), and embedded font programs contain the byte run 0123456789 so a squashed 9-digit term (EIN, SSN2) matched 6 times by chance. That agent has since merged its own version; FORM-04 passes 5 on it.

### Feature gaps for a fix round (output lacks what the metric needs, or is just poor)
- NEWS-04 `layout` on image-only newspaper pages: F1 0.05 (labels masthead/headline/header all 0; boxes land in the wrong places, e.g. a masthead at x=44 where the print has it at x=270..880; text is OCR noise). Units match (points, 1205 x 1402 page).
- NEWS-01 `ocr`: CER 0.71 on the broadsheet snippets (guardrails: skew, speckle, low-DPI fail). NEWS-02 `searchable`: phrase hit rate 0.20, word-box IoU 0.22. MISC-04 0.40, MAN-03 code recall 0.57, RES-04 term recall 0.82 (score 3, below pass 4). Same OCR quality problem.
- BOOK-05 `searchable`: SSIM 1.0 but search recall 0.0 on both files; the first five pages are Google/library notice pages and the output text layer has only a few fragments (page 3-5 empty). Capped at 2 by the band.
- NEWS-05 / MAN-02: `tables` finds no table at all on the scanned page (0 tables in the tables JSON), so cell and row match are 0.
- MISC-02 `listing`: 99 rows on the page but most have no values (numeric cell rate 0.33); `tables` on the same input gives 0.41 (also score 1).
- MAN-01 `reflow --kind manual` on scans: no WARNING/CAUTION/NOTE call-out appears in the output at all (callout_preservation 0.0); step order 0.77.
- BOOK-01 `reflow`: header removal 0.92 but paragraph continuity 0.375. BOOK-03 `tts`: sentence integrity 0.36 (noise-free 0.89); footnote separation has no items measured.
- BOOK-04 `docx`: heading_score 0.04 (almost no ground-truth heading found as a Heading style; DOCX itself opens and renders). BOOK-06 `bookmarks`: F1 0 (headings found are other text, for example STATE PLANT BOARD where the book title is expected).
- RES-03 `docx`: DOCX symbol fidelity 0.22; the Markdown sibling gets 0.16 (equations as pictures/placeholder).
- NEWS-03 `reflow --kind newspaper`: tau 0.57, splice rate 0.20 (score 3, below pass 4). RES-01: cell exact 0.80 (score 3). MISC-03 passes at 3 (band pass 3).
- MAN-06 `redact`: for the 140-page handbook the CLI refuses and writes nothing on the text variant (exit 1, proof failed) and the scanned variant leaks two terms found by OCR inside embedded images (redaction agent's report).
- NEWS-06 `pipeline`: 24 s/page on this shared machine, so the band cap (5 requires < 5 s/page) holds it at 4. Deterministic, 5/5 outputs.

### Too-good results, checked
- MAN-05 and RES-06 SSIM 1.0: `clean` copies level/born-digital pages byte for byte, so these inputs never exercise the deskew path (n=5 and 7, LOW-N). The harness needs a skewed-scan input to measure the real feature; the DEGRADE:deskew case in NEWS-01 is the only skew test and it needs `clean` to deskew without a flag.
- FORM-04: output rendered and read by eye (five PII lines black-boxed, text layer empty, grep for the values finds nothing).
- BOOK-02 0.977 over 3,561 words and MISC-05 1.0 (manifest pages checked against the files on disk): not hand re-derived beyond the harness's own checks; spot-check recommended.

### Could not be wired
None blocked. FORM-02 uses the harness's own pdf.js round trip, not the CLI `roundtrip` command (by design). Open question for the reviewer: the numbers above are one run each; no repeat-run variance was measured except NEWS-06 determinism (true).

## Review round 2 (harness-r2 branch)

Source: REVIEW-PHASE2.md items 1-4. Rubric, band anchors and ground truth untouched; the only band-file change is two added caps and two rewritten `measure` lines. 71 unit tests pass (`eval/tests/test_round2.py` is new: generated fixtures only).

### 1. MAN-05 and RES-06 now make the tool do real work
- `eval/harness/degscan.py` builds the inputs: a skewed (+-3 deg alternating by page) and speckled (0.5 %) copy of the clean scan pages for MAN-05, a bloated copy (300 DPI gray JPEG q95) for RES-06. Deterministic, cached under `eval/.cache/degraded/` (gitignored).
- The tool's output page is registered onto the CLEAN ORIGINAL page (coarse-to-fine ECC, rotation + shift) and the ground-truth figure crops are compared with SSIM at 150 DPI. The registration angle is the residual skew; it is recovered to 0.01 deg on a synthetic +-3 deg page.
- New caps in bands.json: MAN-05 `residual_skew_deg` >= 0.5 -> max 3; RES-06 `size_ratio` > 0.8 -> max 3. RES-06 runs `clean --force` (the only way the CLI re-writes a level scan); plain `clean` is the secondary pass-through check.
- Secondary checks kept: unchanged original passes through (SSIM 1.0, captions survive) and a generated vector page keeps identical content stream and render.
- Result (fresh runs, not committed): MAN-05 5 (figure_ssim 1.0, input = output) -> **1** (figure_ssim 0.61; residual skew 2.99 deg; the CLI did not straighten the bookplate page (it estimated 1.43 deg, under its 1.5 threshold) and binarised the seals of the other pages, which destroys the halftone figures: the registered unprocessed input would score 0.87). RES-06 5 (1.0, identical) -> **4** (figure_ssim 0.934; output 0.07x the input bytes, residual 0.001 deg; the output is bilevel and SSIM falls below the 0.962 of the unprocessed input).
- Lesson: the registered do-nothing baseline already corrects skew, so SSIM alone cannot reward deskewing; the residual-skew cap and did_work carry that.

### 2. did_work
Every run record carries `did_work` (and `did_work_detail`): every non-pass-through CLI run wrote a non-empty output that differs from its input file; text-layer goals (NEWS-02, BOOK-05, RES-04, MISC-04) also need a text layer in the output; MAN-05 and RES-06 state their own verdict (skew reduced by >= 1 deg / output smaller). The roll-up prints "DID_WORK FALSE and scored 4 or 5" and results.json lists those goals. Not in results.csv (that file keeps the sheet's columns).

### 3. Re-derivation
`eval/results/phase2-full/rederive.md`. BOOK-02: recount matches (0.977) but the 5 did not hold: a soft hyphen left as `dis-No` was invisible to the scorer. The check now counts a first fragment that still ends in "-" with the whole word absent; BOOK-02 is capped at 4. MISC-05: 5 holds on completeness (counts, validity, pixel-identical pages), but it measures little about normalising.

### 4. LOW-N
n is reported as files and pages for NEWS-06, FORM-04, FORM-05, MISC-05, MAN-05, RES-06, BOOK-05; LOW-N is dropped for them only when every `sample_files` entry of the test case was used. BOOK-04, BOOK-06, RES-05 are flagged "indicative only (the corpus cannot supply more items)" in notes and in the roll-up. Item 5 (NEWS-01 alignment) not touched: no evidence has arrived.

### Two harness defects reported by fix agents (both verified, both fixed)
- BOOK-05: verified. In both files the original text layer is 2,943 characters on page 1 only (Google's notice, vector text) and nothing on pages 2-5; the harness's image-only input keeps just the logo, so the old probe words (taken from that layer) could not be found by any OCR (search_recall 0.0 was unreachable). Fix: probe words now come from `eval/ground_truth/TC-BOOK-05.probes.json`, read by me from 300 DPI renders of pages 2-5 (title plate, cover lettering, library plate: 9 words for the Gospel file, 2 for the other; the rest are blank pages or a signature). Result: search_recall 0.0 -> 0.167, score still 2 (cap search_recall < 0.5). The test got stricter on the OCR side only in the sense that it is now reachable; it was not loosened.
- RES-03: verified. 14 of 50 ground-truth tokens change under NFKC (ᵀ, ², ³, ⁻¹, ℓ ...), so with the output NFKC-normalised and the tokens raw the ceiling was 0.72. Fix: compare both sides raw (whitespace collapsed only). That is stricter than NFKC on both sides (an output that flattens `m³` to `m3` no longer matches). Fresh score unchanged at 0.22 (score 1): the DOCX really lacks the symbols; the ceiling is now 1.0.

### Third and fourth defect reports (tables, layout), verified and fixed
- Tables, `match_table` greedy: claim holds. Greedy assignment in GT order let an early GT row take a neighbour's extracted row. Now one optimal one-to-one assignment (scipy `linear_sum_assignment`, maximising total row similarity, pairs need similarity >= 50 as before, no extracted row used twice, per-cell rule untouched; unit tests on generated rows). Old -> new on the same outputs, using the tables fix agent's latest outputs (`fix-tables/eval/results/fx-tables-f*`): MAN-02 cells 109/144 = 0.757 -> 117/144 = 0.8125 (rows 32 -> 37 of 48; score 3 both); RES-01 217/237 unchanged (0.8017... score 3); NEWS-05 2/338 unchanged. On this branch's own product build (phase2-full code): MAN-02 0.0 -> 0.0 (score 1), RES-01 0.8017 -> 0.8017 (3), NEWS-05 0.0 -> 0.0 (1), MISC-02 0.3258 -> 0.3447 (1; MISC-02 goes through the numeric listing path; the gain is from the same assignment).
- MAN-01: claim holds, checked on the ground truth notes and the page 28 render: the NOTE and steps (2)-(5) of the machine-gun item are on PDF page 28 (callout `page` field), step (4) of the p8 item is on page 9. `item_pages()` now takes each item's page, the next page, and every callout/step page. MAN-01 0.386 -> 0.471 (score 1 both). Not changed: the order matcher still takes the best fuzzy hit per step (threshold 80); making it sequential would change what counts as a match, so I left it and note it as a remaining weakness.
- BOOK-01: claim holds for all three items. Renders show gospel p28 ends "...given by / our Lord's words to a wilful setting at nought" and p31 ends "...guarding against / a misinterpretation of our Lord's words--not": the transcription had skipped the last printed line. `end_text` corrected in TC-BOOK-01.json for BOOK-01-gospelwoesle-005 and -008 (provenance in each item's `note`: harness owner, 2026-12-17, from the 300 DPI render, previous text quoted). hawn p48 was transcribed correctly ("The motion should" / "be in curves ... force is called for"); its second half is on p49, which the subset lacked, so continuation items now add page+1 to the subset. BOOK-01 0.649 -> 0.711 (score 2 both; continuity 0.375 -> 0.5).
- BOOK-03: claim holds. `unbroken()` compared raw text; now both sides are folded the same way (NFKC, curly -> straight quotes, every dash form -> "-") and every occurrence of the opening words is tried, with the same blank-line / page-number-line / length rule per occurrence. BOOK-03 0.623 -> 0.694 (score 1 both; sentence_integrity 0.357 -> 0.5).
- Known flake: `test_degraded_scan_is_deterministic_and_skews` failed once under machine load (load average 18) and passed on five reruns; not investigated further.

## Review round 3 (harness-r3 branch)

Three defect claims from fix agents, each checked against code and page images before any change. Runs: `hr3-old-*` (before) and `hr3-new-*` (after), not committed. 82 unit tests pass (`eval/tests/test_round3.py` is new, generated fixtures only). Rubric, ground truth and band values untouched; only the `why` text of the MAN-05 skew cap changed.

### 1. MAN-01: claim holds (offset), ties claim holds (and needed a deeper fix)
- `M.locate` returns offsets into `norm_text(haystack)`; `tc_man_01` sliced the RAW text. Measured on the FM17-71 output: the NOTE sentence is at 9171 in the normalised text; the raw slice at that offset reads "e action as prescribed in b above. Other members of the squad pro" (unrelated), the normalised slice reads "...tripod from vehicle. > **NOTE:** —If th" . Page image (PDF p28, 300 DPI, `pdfmanager-data/_gt_renders/harness-r3/FM17-71-p28-300dpi.png`): "hands it to No. 6 ... removes caliber .50 tripod from vehicle." then the small-type "Note.—If the machine gun is on mount M32, No. 5 must climb into the front seat..." then "(2) No. 6.": the output order and the NOTE marker are exactly what the page shows. Fix: slice `norm_text(text)`.
- Ties: `locate` returned one window chosen by rapidfuzz, not the first and not the nearest. New optional `after` (prefer the first equal-score window at or beyond an offset) and `near` (nearest to an offset); the tie scan splits around each hit (a chunk scan missed ties inside one chunk; unit test caught it). `tc_man_01` passes `after` = the previous found step (items are in document order) and, for callouts, the item's first step. Only exact ties move: a unique best window is never overridden, so a really misplaced step still scores 0.
- Old -> new: MAN-01 0.457 (score 1) -> **0.971 (score 4)**. callout_preservation 0.0 -> 1.0, step_order 0.914 -> 0.943 (the tie "Assistant squad leader." of the p8 item now lands in that item). The earlier estimate of 0.957 / 5 did not hold: the tie fix adds 1 more step, but band 5 needs more than 0.971. The remaining miss is the product's: p15 step (2) is OCR'd "Driver, seated in the seat" (fuzzy < 80).

### 2. MAN-05: claim holds, but it does not move this goal's number
- New `degscan.page_skew(image)`: the page's own skew from its content (local threshold, big blobs and edge dropped, sharpest row profile). Checked on generated pages (0, +-3, 1.5 deg recovered to 0.01). `residual_skew_deg` is now this value on the OUTPUT page (absolute); SSIM is still taken after registration to the original; the 0.5 deg cap is unchanged.
- Per page (original / degraded input / tool output), measured: manual p1 -1.53 / 1.39 / -0.01 (the plate IS tilted 1.5 deg in the original, and the tool levels it: the old registration angle charged this 1.5 deg), p2 -0.01 / -3.14 / -0.01, p3 -0.01 / 2.99 / -0.01; national-forest p1 -1.49 / 1.51 / **-1.49**, p2 0.01 / -2.95 / -0.01. Independent check of the last: the title line on the original cover drops 1.37 deg left to right (centroid fit of 7 columns at 200 DPI). So the NF cover is tilted 1.5 deg in the original and the tool leaves it (its own threshold is 1.5 deg), now correctly charged to the product, not the original.
- Old -> new: residual_skew_deg 1.486 -> 1.49 (same size, but now from the other file and honestly the output's own tilt); MAN-05 0.814 score 2 -> 0.814 score 2. The cap (>= 0.5 -> max 3) would still bind, the score is already below it. The original's native tilt of the NASA files is not 0.6 deg by this estimator (0.01-0.02 on the pages checked).
- RES-06: input is bloated, not skewed, and no skew cap; its `registration_skew_deg` is deliberately relative (the tool must not rotate content), left as is. Old -> new 0.974 / 5 -> 0.974 / 5, size ratio 0.664.

### 3. MISC-03 output collision (third report): artefacts only, scoring unaffected
- The three index files share `filename[:20]` as tag, so they wrote one output path. Scoring reads `r.out` right after each CLI call, inside the loop, before the next file runs, so each file was scored against its own output. Proof: old and new runs score identically (0.795837, score 3). Only `results/<run>/outputs` kept just the last file (old: 1 file; new: 3).
- Fix in `Ctx.cli` (all cases, not just MISC-03; 20 other cases use a 20-character tag): a stem already used in the same test gets a short hash of the input name (then a counter). Unit-tested.

### What it taught
- Why needed: a score computed from a window offset in one string and a slice of another can sit at 0 for rounds while the product is fine; a score stuck low with a hand check saying "present" is a measurement bug until proven otherwise.
- Why not right the first time: round 2 fixed which pages were searched but not how the match was read back.
- Next time: any helper returning offsets documents which string they index; put the page image next to the output before touching a metric.

## Review round 4 (harness-r4 branch)

Four claims from the tables/data product agent, each checked against code, ground truth, the page image and our output. Runs `hr4-0` (old harness) and `hr4-2` (new), same product build, not committed. 88 unit tests pass (`eval/tests/test_round4.py` is new, generated fixtures only). Rubric, bands and ground truth files untouched.

### 1. MISC-01 duplicate "Jacques Boquay, Paris, 1732": confirmed, fixed
- GT items 006 (page 37, ref 25) and 008 (page 38, ref 26) have the same heading. The output (data group's final run and ours) has BOTH entries (pageLabel 25 and 26). `tc_misc_01` located each item by the first fuzzy window in the whole flattened text, so both items hit the first Boquay and the second could never pass (it checked ref 26 against the text after the entry with label 25).
- Fix: `score_entries` scores a structured catalog entry by entry, one-to-one (scipy optimal assignment on heading similarity, a matching page reference breaks ties between identical headings; threshold 85 as before). Plain text / unstructured JSON keep the old search.

### 2. MISC-01 "Albani ends two characters late": rejected as a defect on current output, hardened anyway
- On the data group's final output the Albani heading is "MartTtio ALBANI, BoLzaNo, 1740", pageLabel 28; old scorer already passed it (window `tttio albani, bolzano, 1740 `, tail starts "28 4449"). Not reproduced with the old or new code; the one remaining miss is Aegedius Kloz, which the product does not output at all.
- The mechanism is real in principle (the window is as long as the needle, so a longer OCR heading shifts it; with a few more OCR characters it would eat the "2"). It cannot happen now because the reference is read from the entry's own pageLabel (tail text inside the same entry only when there is no pageLabel). Unit test uses a longer OCR heading.
- MISC-01: 0.909 (20/22, score 4) -> 0.955 (21/22, score 5). Band 5 needs the 21st item, which is the Boquay fix, not the Albani one.

### 3. RES-01 two-line header: confirmed (the comparison, not the product), fixed
- Page image (PDF p12 of the Hover file, 250 DPI crop): header is printed on three lines: group label "0.25c Position" spanning the three delta columns, then r/R, Twist, c, Sweep, delta X/Y/Z, Airfoil, then the unit line (a dash under r/R and Airfoil). The GT keeps two rows (group label repeated into each column; units second), which is a transcription choice of how to lay out lines. Our `header` is the printed lines joined per column ("r/R -", "Twist (deg)"), and `headerRows` has three rows (names, units, dash). The old harness compared the joined row against GT row 0 only and row 1 never matched: 17 cells lost for layout alone. Reading `headerRows` row by row would not be fair either (3 lines against 2 rows: the dash row misaligns).
- Fix: the unit of comparison is the header per column. For `pdfmanager.tables` (the `header` field is the joined header; `Table.header_joined`) a GT table with `header_rows` > 1 is compared with its header rows joined per column the same way; cells are 237 -> 229. Tables read from plain CSV/JSON are compared as before. Applies to every tables goal with `header_rows` > 1 (NEWS-05 has one).
- Still failing honestly in that table (75/80): c read as a cent sign, delta X/Y/Z read as "AX/AY/AZ" and the group label "0.25c Position" never emitted (it is missing from `headerRows` too), plus one body cell.
- RES-01: 217/237 = 0.9156 (score 4) -> 221/229 = 0.9651 (score 5). Checked, not just accepted: per table, the 8 remaining misses are real product misses (t1 of Hover 3 cells, the table above 5), nothing passes by luck. Note the old 217 (not 220) means the claimed "233/237" was optimistic: the reading as two rows still loses the dash row and the group-label cells.

### 4. MISC-03 stems and output tag: stem claim confirmed (comparison fixed), tag claim already fixed in round 3
- Stems: page image of the 1905 index (PDF p2): sub-entries are printed indented with no stem ("Idea of Education" under "Catholic Church Becomes Protestant"; "Christmas and New Year Thoughts" under "Cramer (Mrs. Mary Grant), Address"; "Incidents", "Work" under "Christ's Mission Building"). The GT's "Catholic Church—Idea of Education", "Cramer—Portrait", "Christ's Mission—Work" use a stem the transcriber shortened by hand; where the stem IS printed (America—, Bible—, Catholics—, Confession—) the GT is the print. Our tool writes the parent heading in full, which is what the page supports, and failed the entry for that alone.
- Fix: `tc_misc_03.same_entry`: equal as before, or the sub part matches (ratio >= 90) and the GT stem is the start of the output's parent stem. Another parent or another sub-entry still fails (unit tests). GT file untouched (nothing in it is wrong: it follows the documented "Heading—Sub" method).
- Tag collision: real in the old code but already fixed in round 3 (`Ctx.unique_stem`); the product agent's tree predates it. This run writes 3 distinct output files (`...herita.json`, `-743064`, `-178397`), scoring was never affected (each output is read right after its own CLI call).
- MISC-03: 0.884 (score 4) -> 0.920 (score 4); entry recall rises on the 1905 file (47 -> 62 of 81 by the quick check) and the 1912 file (63 -> 68 of 75).

### What it taught
- Why needed: three scorers compared a hand-normalised or layout-dependent ground truth shape against a tool's more literal output; each time the page image said both were fair readings.
- Why not right first: matching was written against the first output seen (one heading, one header line).
- Next time: when GT has a normalisation (stems, repeated group labels, header lines), write the rule that compares the printed content, and say it in the GT note and here; one-to-one whenever items can repeat.

## Review round 4b (harness-r4b branch)

Fable's rulings on round 4: the per-column joined-header comparison for RES-01 stays, but the 5 does not, because the rubric's own anchors for RES-01 are about multi-level headers and the tool drops the printed group label "0.25c Position" (header and headerRows).
- New cap in `eval/bands.json` for RES-01 and NEWS-05: `missing_group_labels > 0` -> max score 4, why "Fable review round 4". Rule (`recipes.group_labels`, `recipes.group_labels_missing`): for a GT table with `header_rows` > 1 a group/spanning label is (a) a non-empty cell of a header row other than the last whose following cells in that row are empty (spans to the next non-empty cell; NEWS-05 "ARRIVE", "LEAVE"), or (b) the whole-word prefix shared by two or more adjacent cells of a header row when each has more text after it (RES-01 "0.25c Position"). It counts as present when it matches (normalised, fuzzy 90, the harness `contains_fuzzy` default) the output's header text of at least one spanned column, taken from the joined `header` or any `headerRows` line (plain CSV/JSON tables: the first `header_rows` rows). No table found = all labels missing. Only RES-01 and NEWS-05 have GT with `header_rows` > 1 (checked every ground-truth file); other tables goals report the metric (0) but carry no cap.
- Measured on the current build: RES-01 0.965 (score 5) -> 4; NEWS-05 stays 1 (row recovery 0.0; its two labels are missing too but the cap does not bind).
- MAN-01 hand re-derivation: `docs/rubric/rederive.md` (34/36 agree; 2 disagreements, one cause: the product dropped "driver's" in one step, so the harness loses two pairs; by hand 1.0 = score 5, harness 0.971 = 4).
- Tests: `eval/tests/test_round4.py` (generated fixtures).

## Review round 4c (harness-r4c branch): MAN-05 registration against a slightly tilted reference

Claim checked (imaging agent, NOTES-FIX-imaging4.md): the reference pages are tilted a fraction of a degree, the product levels them, and the comparison charges the tool about 0.3 SSIM per page. Runs `hr4c-old` / `hr4c-new-MAN-05` (same product build, same degraded input and output files; not committed). 7 new tests in `eval/tests/test_round4c.py` (generated fixtures). Rubric, ground truth, bands and thresholds untouched; the reference is not levelled by hand.

### What the code actually did
The registration was already rigid with rotation (coarse-to-fine ECC, Euclidean: rotation + shift). The defect was one line in `degscan.apply_registration`: a registration angle under 0.15 deg was thrown away and only a whole-pixel shift was applied ("already level"). That is exactly the range of the claim: the tool's output is level, the reference is tilted 0.05 to 0.15 deg, the registration finds the angle (ECC) and then discards it. Pages with an angle over 0.15 (both covers, 1.5 deg) were already registered with rotation.

### 1. Reference skew, measured (not taken from the product's note)
Own methods: (a) `page_skew` at 100 DPI (the harness estimator), (b) projection profile at 300 DPI on ink points rotated and split between rows (no image resampling, so no bias to angle 0), text plus rules, (c) HoughLinesP on long rules (0.1 deg resolution; coarse, shown for cover/rule pages only). Positive = counter-clockwise. "ECC" is the angle the registration finds between the tool's output and the reference.

| figure page | reference skew (a) | reference (b) | output skew (a) / (b) | ECC angle out vs ref |
| --- | --- | --- | --- | --- |
| Manual of Interior Guard Duty p3 (cover plate) | -1.53 | -1.50 | 0.01 / +0.14 | -1.653 |
| same manual p6 (seal / small print) | -0.01 | -0.21 (rule-weighted -0.25) | -0.01 / -0.07 | -0.126 |
| same manual p31 | -0.01 | +0.07 | -0.01 / +0.07 | -0.001 |
| National Forest Manual p2 (cover) | -1.49 | -1.51 | -0.01 / 0.00 | -1.442 |
| same p4 (title page seal) | +0.01 | 0.00 (ink is mostly seal and large blobs: no usable lines) | -0.01 / 0.00 | +0.059 |

Verdict on the claim: confirmed for the covers (1.5 deg, three independent methods) and for Manual p6 (reference 0.12 to 0.25 deg tilted by the 300 DPI profile and its long rules at -0.02 to -0.12; the output is level, ECC reads -0.126, i.e. the same size as the claimed 0.13 to 0.17). For NF p4 the evidence is only the ECC angle (+0.059): the page has no long rules and my estimators read 0; the imaging note's "0.13 to 0.17 on the Manual p2" lines up with Manual p6 here, not with NF p4 where the tilt is about 0.06. Both pages' real loss was the dropped rotation. Caveat: the 300 DPI profile is noisy at this level (+-0.07 on level outputs), so the per-page tilt of a reference is known only to about 0.1 deg; the ECC angle is the better single number and is what the registration uses.

### 2. SSIM per figure, old (rotation dropped under 0.15 deg) vs new (rotation always, whole-pixel snap only under 0.02 deg)
| figure | old | new |
| --- | --- | --- |
| Manual p3 | 0.963 | 0.963 |
| Manual p6 | 0.681 | **0.951** |
| Manual p31 | 0.968 | 0.968 |
| NF p2 | 0.948 | 0.948 |
| NF p4 | 0.545 | **0.785** |
Interpolation: cubic vs linear vs Lanczos for the rotation changes the two recovered figures by under 0.01, so cubic stays. The two covers and p31 do not move (identical code path; they are checks that the change does not touch pages that were already right).

### 3. MAN-05, same build
Old: figure_ssim 0.8209, score 2. New: **0.9230, score 4** (band 4 is 0.905, band 5 needs 0.96; residual skew 0.01 deg, so no cap binds). RES-06 uses the same registration: 0.9741 / 5 before and after (run `hr4c-new-RES-06`, `hr4c-old-RES-06`).

Fine-tooth comb on a result that moved 0.10: it moves only the two pages with a registration angle under 0.15 deg and by an amount the ECC angle explains; the other three are bit-identical; a rotation-resampled level page is not flattered (a blurred level output still scores under 0.8 in the test). NF p4 still scores 0.785 after the page-level registration. An oracle search around the ECC fit (angle +-0.3, shift +-1.5 px) on that figure reaches 0.951, so the rest is local drift of a seal against the page fit (about 1 px), not content. I did NOT add a per-figure local re-registration: it would lift MAN-05 to about 0.96 (band 5), but it is more freedom than the ruling gave (page-level rigid transform) and an extra, tunable stage between the tool and the score. If Fable wants it, it is a small addition; it is left as a decision, not done.

### 4. Adversarial cases on the real corpus pages (old -> new registration)
| output | per figure (new) | mean old -> new | score (caps applied) |
| --- | --- | --- | --- |
| the tool (level) | .963 .951 .968 .948 .785 | .821 -> .923 | 2 -> 4 |
| pass-through of the degraded input (+-3 deg, speckle) | .939 .901 .850 .913 .750 | .871 -> .871 | 3 -> 3 (residual skew 3.14 deg caps it at 3; uncapped it would also be 3) |
| thresholded black-and-white copy of the tool output (Otsu per page) | .642 .637 .965 .001 .636 | .558 -> .576 | 1 -> 1 |
Registration recovers a rotated input's content (that is the point of registering), so pass-through is kept off the top bands by the absolute residual-skew cap in bands.json plus the `did_work` check, not by SSIM. In the tests (generated pages): a level output against a reference tilted 0.12 deg: old registration under 0.8, new over 0.9; a 3 deg tilt, -1.5 deg and shift still register; identical level page is 0.99+ (the snap keeps it unblurred); thresholded grain figure scores under 0.6 against a tilted reference while the same page in grey scores over 0.9; a blurred output stays under 0.8; a perfect-content output tilted 3 deg has SSIM of a 4 or better but is capped at 3 by the residual skew; the identity tool (pass-through) does no work and scores 3 or less.

### What it taught
- Why needed: the harness named "registration with rotation" in its docs while a cut-off silently turned rotations under 0.15 deg into a shift; the goal sat at 2 although every number the tool controls was right (levelled to 0.01 deg).
- Why not right the first time: round 2's cut-off guarded against blurring a level page; it was checked on pages that are tilted by 0 or by whole degrees, never on a reference that is slightly crooked.
- Next time: when a registration angle is dropped, log it. Any cut-off in a comparison step gets a test at both sides of it (0.12 deg reference here); when a product agent claims a harness penalty, print the registration angle per page next to the SSIM first.

### Addendum (Fable review round 4 ruling): pass-through no longer scores 3
After the merge of the rotation fix, `eval/bands.json` has two more caps on MAN-05 and RES-06, both max score 2, why "Fable review round 4": `did_work` < 1 (the tool did not change its input and write the artefact) and `residual_skew_deg` >= 2 (the output page's own skew, absolute). They sit beside the earlier caps and use the same `apply_caps`; `core.Ctx.finish` now passes `did_work` (1/0) into the cap inputs, and RES-06 now reports `residual_skew_deg` (page_skew of its output pages, absolute). Real data: pass-through of the degraded input measured 0.871 = band 3, now capped to 2; the current tool output (0.923 MAN-05, 0.974 RES-06, did_work true, skew 0.01) is not capped: MAN-05 4 -> 4, RES-06 5 -> 5 (runs `hr4c-cap-*`). Tests in `eval/tests/test_round4c.py`: pass-through capped at 2, 3 deg un-levelled output capped at 2 (both goals), levelled / good output not capped.

## Review round 4d: held-out bookmark rules

Question (Fable): do the three round-4 bookmark rules in `src/engine/outline/headings.ts` (a: `reconcileRepeatedDisplay`, floor 0.7; b: comma continuation; c: cover-title stacking across junk lines) hold on books they were not tuned on? Method: `npm run -s cli -- bookmarks <pdf> --out <dir>` (as `tc_book_06.py` does) on 19 corpus-full files, none of the four BOOK-06 files. Product code was NOT changed: a temporary local patch (not committed; saved outside git as `~/Desktop/pdfmanager-data/_tools/heldout/instrument.diff`) logged every swap (a), every comma continuation (b) and every stack that spans a junk line (c) to stderr, and had an env switch to turn each rule off. Page images were rendered at 150 DPI under `~/Desktop/pdfmanager-data/_tools/heldout/` (outside git) and read by me. For the 4 big books only pages 1-40 (+41-end for 3 of them) were run; `heandshe` 1-40 only. All numbers are "measured (own check)", judged by one reader; a few bookmark judgments (marked below) come from the title text plus a neighbouring page, not their own page image.

Files: books: hannahjane, headgear (all 63 pages), hawncourse (all 99), heandsheorapoet (1-40), henryclewsrevolu, henrygeorgeecono, motherhomeheaven, helperforfurnacerepairs; manuals/pamphlets: manualinteriorg (all 94), nationalforestm, staffmanual, handbookgrain, handbookforunite, supplementtocowt359, CAT11098984033, CAT11098984045, CAT11099675064, CAT11099675082, CAT31368063012.

### Rule events (every one, judged against the page)
| rule | file | page | before | after / action | printed | verdict |
|---|---|---|---|---|---|---|
| a | henrygeorge | 13 | `HUNRY GEOHGF` (conf 66) | `HENRY GEORGE` (sim 0.73) | HENRY GEORGE (line of a pamphlet-title list) | right (text), no bookmark involved |
| a | nationalforest | 4 | `VASHINGTON` (conf 68) | `WASHINGTON.` (sim 0.90) | WASHINGTON: (imprint, first letter cut off) | right (text), no bookmark involved |
| a | CAT11099675082 | 3 | `DISTRIBUTION: A, B` (conf 67) | `DISTRIBUTTON: A,` (sim 0.86) | DISTRIBUTION: A, B (page footer) | WRONG: the line was already read correctly; the "well-read" reference (conf >= 88) was itself a misread, and the swap drops the "B" and adds a typo |
| b | all 19 files | | no comma continuation fired anywhere | | | untested: 0 events |
| c | henryclews | 5 | stack `con-` + `reports. that famine` across junk `dorraacs` | | two lines of justified body text | WRONG stack |
| c | henrygeorge | 2 | `Library of Congress` + `Copyright A 400273` across `HB171.G3F4` | | catalogue card lines on a scanner target | WRONG (not headings) |
| c | staffmanual | 10 | `mmands may be accompanied by press corre-` + `sr` | | last body line of the page | WRONG stack |
| c | staffmanual | 23 | `telegraph serv-` + `igeons` | | body text | WRONG stack |

Counts: rule a 2 right / 1 wrong (3 swaps); rule b 0 / 0; rule c 0 right / 4 wrong (4 stacks). Effect on the written bookmarks: with all three rules switched off the outline was identical on henrygeorge, henryclews, staffmanual, nationalforest and CAT11099675082 (the files with events). So on held-out data no bookmark was added or changed by (a), (b) or (c): the wrong events were all invisible. That is luck, not safety: each wrong event had the same ingredients (low-confidence body-size line, a junk line, a hyphen end) that on a cover would produce a bad heading.

### Wrong bookmarks overall (precision), per file
Right = a real printed heading (a merged heading, e.g. two lines of one title, counts as right; a running head, a letterhead, a page number line, a scanner target, a caption, a table-of-contents line or a body paragraph counts as wrong). Contents-page lines `CHAPTER IV ...` bookmarked on the contents page are wrong (not chapter starts).
| file (pages run) | bookmarks | right | wrong | what the wrong ones are |
|---|---|---|---|---|
| hannahjane (50) | 8 | 3 | 5 | ILLUSTRATED, publisher line, copyright line, DATE DUE, STANFORD LIBRARIES |
| headgear (63) | 18 | 4 | 14 | title page fragments (AND, COMPILED AND EDITED, WADLEIGH., BOSTON), Her, Act II. Scene 1., advert fragments |
| hawncourse (99) | 49 | 27 | 22 | 4 contents-page lines, FOREWORD running head, ~16 running heads and photo captions (INTERPRETATIVE GESTURES, GESTURES of DIRECTION, Gesture of Direction-Number 27, NYPL stamp); the real italic sub-heads on pages 83 and 87 were partly missed |
| manualinteriorg (94) | 45 | 31 | 14 | letterhead lines, 41./7. FRONT. body lines, circular header lines, drill commands `3. MARCH.` |
| heandsheorapoet (1-40) | 7 | 2 | 5 | STORY, library stamp, imprint, OR, A |
| handbookgrain (12) | 7 | 3 | 4 | agency line, imprint, running head GRAIN, price line |
| handbookforunite (16) | 20 | 12 | 8 | Advance Copy, certificate text, SERVICE, Brown Buys, PERSONNEL. x2 |
| supplementtocowt (6) | 2 | 1 | 1 | Historic, archived document notice |
| henrygeorge (16) | 13 | 3 | 10 | scanner target lines, publisher lines, epigraph, adverts |
| henryclews (9) | 2 | 0 | 2 | STREET, [INTENTIONAL SECOND (the real sub-heads such as "A Revolution Threatened." are missed) |
| motherhomeheaven (6) | 1 | 1 | 0 | (title, judged from text only) |
| nationalforestm (25) | 17 | 14 | 3 | judged from text: SECRETARY line, `section 5388 of the`, letterhead |
| staffmanual (32) | 34 | 30 | 4 | printing office, `Appendix A, Diagram...` (body note), `21. The regulations...`, `ORDNANCE (ENGINEER) (ORDNANCE)` |
| CAT11098984033 | 3 | 2 | 1 | Historic notice |
| CAT11098984045 | 4 | 1 | 3 | notice, Fowl, Capons (table rows) |
| CAT11099675064 | 2 | 0 | 2 | notice, `D FI` |
| CAT11099675082 | 8 | 1 | 7 | notice, NUMBER 215, running-head fragments, REVISED, a body line |
| CAT31368063012 | 2 | 0 | 2 | letterhead, `Facts on U` |
| helperforfurnace | 1 | 0 | 1 | letterhead fragment of a handwritten letter |
| total | 243 | 135 | 108 | 44 % wrong, precision about 0.56 |

Precision is poor on held-out books and none of this comes from rules a-c: it comes from the base heading scorer (running heads, front-matter and imprint lines, scanner notices, captions, contents lines). Best files are the ones with large, centred, capitalised headings and regular numbering (staffmanual, nationalforest, interior, handbook). Recall is also poor on the book-like files (hawncourse italic sub-heads, clews sub-heads, hannah, headgear chapters). BOOK-06's 1.000 on its own six items should not be read as a general figure: on this set the unmatched-bookmark rate is far above the roughly 0 of BOOK-06.

### Verdict and what the evidence supports (per Fable: a rule that produces a wrong result on held-out files must be gated or dropped)
- (c) junk-line stacking: 4 events, 4 wrong, 0 right. All four were body text or catalogue-card lines on full pages; the rule was meant for a sparse cover. Gate it: apply the junk skip only when `sparse` is true (page with <= 12 confident lines) AND both stacked lines are capitals/title case (`capsBoth`/`centred`), never when either line ends in a hyphen or holds a lowercase sentence fragment. Without a gate, drop it. The evidence does not show it ever helping on held-out data; its only proven case is the Henry Wilson cover.
- (a) `reconcileRepeatedDisplay`: 2 right, 1 wrong. The wrong one has sim 0.86, so moving the floor does not separate them: right cases are 0.73 and 0.90, the wrong one 0.86. Raising the floor to 0.9 would keep only the natforest swap and lose the one BOOK-06 case (0.70); lowering it gains nothing. Leave 0.7 (do not lower it) but add gates: (1) only swap lines that are heading candidates (do the swap after scoring, so footers, imprints and distribution lines can never change), (2) require display size (clearly larger than the body size) for both target and reference, as the three events were all body-size lines, and (3) require the reference to be a different spelling of a word that appears at least twice or in a dictionary, or require the target to have no dictionary words (the wrong swap replaced a correctly read dictionary word by a misread one). n = 3, so these are the gates the events point to, not tuned thresholds.
- (b) comma continuation: never fired in 19 files, so it neither helped nor hurt. Keep (it is narrow), but it is untested outside one file; leave a unit test and re-check when a masthead-style file turns up.
- Not done (outside scope): no change to product code or scoring in this round.

### What this round taught
- Why needed: three rules were tuned on two files and reported as BOOK-06 1.000 with n = 6.
- Why it was not right the first time: the rules had no held-out check and no logging of when they fire, so the only evidence was the target case.
- Next: keep the instrument (`instrument.diff`) idea as a permanent debug env var for any rule keyed to a handful of files, and require a held-out event list (what fired, was it right) before the rule's number counts.

## Review round 4e: gated rules (a), (c) and the new precision filters

Branch merged with `claude/project-thread-9qje7m` (081c2a9: rules a and c default OFF, flags `--reconcile-repeated`, `--stack-cover`; precision filters default ON). Same 19 files as round 4d (hawncourse, headgear, manualinteriorg now run whole; heandshe 1-40). Each file was run three times with a shared OCR cache: default, `--reconcile-repeated`, `--stack-cover`. A temporary patch again logged every swap and every stack across a junk line (saved outside git as `~/Desktop/pdfmanager-data/_tools/heldout/instrument4e.diff`, reverted, no product change). Every changed bookmark was compared with the default run and judged against the 150 DPI page image (images in `~/Desktop/pdfmanager-data/_tools/heldout/`). Measured (own check), one reader.

### `--reconcile-repeated` (rule a)
Events: 0 swaps on all 19 files. Changes to the outline: 0. Right 0, wrong 0. The wrong swap of round 4d (CAT11099675082 p3, `DISTRIBUTION: A, B` -> `DISTRIBUTTON: A,`) no longer happens (the dictionary-word and display-size gates stop it), and the two harmless swaps of 4d (HENRY GEORGE p13, WASHINGTON p4) are also gone, being body-size lines. Verdict: it meets Fable's bar (zero wrong changes), but there is no held-out case where it does anything, so its benefit rests on the one tuning case (the Henry Wilson programme). The bar allows on; my recommendation is stay off until a second real case exists, because turning it on is zero-risk but also zero-evidence.

### `--stack-cover` (rule c)
Events (junk line between stacked lines): 0. Changes to the outline: 1, and it is wrong.
| file | page | default | with --stack-cover | printed | verdict |
|---|---|---|---|---|---|
| hawncourse | 7 | `HAWN COURSE in PUBLIC SPEAKING` | `HAWN COURSE` | title page: HAWN COURSE / in PUBLIC SPEAKING / for Self Instruction | WRONG: the italic `in PUBLIC SPEAKING` line (<= 3 words, confidence < 60) is treated as a junk speck and dropped from the title |
Right 0, wrong 1. The four wrong stacks of round 4d (body lines on henryclews p5, staffmanual p10 and p23, catalogue card on henrygeorge p2) are not repeated: the sparse-page gate works. But the junk test (`confidence < 60 && words <= 3`) cannot tell a speck from a short low-confidence real title line on a sparse cover, and that is what happened here. Verdict: stay off. A gate the evidence supports: a junk line may be skipped only if it is not alphabetic text of >= 2 real words (specks have no dictionary word, `in PUBLIC SPEAKING` has two) and is small compared with the stacked lines (here the dropped line is the same size as its neighbours).

### New default-on precision filters: did they remove a real heading?
Compared the default run with the round-4d run on every file (all removals read against the page).
Removed and correct to remove (about 37 of the 108 wrong bookmarks of 4d): imprint/publisher lines, copyright, DATE DUE, library stamps (hannah, george, grain, hawn), scanner target lines and `INTENTIONAL SECOND EXPOSURE` (george), `Historic, Archive Document` notices (4 CAT files and supplement), `D FI`, `Advance Copy`, `Riverside Press`, `OR, A`, `Her`, fragments, 12 running heads and photo captions in hawncourse, `WASHINGTON GOVERNMENT PRINTING OFFICE` and 3 circular letter lines in manualinteriorg.
Real headings lost: 2, both on manualinteriorg p13 (printed headings INTERIOR GUARD. / CLASSIFICATION. / DETAILS AND ROSTERS.):
- `CLASSIFICATION.` is no longer part of the bookmark (4d: `INTERIOR GUARD. CLASSIFICATION.`, now `INTERIOR GUARD.`).
- `DETAILS AND ROSTERS.` is gone; the bookmark is now `7. At every`, the first words of the following paragraph, which is wrong. (Same result on pages 1-40 alone, so it is the code, not the page range.) Likely cause: the small bold centred line directly above a numbered paragraph is read as a run-in or fragment; not diagnosed (no product changes in this round).
Not removed but weaker: headgear p11 `AND` was a title fragment (title still not found), unchanged in kind.
New wrong bookmarks that appeared (about 10): hawncourse p7 `HAWN CORPORATION` (publisher imprint on the title page, not matched by the imprint list) and p77 `GESTURE of EMPHASIS` (running head, only above 2 pages); henrygeorge p2 `EXISTING` (leftover of the scanner-target line); manualinteriorg p13 `7. At every`, p14 `Appendix`, p21 `52. When a guard commanded by a noncommissioned`, p46 `192. If a person having the countersign approach`, p68 `VANCOUVER BARRACKS, W.T.,` and a variant of the circular line; headgear p55 `Cans. Turban` (was `Cans. Turban The`). New correct bookmarks: hawncourse p76 `Gesture of Emphasis`, p87 `Gestures of Impersonation`, p90 `Variety of Gesture`.
Text-only changes of the same heading (OCR variation, not filter effects): mother p3 `JESUS,` -> `JESUS.`, staff p12 `5. The operations section.` -> `seotiomn.`.

Net on the 19 files: 243 -> 221 bookmarks, wrong about 108 -> about 81 (44 % -> 37 %, estimate from the lists above, not a full re-judging of the unchanged ones). The filters are a clear gain; the two real headings lost are both the same pattern (a small centred heading over a numbered paragraph).

### Verdicts
- `--reconcile-repeated`: zero wrong changes, zero events; allowed on by the bar, recommended off until a second real case.
- `--stack-cover`: one wrong change on held-out files; stay off; fix the junk test (not alphabetic words, smaller than neighbours) and re-run.
- Filters: keep on, with two follow-ups: `HAWN CORPORATION`-type imprints (publisher name + address) and the small-centred-heading-over-paragraph loss on manualinteriorg p13.

What it taught: gating by sparse page and display size fixed every round-4d wrong event, but the replacement junk test was only checked against the 4d wrong cases and not against short real title lines; a gate needs a counter-example from the same held-out set before it counts.

## Review round 5 (harness-r5 branch): five claims from the books/forms agents

Same build before and after (runs of BOOK-01, BOOK-03, FORM-01 with the default flags; run folders deleted afterwards). Page images were rendered and read by the reviewer. Measured (own check), one reader.

| Goal | Before | After | Score |
|---|---|---|---|
| BOOK-03 tts_cleanliness | 0.9147 (noise 0.972, sentence 0.857, 24/28) | 0.9464 (noise 1.000, sentence 0.893, 25/28) | 3 -> 4 |
| BOOK-01 clean_flow | 0.9567 (header_removal 0.955, continuity 0.958) | 1.000 (1.000, 1.000) | 5 -> 5 |
| FORM-01 field_f1 | 0.8283 | 0.8283 (unchanged) | 4 |

BOOK-03 crosses a band edge (3 -> 4) because of fixes 1 and 2 below: flagged for Fable. No band, rubric or product code was changed; the GT change is one end_text and two additive `keep_pages` fields, each read from the page image.

### Claim 1, BOOK-03 noise items "1".."4": CONFIRMED (and the proposed fix needs one more step)
`contains_exact` is a substring test over the whole text. The poem's page really prints `Norfolk, Va., Mar. 1, 1880.` and `Copyright, 1880`, so "1" can never be absent. A word-edge token match alone does not fix it: the dateline `Mar. 1,` is a standalone "1" too. The new `leaked()` treats a number of up to two digits as a leak only when it stands alone on a line or opens a line before a word ("1" / "1 MOTHER!"), which is how a stanza number appears in reflowed text; all other noise items keep the whole-text match, now on word edges ("PAGE" is no longer found in "PAGES"). In the current output no stanza number is present on its own line, so all four pass; noise_free 0.972 -> 1.000. Test: `test_book03_noise_stanza_number_is_not_found_inside_a_date` (fails on the old code). Honest limit: a stanza number glued into a sentence ("... brings 1 Tend'rest") would not be caught; the old test caught it only by accident.

### Claim 2, BOOK-03 four sentence misses: THREE are OCR, ONE was a harness defect
- hannahjane p18 "single s;" read as `8;`: OCR, confirmed (cer 0.016, the check also fails `unbroken` only through that word).
- hannahjane p29 "I can't forget——Just at this point": the output has `forget Just`, no dash. The cer was fine (0.069); the miss came from `fold()`, which turned a dash into "-" with the spaces removed, so the first four words were `forget-Just` in the book and `forget Just` in the output. A missing dash is not a sentence break, and the same text with a dash read passes. DEFECT, fixed: a dash is now a plain word gap on both sides, and it no longer swallows the newline next to it, so a blank line or a page number beside a dash still counts as a break. Test: `test_book03_unbroken_treats_a_dash_as_a_word_gap_not_content` (fails on the old code).
- motherhome p3 "Mem'ries, like a rising sea": output `ove: like a rising sea`; a plain word (not a drop cap, the agent's label is off) misread: OCR, cer 0.104.
- motherhome p3 "crowns with matchless grace": output `crowns igh matchless grace`: a real misread, cer 0.041 (inside the 0.08 limit). It still fails because `unbroken` demands the first four words exactly, so one OCR error is penalised twice. Not changed (a judgement call, not a normalisation bug); if Fable wants it, let one word of each four-word anchor be a wildcard. It would turn 25/28 into 26/28 (0.9464 -> about 0.96).
Remaining 3 of 28: all OCR.

### Claim 3, BOOK-01 continuity item skipping "it by unhallowed means--by steering between": CONFIRMED, GT was incomplete
PDF page 37 of the Gospel Woes book ends with the printed line `it by unhallowed means—by steering between`; page 38 starts `the Scylla and Charybdis of Yes and No—or ...`. The GT end_text stopped at "be led to seek" (the transcriber skipped the last printed line, the same slip corrected for two items in round 2). The joined needle lacked the middle, so the fuzzy match could not reach 92. Fixed in TC-BOOK-01.json (item gospelwoesle-013, note with the old text). Continuity 0.958 -> 1.000. The other 23 end_text lines were not re-read; only items that failed were examined, so a similar skipped line elsewhere could be hidden by a pass.

### Claim 4, BOOK-01 header_removal 0.955: CONFIRMED, leftovers are headings
PDF pages 16 and 29 of the Hawn book are first pages of Chapter I and Chapter III: `CHAPTER I / POISE, POSITION and GESTURE DEFINED` and `CHAPTER III / POSITION of the BODY`, centred display titles with no running head above them. GT already says pages 16 and 29 carry no header, so the GT header page lists are right; the metric simply counted the whole output, so the kept title (output has `# CHAPTER I` plus the title line and `### POSITION of the BODY`) looked like one unremoved header (1 of 4 and 1 of 3: 0.75 and 0.667, mean over 13 items 0.955). Fix: additive GT field `keep_pages` on the two items (16 and 29) and `leftover()` subtracts one occurrence per kept page that is in the subset; the product behaviour (title kept, headers removed) is exactly what the rubric wants. Test: `test_book01_a_chapter_title_kept_on_its_first_page_is_not_a_leftover_header` (also checks that a real extra leftover still counts, and that the allowance vanishes when the page is not in the subset). header_removal 0.955 -> 1.000.

### Claim 5, FORM-01 "widgets the flat page never draws": REJECTED
Counts: 278 truth fields (fw4 48, fw9 23, f1040 207; 189 text, 89 checkbox). Hidden or no-view widgets: 0. Overlapping truth pairs (IoU > 0.3): 0. Every one of the 278 has dark ink on a side of its box in the flat copy (checkboxes 89/89 a drawn square, text fields: 145 with a drawn box on three or more sides or an underline of at least 60 % width, none without), checked by pixel test and by overlaying the truth and predicted boxes on the flat render of fw4 p4, f1040 p1 and f1040 p2. The 44 missed text fields (36 f1040, 4 fw9, 4 fw4) are all visibly drawn: white entry boxes on the form's tint, rules after a `$`, comb-like date boxes. They are misses of the detector (thin outlines on a tinted ground, boxes that sit beside a label), not unreachable truth. The intent "detect fields on a flat form" makes all 278 fair. Scoring unchanged. Not examined: whether the two extra boxes predicted per page that match nothing (precision 0.815) are real fields the original form lacks.

### What this round taught
- Why needed: a product agent found three items that looked like harness defects; two were (a dash fold, a header count that included a legitimate title), one GT line was incomplete, one needed a fix different from the one suggested (a token match still matches the dateline), one was wrong (forms).
- Why not right first time: the metrics matched on substrings and on whole-text counts, and the GT transcriber skipped last printed lines of pages.
- Next: for any GT item that fails, render the page before blaming either side; when GT lists "pages that have X", also list "pages where the same string is a heading". Re-read all continuation end_text lines (the last printed line of each page) once, to find the rest of this class.

## Review round 5b: held-out check of the closing-bracket-superscript spacing rule (mathLayout.ts)

Branch merged with claude/project-thread-9qje7m (cf743a1). Rule: in `spaceBetween`, `if (p.delim === 'close' && p.scripts.length > 0) return true;` (a space before the next factor after `)ᵀ` or `]⁻¹`). Temporary instrumentation logged every time that line returned true, with the two atoms, the page gap and whether the result differed from the default gap rule (patch saved outside git at `~/Desktop/pdfmanager-data/_tools/heldout/instrument5b.diff`, reverted; no product change; result folders deleted). Measured (own check), one reader.

Files (research folder, none of the two tuning files): nasa_20250000680 (17 equations found, 9 as text, 8 as picture), nasa_20030000845, nasa_20250006213, nasa_19930092590, nasa_19730022970, nasa_20250004156 (pages 1-20 or whole file, born-digital pages read from the text layer), plus the scans nasa_19750006642, nasa_20190029042, nasa_19930092795. Control: nasa_19990008037 (a tuning file) run with the same patch fired 8 times (`)ᵀ(`, `]⁻¹P`, `)²(`), so the instrument works.

Events on the 9 held-out files: **0**. Right 0, wrong 0. A grep of the written Markdown for a closing bracket followed by a superscript found only the control file's own equations. So no page image could be judged; the held-out files have no such run in a form the layout reads.

Verdict: the bar (any wrong case puts the rule behind a flag) is met, since there is no wrong case, but there is also no held-out case where the rule does anything: its whole evidence is the two files it was fitted on (the control shows 8 events, of which 2 groups changed the output, `]⁻¹ P`). Recommendation, as with round 4e: harmless on the evidence, but unproven; Fable may leave it on or flag it off, and a held-out file with `)ᵀx` or `]⁻¹x` (a least-squares or matrix paper) is needed before it counts.

## Review round 5c: NEWS-05

Branch wp/gt-news05. Two jobs: re-read the NEWS-05 answer key against the page image, and make the parquet half of the goal a real check. Measured (own check), one reader. Page 8 of hawaiian-gazette-1898-02-01 rendered at 200-400 DPI into `~/Desktop/pdfmanager-data/_tools/gt-news05/` (outside git). The product's NEWS-05 output was not read while checking the key; the score runs came after.

### Task 1: the answer key
- Rule applied: every cell must be printed in that entry as the harness would compare it (`cell_norm` = whitespace removed, lower case, minus signs only). Spelling and punctuation as printed.
- The key stands in principle: 53 of the 79 rows are wrapped comma lists (vessels in port 21, arrivals 16, departures 13, plus 3 header rows), rendered as 4-5 field records; the goal covers such lists.
- Rows checked: 79 of 79 (sailings 8, foreign mail 18, vessels in port 22, arrivals 17, departures 14). 75 rows had every cell as printed. Dropped: 0. n before 79, after 79 (334 cells before and after).
- Changed (4 cells, all in the file's notes with the old value):
  - Vessels in port, Aloha rig: `Am. schr.` -> `Am schr` (print has no periods).
  - Vessels in port, Andrew Welch rig: `Haw. bk.` -> `Haw bk.`.
  - Vessels in port, S. N. Castle: `S. N. Castle` -> `S, N .Castle` (comma and spacing are in the print).
  - Foreign mail, Alameda leave date: `Mar. 31` -> `Mdr. 31` (the print has a different letter, not a smudge; the harness does not normalise letters).
- Notes corrected: the arrivals note said Waialeale is printed "Walaleale" and normalised; at 400 DPI it is printed "Waialeale", no normalisation. A file-level `review_notes` field records the round.
- Judged and kept, flagged for Fable: (a) Date in arrivals and departures (31 rows) is the printed centred day heading above each group, a stated value but not inside the entry line; it is the group-label convention the harness already scores (`group_labels`). If Fable wants strict per-entry text, those 31 dates and the group labels come out. (b) The header rows of vessels in port, arrivals and departures (`Rig/Vessel/Master/From/Date`, `Date/Vessel/Master/From|For`) are column names the page does not print; 3 of the 79 rows, 17 cells. (c) `Callao` kept for the print `Cal'ao` (a damaged l, an extra mark, not another letter). (d) Hyphen-split destinations (Kapaa, Punaluu, Honomu, Hanamaulu) are joined as the schema allows. (e) Doubtful digits kept: Gaelic `Feb. 6` and China `Mar. 30` (inked; both agree with the foreign mail table), Warrimoo `Apr. 13`, Mohican `January 23`.
- Nothing was inferred: no port or date in the key is missing from the print. The "from"/"for" words are dropped as before.
- `validate_gt.py` crashes on another file (a `files` entry that is a string, present before this round, not touched); TC-NEWS-05 validates with `validate_file` (no problems, sha256 matches).

### Task 2: the parquet check
- New `eval/harness/parquet_check.py`: per shard, the output must carry the shard's columns (same list when the output gives one) and every column as a field (name or camelCase) with a compatible type (string stays text, or a whole number when the text is digits, as `edition` and `page` are; integers stay integers, floats accept integers; null only where the shard has null), plus the same record count and text equality as before. `parquet_check` = share of the 3 shards that pass all of it; `parquet_schema_rate` = schema part alone.
- `parquet_load_rate` is computed exactly as before and still feeds the cap (below 1.0 caps the score at 3). The official score is still the band of `row_recovery` with its caps. The three new numbers are secondary.
- `alt_mean_score` = mean(row_recovery, parquet_check); `alt_mean_band` = what that mean would get under `bands.json` for NEWS-05 (`map_score`, floor 1, caps not applied; it is shown only as "alternative reading: mean of both halves = X, band Y (not the official score)" in the notes).
- Tests: `eval/tests/test_round5c.py` (8 tests on generated parquet shards and stubbed CLI output: faithful pass, missing column, wrong types, dropped record, altered text, no column list, the mean and its bands, run() leaves the official score untouched, a schema failure the old load rate cannot see). `pytest eval`: 115 passed.

### Result on the current build (report only, nothing in product changed)
- NEWS-05 row_recovery: before 0.000 (score 1), after 0.000 (score 1); cell_match 0.006 both times, 334 cells, missing group labels 2 (ARRIVE, LEAVE). The four fixed cells do not change it because the build recovers almost none of the sheet's rows. Official score 1 before and after.
- Parquet: all 3 shards pass: load rate 1.0, schema rate 1.0, parquet_check 1.0.
- Alternative reading: mean of both halves = 0.500, band 2 (official band 1).

### What this round taught
- Why needed: the key was a vision transcription that normalised print (periods, a misprint) towards what the line "should" say, which a literal harness charges as a miss; and the parquet half was checked by counts only, so a dropped column would have passed.
- Why not right first time: punctuation and misprints were not re-read at high DPI, and the parquet check compared only `text`.
- Next: when transcribing, copy abbreviations and misprints literally and mark doubtful glyphs in the note instead of correcting; for any new key, run one pass specifically for punctuation of repeated abbreviations (rig, Stmr, Am.).

### Round 5c, Fable's ruling on the three judgement calls (merged with claude/project-thread-9qje7m at 03554f3)
- (a) Dates taken from the printed day heading stay in the key. No change.
- (b) Unscored rows: optional item field `unscored_rows` (indices into `rows`) with an `unscored_note`. `recipes.apply_marks` removes those rows before matching, so their cells and the row are not counted, and `header_rows` shrinks by the unscored header rows; body cells and the per-row column count still count. Set on row 0 of vessels in port, arrivals and departures (13 header cells, 3 rows). Documented in `eval/ground_truth/SCHEMA.md`.
- (c) Accepted alternates: optional item field `alternates` = `[{row, col, accepted[], note}]`, compared with the usual cell normalisation (numeric tables also by number), generic for any table. The key now holds the printed text and lists the intended reading: Gwinedd `Liverpool, via Cal'ao` (accepted `Liverpool, via Callao`) and Alameda `Mdr. 31` (accepted `Mar. 31`), each with a page-image note. These are the only alternates in the file.
- Tests (generated fixtures, `eval/tests/test_round5c.py`): unscored row not scored or counted and column count still checked; index shifting; alternate accepts printed and intended reading and nothing else, and is inert without the list; numeric cells and a joined header. `pytest eval`: 119 passed; typecheck clean.
- NEWS-05 on the current build (report only): before this ruling (round 5c first commit) row_recovery 0.000, score 1, 334 cells, 79 rows; after 0.000, score 1, 321 cells, 76 rows (cell_match 0.006, missing group labels still 2: ARRIVE, LEAVE). Parquet check 1.0. Alternative reading: mean of both halves 0.500, band 2 (official band 1). Product output not read beyond these scores.

## Review round 5d: harness

Branch wp/harness-r5d. Two reviewer rulings. Measured (own check) on the current build; nothing in product code touched; no tuning.

### 1. FORM-01 test set widened from 3 to 20 IRS forms
- Set: all 20 `irs_*.pdf` in corpus-full/forms_and_printouts (1040, Schedules 1, 2, 3, A, B, C, D, E, 1099-MISC, 1099-NEC, 2848, 4506-T, 4868, 8949, 941, SS-4, W-2, W-4, W-9). Was W-4, W-9, 1040.
- Method (unchanged, applied to all 20, no transcription): truth = widgets of the original fillable form read with pypdf (`formutil.field_boxes`), type text or checkbox only (choice and push buttons not scored, as before); input = same form flattened by `formutil.flatten_form` (AcroForm, XFA and every widget removed); match = IoU >= 0.5 per page (`metrics.match_boxes`), same type rules.
- Score: micro-F1. Matches, false positives and misses are summed over all fields of all 20 forms, then precision, recall and F1 are computed once. A form with many fields (W-2 540, W-4... ) weighs by its field count. `n` = truth fields = 2375 (was 278).
- Method and file hashes are recorded in `eval/ground_truth/FORM-01.sources.json` (filename, sha256 of the corpus-full file, pages, text and checkbox widget counts), regenerated by `python -m harness.form01_sources --write <corpus>`. A hash mismatch raises NoGroundTruth. Code: `eval/harness/form01_sources.py`; case: `cases/tc_form_01.py`.

| | forms | metric | score | n fields | precision | recall |
|---|---|---|---|---|---|---|
| before (run r5d-form01-before3) | 3 | field_f1 0.886 | 4 | 278 | 0.818 | 0.968 |
| after (run r5d-after) | 20 | field_f1 0.686 | 3 (status Failed: below the goal's pass score) | 2375 | 0.683 | 0.690 |

By type after: text 1301/2028 found, checkbox 337/347. Overlaps 0, AcroForm valid on all 20.
Per-form F1: f1040 0.941, f1040s1 0.719, f1040s2 0.758, f1040s3 0.690, f1040sa 0.462, f1040sb 0.698, f1040sc 0.843, f1040sd 0.268, f1040se 0.893, f1099msc 0.823, f1099nec 0.809, f2848 0.529, f4506t 0.619, f4868 0.750, f8949 0.191, f941 0.610, fss4 0.751, fw2 0.642, fw4 0.838, fw9 0.594.
The old 3-form set was the best-performing part of the build (W-4 0.838, 1040 0.941; W-9 0.594 pulled it down); the weak forms (8949, 1040 Sch D, Sch A, 2848) were not in the sample. Result is reported as it fell.

### 2. Output-name collision (MISC-03 and every other case)
- Cause: every case built its CLI tag as `filename[:20]` (or `[:12]`, `[:14]`, `[:24]`); the three MISC-03 index files share their first 20 characters (`sim_christian-herita`), so all three mapped to one output name. Round 3's `unique_stem` renamed the repeat with a counter, which hid the problem rather than preventing it.
- Fix: `Ctx.tag(name, n)` = first n characters of the name + `-` + sha1(full name)[:6]; every tag in all 22 case files that sliced a file name now uses it (MISC-03 now writes `...-8ec32f.json`, `-9286b4.json`, `-a706db.json`). `Ctx.cli` now raises Failed if two different input names map to one requested stem in a case (no silent rename). NEWS-04 passed no tag at all in its file loop; now has one.
- Tests (`eval/tests/test_round5d.py`): the three real MISC-03 names collide under `[:20]` and not under `Ctx.tag`; tags unique over every file name in the ground truth and the FORM-01 list for n in 12, 14, 16, 20, 24; `cli` refuses two inputs with one name; AST scan of every case file fails if any `tag=` expression slices a name, or if a `cli` call inside a loop has neither tag nor out_name (one parametrised test per case file); FORM-01 truth reading and flatten on a generated fixture. Two older tests' stub contexts got a `tag` attribute (round 3 MAN-01, round 5c NEWS-05).
- MISC-03 score on the fixed harness: group_quality 0.920, score 4, n 186 (output names now distinct). FORM-02, FORM-03, FORM-05 re-run after the change: unchanged (5, 5, 5).

### What this round taught
- Why needed: the first collision fix patched the symptom (rename on repeat) in one place while the cause, truncating names to build tags, stayed in 22 case files. A 3-form sample also hid weak forms.
- Why not right first time: no test looked at all cases at once; the sample was chosen by convenience.
- Next: new cases get tags only through `Ctx.tag`; the AST test fails the build otherwise. Test sets for per-file goals should list the whole category when truth is mechanical.

## Review round 5d: RES-02

Checker: independent (did not build). Change under review: RES-02 part of merge 973ecf0 (`git diff ec85444 wp/r5-fours -- src/layout`).

### 1. What does "research paper" key on? Verdict: NOT acceptable as stated
Fixes 3 and 4 are gated on `kind === 'paper'` in `src/engine/layout/page.ts`:
- `const isBanner = (r: Box) => kind === 'paper' && r.w >= 0.8 * page.width && r.h <= 0.2 * page.height && (r.y <= 0.02 * page.height || bottom(r) >= 0.98 * page.height);`
- `if (kind === 'paper' && s.box.y + s.box.h / 2 < b.box.y) continue;` (absorbFragments)
- `ratio < (ctx.kind === 'paper' ? 1.35 : 1.6)` (running-head test)

`kind` is the caller's `--kind` option. The harness hard-codes it per goal (`eval/harness/commands.py`: `"RES-02": C("reflow", ... "--kind", "paper" ...)`), i.e. it comes from the corpus category. It is not read from the page. There is a structural guess (`guessKind` in `document.ts`: two or more tall bodies on >=50% of pages, page wider than 0.9 x height, width > 500), but it does NOT call the slide deck a paper: measured with no `--kind`, nasa_20250004156 (the slide file) is guessed "book", nasa_20250006213 "book", nasa_19730022970 "manual". So in auto mode fixes 3 and 4 never fire for the file they were written for; they only fire because the harness names the category. That is exactly the "keys on CLI --kind passed in by the harness" case. The constants (0.8, 0.2, 0.02/0.98 page fractions, 1.35 vs 1.6) are generic fractions, not corpus lookups, but 1.35 is tuned on one slide (title 1.55 vs body).
Fix: drop the kind gate and key on page structure (banner = full-width top/foot picture with text over it; heading-above-host = fragment centre above host top and larger than body), then re-run the all-kind diff below. Fixes 1 and 2 (bullet marks) are ungated and structural: fine.

### 2/3. Harm check (base ec85444 vs 973ecf0, `reflow --pages 1-6 --ocr off --format md`, kind as the harness passes it: book/manual/newspaper; misc and spot files with auto)
Files with zero output difference (identical): books: heandsheorapoet02, headgearantique00, helperforfurnacerepairs, hannahjane00, nationalelectric00, henrywilsonschoo00; manuals: airservicemedic00, FM16-100, st-31-179 Vietnam handbook, nationalforestm01, provisionalinst00, CAT11099675082; misc (auto): sim_dial_1917 index, censusstatistic00, sim_christian-heritage index; auto on books hawncourseinpub01, gospelwoeslents01; papers (--kind paper): 9 of 11. One newspaper (portsmouth 1894 sample). That is 6 books, 6 manuals, 3 misc, 2 auto-books: no change at all.
Files that changed:

| File | Kind | Diff | Class |
|---|---|---|---|
| hawaiian-gazette-1902-03-18 p4 | newspaper (auto also) | noisy 6-column page; block order reshuffled (shipping list/court text), same cross-column splices before and after; "SATURDAY IN CIRCUIT COURT" now followed by Judge Robinson text instead of junk | neutral |
| oakland-tribune-1898-11-25 p1 | newspaper | line order reshuffled inside a noisy region, same tokens (±14 lines); spliced lines in both | neutral |
| hawaiian-gazette-1896-04-14 | newspaper | stray "•" kept in 2 places, one "—" dropped, "OP HAMBURG" heading split from its figures | neutral (slightly worse on the stray bullets) |
| portsmouth-daily-times 1895-06-12 | newspaper | "Third”" split to its own paragraph; one stray "•" kept | neutral |
| nasa_20250006213 p1-2 (paper) | paper | NASA STI list items now keep their "•" and stay separate lines; two mid-line bullets | better/neutral |
| nasa_20250004156 p3 (slide, paper) | paper | title "Case description" now kept, "Experiment" and bullet list in right order, no "• • • •" lead line; BUT "CFD" heading is demoted into the citation line and its bullets are split ("conference..." separated from first bullets) | mixed: top half better, CFD block worse |

Cause for the newspaper changes: fix 1 lets any single bullet-like token (OCR noise "•") join the line next to it ignoring the whitespace river, up to 2.2 x its height. On newspapers with noisy OCR this only moves junk. No regression found in clean books, manuals or misc. Caveat: samples are text-layer only (`--ocr off`) pages 1-6; scanned pages with OCR bullets not tested. Newspaper pages are unreadable either way, so "neutral" there means no new real sentence was broken that was intact before.

### Should the RES-02 5 count?
Measured effect (0.807 -> 0.938) is real and caused by the slide page, and I found no harm to non-paper kinds. But the two fixes that produced most of the gain are gated by the harness-supplied `--kind paper`, and auto-detection would not enable them on that file. Recommendation: do not count the 5 as a product score until fixes 3 and 4 are re-keyed on page structure (see Fix above) and RES-02 re-run with the same CLI; as is, it is a harness-category score. The slide page also still has a visible regression (CFD heading folded into the citation), so "flawless" is not met either.

## Review round 5d-2: RES-02

Checker: independent. Under review: wp/r5-fours at 844e787 (not merged). Three sides compared: pre-fix ec85444, first rework e20bcee ("v1", what the builder calls before), 844e787 ("after"). Outputs: `reflow --pages 1-6 --ocr off --format md`, kind as the harness passes it. Unit tests for layout/reflow pass (75). Renders were looked at in the Oakland pages only (see 3).

### (1) No kind / file-name / category rule: confirmed
No `'paper'` test is left in `src/engine/layout` (only the type and `guessKind`). The rules now read:
- banner: `r.w >= 0.8 * page.width && r.h <= 0.2 * page.height && (r.y <= 0.02 * page.height || bottom(r) >= 0.98 * page.height)` plus text over it of at most 14 words on at most 2 rows (`rowCount <= 2`).
- title: `if (nLines <= 2 && overBanner(c, ctx) && !NUMBERISH.test(compact)) { c.type = 'headline'; ... }`; head test is back to `ratio < 1.6 && !overBanner(c, ctx)`.
- absorb: `if (s.box.y + s.box.h / 2 < b.box.y && s.h > b.h * 1.05) continue;`
- heading above bullet list not demoted: `isBulletList(r)` (more than half the lines open with a bullet mark), `r.box.y - bottom(c.box) <= bodyHeight * 2`.
- lone bullet: `bulletLefts.get(Math.round(a.box.x / 2)) >= 2` (needs another bullet at the same left edge). reflow list: `bulletLefts.length >= 2 && >= lines.length*0.5 && spread <= h*0.5`.
All keyed on page geometry and text shape; constants are page fractions and type-size ratios (0.8/0.2/0.02, 14 words/2 rows, 1.05, 2 x bodyHeight), not file-specific. 14 words / 2 rows is a judgement number, tested only on one banner, but not a corpus lookup. Verdict: acceptable.

### (2) Slide nasa_20250004156 p3: confirmed by looking at the page
Output now reads: "## Case description" (heading kept), "Experiment • Testing conducted..." then four separate bullets, the citation, "### CFD" as a heading with its 5 bullets each as its own paragraph. Same in auto mode (no --kind). Leftovers: "Experiment" label still prints on the first bullet's line (builder lists it); the "CFD results ... SciTech / conference." bullet is split in two by the coloured words. The CFD regression from round 5d is gone. Also better vs pre-fix: nasa_20190029042 bullets now one per paragraph (14 lines), nasa_20250006213 STI list keeps "•" per item.

### (4) Harm check: books, manuals, misc, papers
Zero change (identical to pre-fix and to v1): 6 books (heandsheorapoet, headgearantique, helperforfurnacerepairs, hannahjane, nationalelectric, henrywilsonschoo), 2 books on auto (hawncourse, gospelwoeslents), 6 manuals (airservicemedic, FM16-100, st-31-179, nationalforestm01, provisionalinst00, CAT11099675082), 3 misc on auto (sim_dial index, censusstatistic, sim_christian-heritage), 8 of 11 papers. No regression there.

RES-02 with the harness scorer (eval/run.py, RES-02, run from each worktree; auto mode by overriding the command table in a throw-away script, eval/ untouched):
| | pre-fix ec85444 | 844e787 |
|---|---|---|
| --kind paper (harness default) | 0.807 (4) | 0.938 (5) |
| no --kind | 0.794 (4) | 0.924 (5) |
So the 5 no longer depends on the category flag.

### (3) Newspapers (4 pages). Important: the "92 / 180 / 44-54" deltas are measured against v1, not against the real base
Diff lines, same tokens in all cases (sorted-token diff 0, Oakland 4):
| Page | pre vs after | v1 vs after | pre vs v1 |
|---|---|---|---|
| Hawaiian Gazette 1902 | 0 (identical) | 44 | 44 |
| Hawaiian Gazette 1896 | 6 | 8 | 12 |
| Portsmouth 1895-06-12 | 6 | 12 | 6 |
| Oakland Tribune 1898-11-25 | 44 | 92 | 80 |
So against the pre-fix state the branch moves much less than v1 did; most of the "reshuffle" is v1 being partly undone (Hawaiian 1902 is back to pre-fix exactly). All four pages are text-layer noise (columns already interleaved), so "intact" means a readable paragraph.
Regions (pre-fix vs after):
- Oakland p2 football story (renders looked at): paragraph order rearranged, both orders are out of reading order and spliced mid-sentence. Neutral.
- Oakland p6 hotel list: "In such a case, America's first object." now its own paragraph, no longer glued to the hotel names. Slightly better.
- Oakland p6 "of talent. Excellent music has been": fragment now typed a `###` heading. Slightly worse (cosmetic).
- Oakland p5 oil-storm column (rendered): WORSE, a real regression. Before (and in v1) the "LOS ANGELES ... windstorm ... At Pasadena ... storm ceased at sunrise" paragraph was one paragraph. After: its text is merged line by line into the "SAN FRANCISCO ... telephone message ... Big Dipper mine" block next to it (left column, H. Waterhouse death), so the LA paragraph and the Waterhouse item are woven together; "The extent of the damage ... gallons of ..." is spliced into another column in both versions. One intact paragraph is lost.
- Hawaiian Gazette 1896 (3 hunks, text only): "OP HAMBURG" heading separated from its figures (the figures line now typed ### instead of body); lone "•" dropped. Neutral.
- Portsmouth (1 hunk, text only): timetable "Easthound 11.33 a.m / •2.52 p.m" now split into lines. Neutral to slightly better.
- Hawaiian 1902: no change vs pre-fix (v1's reshuffle reverted).
Not done: renders of the Hawaiian 1896, Portsmouth and 1902 pages (judged from text; the changes are one to three hunks each and they are noise-text pages).

### Verdict
- RES-02 5: should count. It holds with and without `--kind` (0.938 / 0.924), no rule keys on kind, file or category, and the slide page is visibly right (title, bullets, CFD heading).
- Safe to merge: yes with one noted caveat. No change at all on 14 books/manuals/misc and 8 of 11 papers; newspapers (already unreadable in the text layer) stay within a few hunks of the pre-fix output, one of which (Oakland p5 oil-storm paragraph woven into the Waterhouse item) is a genuine small regression. If NEWS-03/04 matter for the next round, trace that one to the fragment rule (absorb ungated) or the demoteFragments bullet-list guard. Not a merge blocker: NEWS-03 0.7206 and NEWS-04 are unchanged per the builder, and I did not re-run them.

## Review round 5e: hints

Branch wp/harness-r5e. Fable's ruling: the harness must not pass the document kind from the corpus category; the app detects it unless the UI lets the user choose. Measured (own check) on the current build; no product code touched; nothing tuned.

### (a) Every corpus-derived hint on a command line
Source: `eval/harness/commands.py`. Only two flags are derived from category or goal; there is no language, document-type, category flag or per-file page range on any command line.

| Goal | Command | Hint |
|---|---|---|
| NEWS-03 | reflow | `--kind newspaper` |
| NEWS-04 | layout | `--kind newspaper` |
| BOOK-01, BOOK-02 | reflow | `--kind book` |
| BOOK-03 | tts | `--kind book` |
| MAN-01 | reflow | `--kind manual` |
| RES-02 | reflow | `--kind paper` |
| RES-06 | clean | `--force` (the only way the CLI re-writes a level scan) |

Not hints (the request itself): FORM-04 `--pii all --signatures`; MAN-06 `--keywords-file` (the terms come from the ground truth, as a user would type them); `--format`, `--out`, `--out-dir`. Nothing reads the folder or file name to pick an option.

One more selection that is not on a command line and is reported, not toggled: most cases hand the CLI a PDF cut to the pages the ground truth covers (the CLI gets no `--pages`). The app has a "Pages (optional)" box (`PAGES_OPTION`, id `pages`), so a page range is a user choice, but the harness picks the range per file from the ground truth. It cannot be dropped: there is no key for the other pages.

### (b) Does the UI offer the same choice?
Read `src/components/tools/runners/tools.ts` (the `TOOLS` list that `ToolsHub.tsx` and `ToolView.tsx` render; the only option control kinds are `text`, `checkbox`, `textarea`). `grep kind src/components` finds no document-kind control anywhere.
- `--kind`: NOT offered. "Read as text" is `{ id: 'text', ... options: [PAGES_OPTION], action: 'Read as text', run: runReadAsText }`, and `readText()` calls `const kind = guessKind(laid); laid = relayout(laid, kind);` itself. The page shows the result as a number row `Layout: <kind>`, read-only. No tool for layout, TTS or paper/manual choice exists; the tool ids are searchable, text, tables, bookmarks, split, word, fillable, redact, batch.
- `--force`: NOT offered. There is no clean/optimise tool at all in `TOOLS`, so no option to re-write a level scan.
- For contrast, the redact tool does offer the user's choices (checkboxes `pii-ssn`, `pii-ein`, `pii-account`, `pii-card`, `pii-id9`, `signatures`; textarea `keywords` "Words or phrases to remove", "One per line"), which is why FORM-04 and MAN-06 are not hints.

### (c) Auto mode in the harness
- `commands.py`: `Hint(flag, nvalues, ui_offered, ui_evidence)`, table `HINTS` (goal to hints, evidence quoted), `official_mode(goal)` = `hinted` only if every hint of the goal is `ui_offered`, else `auto` (None for goals without hints), `strip_hints(key, args)`. All 8 affected goals are `auto` today, so their official scores below are the auto scores. To make a hinted run official later, set `ui_offered=True` with the new control quoted.
- `core.py`: `Ctx.hints_on`; `Ctx.cli` drops the hint flags and their values when it is off; `run_case(ctx, module, hints=None)` runs the goal's official mode (or a forced one, marked `hint_official=False`); each record carries `hint_mode` and `hint_official`; outputs of the second mode go to a separate folder.
- `run.py`: `--hints official|on|off` (default official) and `--no-other-mode`. By default every goal with hints runs in its official mode (this is what `--all` rolls up) and then in the other mode; the other mode lands in the record's secondary values (`other_mode`, `other_mode_score`, `other_mode_metric`, `other_mode_value`, `other_mode_status`) and is printed under the goal. `--hints on|off` forces one mode (no second run, not official).
- Tests, generated fixtures only, `eval/tests/test_round5e.py` (8 tests): flag and value stripping; every `--kind`/`--force` in `COMMANDS`/`EXTRA` must be in `HINTS` (a new hint cannot slip in); official-mode rule; the UI claims checked against `tools.ts` (no option id `kind`/`force`, Read as text has pages only); argv with and without hints through a stubbed subprocess; goal without hints unaffected; secondary other-mode record; rollup uses the official record. `pytest eval`: 173 passed; typecheck clean.

### (d) Both modes on the current build (run ids r5e-<GOAL>, small result files kept in eval/results)

| Goal | Metric | Official (auto) | Secondary (hinted) |
|---|---|---|---|
| NEWS-03 | kendall_tau | 0.7206, score 4 | 0.7206, score 4 |
| NEWS-04 | block_f1 | 0.0663, score 1 | 0.0663, score 1 |
| BOOK-01 | clean_flow | 1.0, score 5 | 1.0, score 5 |
| BOOK-02 | clean_word_rate | 0.9826, score 5 | 0.9826, score 5 |
| BOOK-03 | tts_cleanliness | 0.9464, score 4 | 0.9464, score 4 |
| MAN-01 | step_accuracy | 1.0, score 5 | 1.0, score 5 |
| RES-02 | kendall_tau | 0.7983, score 4 | 0.9380, score 5 |
| RES-06 | figure_ssim | 0.9764, score 3 (Failed, cap size_ratio > 0.8) | 0.9741, score 5 |

Reading it: seven of the eight are equal or nearly so because the kind is only used for "a few thresholds": newspapers and books are detected correctly (12 of 12 each), so NEWS-03, NEWS-04, BOOK-01, BOOK-02, BOOK-03 give identical numbers; MAN-01 is 1.0 both ways although most manuals are detected as book (the thresholds that differ do not touch its numbered steps on these pages, not investigated further). The two that move are the two the reviewer suspected: RES-02 loses one point (the page-structure fixes keyed on `kind === 'paper'` never fire, because detection never says paper), and RES-06 drops from 5 to 3 because without `--force` the clean tool leaves the level scan alone (a user of the app has no such tool or option). Official total changes accordingly for those two goals only.

### (e) Detection vs the folder: confusion table
Method: the product's own detection, `openAndLayout(..., kind: 'auto')` in `src/engine/layout/run.ts`, which calls `guessKind` (`src/engine/layout/document.ts`) on the laid-out pages, exactly as the CLI does without `--kind` and as the app's Read as text does. Script `eval/tools/guess_kind.ts` only calls it, with OCR on auto, 3 pages per file (first, middle, last, same for every file) instead of every page because newspaper pages take 40 to 100 s each. Files: all 84 PDFs of corpus-full (the 3 non-PDF files of the corpus cannot be opened; all 84 PDFs open fully, none is a cut copy, so "intact" is every file). Per-file results: `eval/results/r5e-kinds.json`. Measured (own check), sampled pages, not the whole file.

| folder (true category) | newspaper | book | manual | paper | files |
|---|---|---|---|---|---|
| newspapers | 12 | 0 | 0 | 0 | 12 |
| books | 0 | 12 | 0 | 0 | 12 |
| manuals_and_instructions | 0 | 12 | 4 | 0 | 16 |
| research_papers_and_tables | 0 | 9 | 2 | 0 | 11 |
| forms_and_printouts | 1 | 17 | 2 | 0 | 20 |
| index_cards_and_misc | 0 | 13 | 0 | 0 | 13 |

Agreement with the folder: newspapers 12/12, books 12/12, manuals 4/16, papers 0/11 (nothing is ever guessed "paper"). Forms and misc have no kind of their own, so every guess is a "wrong" kind there but is not scored by a kind-keyed goal.

Worst confusions (true category guessed as another):
- Papers called book: nasa_19730022970, nasa_19750006642, nasa_19930092590, nasa_19930092795, nasa_19940012018, nasa_19990008037, nasa_20190029042, nasa_20250000680, and nasa_20250004156 (the slide deck, the file the RES-02 fixes were written for): all `book`.
- Papers called manual: nasa_20030000845 (videogrammetry), nasa_20250006213 (hover validation).
- Manuals called book: 12 of 16: airservicemedic00deptgoog, CAT11098984033, CAT11098984045, CAT11099675064, CAT11099675082, CAT31368063012, FM16-100, handbookforunite00unit, handbookgrain00unit, manualinteriorg01stafgoog, nationalforestm01servgoog, st-31-179 Vietnam handbook.
- A form called newspaper: irs_f4506t; forms called manual: irs_f1040se, irs_fw4; 17 forms called book (all other IRS forms).
- Index/catalogue files called book: all 13 (sim_dial_*, sim_christian-heritage_*, sim_wireless-age_*, sim_journal-of-religion_*, catalog/census files).
Why "paper" never fires: `guessKind` needs two or more tall body blocks on at least half the pages and a page wider than 0.9 x its height; portrait two-column papers fail the second test, so even real two-column papers fall through to book.

### What this round taught
- Why needed: a flag that is cheap in the CLI was passed from the corpus category, so the harness scored a configuration no app user can reach, and the product code gated by it could look good without ever running in the app.
- Why not right first time: the command table was written as "what does the CLI accept", without asking "who would choose this in the app".
- Next: any option added to `commands.py` that comes from a category or goal goes into `HINTS` with the UI control quoted or `ui_offered=False` (the test fails otherwise). Re-run `eval/run.py --goal <id>` to read both modes beside each score. The product-side follow-ups (key RES-02 fixes on page structure; make `guessKind` see two-column papers and manuals) belong to the feature owners, not this harness.

## Review round 6a: kind detection

Checker: independent (did not build it). Branch wp/chk-kind6, a copy of wp/r6-kind. No product code, no eval/ change. Measured (own check): the 41 held-out PDFs listed in NOTES-FIX-kind6.md (even positions per folder, files sorted in C locale, which I re-derived and which matches the builder's list exactly), 3 pages per file (first, middle, last, same sample as round 5e), laid out with scripts/dump-laid-pages.ts (OCR auto, image evidence on), then the new `detectKind` (scripts/kind-table.ts -v) and the old `guessKind` (temporary detached worktree of claude/project-thread-9qje7m, removed afterwards) on the same dumps. Newspaper pages are caught by the first rule (wide page, 3+ narrow columns) so they carry no features.

### 1. Confusion table on the held-out half (new detector; form and index count as "paper" in kind terms)
| folder | book | newspaper | manual | paper | form | index | slides | files |
|---|---|---|---|---|---|---|---|---|
| books | 6 | 0 | 0 | 0 | 0 | 0 | 0 | 6 |
| newspapers | 0 | 6 | 0 | 0 | 0 | 0 | 0 | 6 |
| manuals_and_instructions | 7 | 0 | 1 | 0 | 0 | 0 | 0 | 8 |
| research_papers_and_tables | 2 | 0 | 0 | 1 | 0 | 1 | 1 | 5 |
| forms_and_printouts | 2 | 0 | 2 | 0 | 6 | 0 | 0 | 10 |
| index_cards_and_misc | 2 | 0 | 0 | 0 | 2 | 2 | 0 | 6 |

Old detector on the same files: every file is book except the 6 newspapers (newspaper) and supplementtocowt359 (manual).

Right before / after (right = label equals the folder; for papers a slides or index label is not counted):
| folder | before | after |
|---|---|---|
| books | 6/6 | 6/6 |
| newspapers | 6/6 | 6/6 |
| manuals | 1/8 | 1/8 |
| papers | 0/5 | 1/5 (2 or 3 of 5 if the engine kind "paper" is what counts: the slide deck 2025 is called slides, which maps to paper, and nasa_1993 is called "index" by accident) |
| forms | 0/10 (old has no form) | 6/10 |
| index | 0/6 (old has no index) | 2/6 |
| total | 13/41 | 22/41 |
Files that went from right to wrong: none. Files whose engine kind changed from the old one: forms f1040s1/s3/sb/sd/f2848/f941 and index (christian-heritage, dial_1906) and nasa_1993/1999/2025 book to paper (all fine or neutral); irs_f4868 and irs_fw9 book to manual (new, see below). Everything else is unchanged.

### 2. Looking at the pages (renders were in _tools/chk-kind6, 100 DPI, deleted)
Wrong files, judged by eye:
- irs_f1099msc, irs_fw2 (book): sampled pages are an IRS cover note in prose, then the form copy (boxes, 2 per page), then an instruction page. "Form" is the right answer for 2 of 3 pages; the cover prose pulls it to book. Wrong, but the same as the old detector. The form copies carry rule/frame evidence of 46 to 60 frames per page that the form score does not use enough.
- irs_f4868, irs_fw9 (manual): a form page plus pages of numbered instructions. Manual is defensible (it is half instructions), form is better. New behaviour vs old (book), and the engine's manual kind only turns numbered paragraphs into steps, so low risk. Named exception.
- censusstatistic (book): Google front page, a dot-leader statistics table, a dark scan cover. Book is reasonable; the folder label is an odd one.
- sim_dial_1917 and sim_wireless-age (form, should be index): obviously indexes (leader dots to page numbers, alphabetical). Called form because the form score fires on dot leaders and the index test fails on numEnd (0.05 and 0.06: the page number sits in its own column so the line end regex misses it). Cosmetic: both map to paper.
- sim_journal-of-religion (book, should be index): a clear index in two pages. Missed (alpha 0.62, below the 0.65 line; formScore 1). Costs book rules on an index, as the old detector did.
- 4 manuals called book (CAT...045, CAT...082, FM16-100, nationalforest) and airservicemedic, handbookgrain, mata: book pages in 1 column, a Google boilerplate page, plates, a cover. A scanned manual that is plain prose looks like a book; the sampled pages carry no manual signal. Honest. Not fixable from page structure.
- nasa_1975 (book): cover, a rotated figure page, a figure page: no text to judge. nasa_2019 (book): a slide deck (large type, landscape), but under 40 words per page so slides never fires. Wrong, small harm (book rules on slides).
- nasa_1993 (index): cover, a plot, a blank. 45 short lines from the plot axes ended in numbers. Wrong label, kind accidentally right (paper).
- nasa_2025 (slides): it is a slide deck of a paper: right.
Right files checked: irs_f941 (form: yes), supplementtocowt359 (manual: numbered 1., 2., 3. paragraphs and (a)/(b): yes), nasa_1999 (paper: ACC paper, two columns, equations, figure caption: yes), sim_christian-heritage (index: yes), irs_f1040sb (form: yes). All reasonable.

### 3. Form versus index line (alpha >= 0.65, margin 0.03)
Held-out scores (alpha = fraction of line initials in non-decreasing order; the other two numbers are what actually decided):
| file | folder | alpha | numEnd | guess |
|---|---|---|---|---|
| f1040s1 | forms | 0 (under 30 letter initials) | 0.22 | form |
| f1040s3 | forms | 0.55 | 0.10 | form |
| f1040sb | forms | 0.61 | 0.12 | form |
| f1040sd | forms | 0.56 | 0.29 | form |
| f1099msc | forms | 0.55 | 0.04 | book |
| f2848 | forms | 0.58 | 0.02 | form |
| f4868 | forms | 0.54 | 0.10 | manual |
| f941 | forms | 0.56 | 0.14 | form |
| fw2 | forms | 0.51 | 0.02 | book |
| fw9 | forms | 0.51 | 0.05 | manual |
| censusstatistic | index | 0.58 | 0.33 | book |
| christian-heritage | index | 0.78 | 0.54 | index |
| dial_1906 | index | 0.73 | 0.41 | index |
| dial_1917 | index | 0.63 | 0.06 | form |
| journal-of-religion | index | 0.62 | 0.25 | book |
| wireless-age | index | 0.78 | 0.05 | form |
Held-out forms top out at 0.61 (margin 0.04 under the line, in line with the builder's tuned range of 0.52 to 0.62, and no form crossed it), index files that were found sit at 0.73 to 0.78. So the line did not hurt anything on held-out. But it is not what separates the classes: the two index files that fail do so on numEnd and indexScore (wireless-age has alpha 0.78 and still fails), and two index files (journal-of-religion 0.62, dial_1917 0.63) sit 0.02 to 0.03 under the line, as close to it as the forms are on the other side. Margins are thin and the sample is 16 files; treat 0.65 as fitted. Because form and index both map to kind paper, a swap between them changes only the label shown in the app, never the layout.

### 4. Code check (src/engine/layout/kind.ts, read in full)
No file names, no corpus names or folder names, no metadata, no AcroForm, no category input: `detectKind(pages)` takes only laid-out pages (size, words, blocks, lines, rule/frame counts). Signals quoted from the code:
- newspaper: `medianWidth >= 800 && cols >= 3` (cols = body blocks with 12+ lines narrower than 30% of the page); later `cols >= 4 && formMarks < 0.04`.
- slides: landscape >= 0.6 of pages, `wordsPerPage < 220`, median 8 words or fewer per line, text height / page height >= 0.028.
- form: FORM_MARK regex (underscore runs, dot leaders, check-box glyphs, "enter the amount", "1a ... 12" line references), mean rules >= 25 or frames >= 8, `shortFrac >= 0.35`, `wordsPerPage >= 500`; needs formScore >= 3 and formMarks >= 0.02.
- index: `shortFrac >= 0.5`, `proseFrac < 0.2`, line-end page numbers, alphabetical initials, needs `alpha >= 0.65` or (numEnd >= 0.2, shortFrac >= 0.6, proseFrac < 0.15, formScore < 3).
- paper: caption regex (Figure N, Table N, Plate N) with an Abstract/References-type heading, numbered section heading or two side-by-side columns.
- manual: STEP regex (1., a., (1), (a)), WARNING/CAUTION/NOTE lines, imperative-verb lines, parts-table words (Part No, Qty ...), falls back to marker ratio >= 0.04.
Thresholds are numbers fitted on the builder's half; no lookup by name. One style note: the PARTS and IMPERATIVE word lists are English-only, fine for this corpus. Passes the scoring-honesty rule.

### 5. Harness, auto mode (eval/run.py --goal X --run-id chk6-X), this branch
| goal | builder's number | mine |
|---|---|---|
| RES-02 | 5 (kendall_tau 0.938) | 5 (0.938001), the hinted second mode also 5 (0.938001) |
| MAN-01 | 5 (step_accuracy 1.0) | 5 (1.0) |
| MAN-04 | 4 (0.8333) | 4 (0.833333) |
| BOOK-03 | 4 (0.9464) | 4 (0.946429) |
| NEWS-03 | 4 (0.7206) | 4 (0.720632), hinted second mode also 4 |
All five confirmed.
Result folders deleted.

### Verdict: ship ON
Held-out: 13 to 22 of 41 right, no file went from right to wrong, books and newspapers stay perfect, RES-02 keeps its point, no goal drops. The gains are in the classes the old detector could not name at all (forms 6/10, indexes 2/6, one paper). The detector is page-structure only and the code is clean.
Named exceptions (none blocks shipping on):
1. irs_f4868 and irs_fw9 become "manual" (were book). Harmless for the engine (steps only) but a wrong label in the app.
2. Form and index labels get swapped (dial_1917, wireless-age) or missed (journal-of-religion, census) on held-out; the swap is cosmetic (both are paper). The 0.65 alpha line is fitted, not proven; a held-out index at 0.62 was missed.
3. Manuals remain 1 of 8: old scanned manuals in prose are indistinguishable from books by page structure. Papers from sparse pages (cover, figure) and slide decks under 40 words per page fall to book. Both are what the old detector did, so nothing is lost; a title-words signal (product decision) is the next step.
4. Kind-level "paper" is now returned for forms and indexes; anything later that keys on `kind === 'paper'` must remember that.
Round questions. Why needed: the held-out table is the check the builder said was missing. Why not right first time: the tuning half had only 6 index and 10 form files, and the form/index line was fitted inside a 0.03 margin. Next step: treat these 41 as spent for tuning (new held-out files are needed for the next round); make numEnd that tolerates a separate page-number column, and use rule/frame counts for forms in the app's laid-out path too.

## Review round 6c: text survival

Why: an independent checker found that `clean` drops the hidden OCR text layer of every page it rewrites. No goal measured that, so the score could not see it. Fable ruled: every case that runs a page-rewriting command gets a text-survival check, and destroyed text caps the goal at 2.

**What this changes, in one sentence: nothing about how any goal is measured; it only adds a cap for destroyed text** (no metric, threshold, ground truth, input or command changed; the new secondary numbers and one extra cap appear in the record).

### The check (eval/harness/textsurvival.py)
- Words (NFKC, lower case, letters and digits only) of the INPUT pdf are read with pypdfium2 (invisible OCR text included) and compared with the words of the OUTPUT. Loss is a multiset difference per page: a word that occurs 3 times in the input and twice in the output lost one. Extra output words and a different order cost nothing.
- Page by page when input and output have the same page count; otherwise (split, pipeline, merge) one bag for the document. For a folder of outputs the best count of each word over the folder's PDFs and text/md/json/csv files is used.
- Outside the changed regions: redaction targets are removed from the input's word sequence before comparing (`survival_exclude=` on `Ctx.cli`, used by MAN-06 with its terms and FORM-04 with its PII values); `regions=` (points, top-left origin) is available for any other tool.
- If the input has no text (searchable inputs are stripped by the harness, scanned variants, NEWS-01's image crops) nothing is owed and the check is vacuous for that run; `text_words_in` shows how many words it was measured on.
- Secondary results on every record that ran a page-rewriting command: `text_words_in`, `text_words_lost`, `text_lost_share`, `text_worst_page_share`. The cap line (`cap text_lost_share>0.02 -> max 2 (...)`) is written into the notes when it binds.
- Cap: `text_lost_share > 0.02 -> max_score 2`, added to bands.json for NEWS-01, NEWS-02, NEWS-06, BOOK-05, BOOK-06, MAN-04, MAN-05, MAN-06, FORM-01, FORM-02, FORM-04, FORM-05, FORM-06, RES-04, RES-06, MISC-04, MISC-05 (every goal whose command is in `core.REWRITE_COMMANDS`; a test asserts the list). The share is pooled over all runs of the case (lost words / input words); the worst single page is recorded but does not cap on its own.
- Hook: `Ctx.cli` measures every run of clean, compress, optimise, deskew, searchable, redact, flatten, repair, bookmarks, split, make-fillable, pipeline, archive whose input is a PDF and whose output is a PDF or a folder. No case had to be edited for that.
- Fixtures: the corpus cases feed MAN-05 and RES-06 image-only degraded copies (the text layer is gone before the tool runs), and the searchable cases feed text-stripped pages, so the check would have been blind exactly where `clean` fails. `textfix.run_fixtures` therefore adds two small extra CLI runs per such case on generated scans that carry a hidden text layer (level and 3 degrees skewed, 2 pages, 154 plain words a page, no corpus file). These runs are marked passthrough (they do not touch did_work or timing) and exist only to feed the text check.

### Tests (eval/tests/test_round6c.py, generated data only)
A stand-in tool that rewrites the scan and drops the hidden layer is capped at 2 (level and skewed, on MAN-05, RES-06, NEWS-02, with the cap written into the notes); a stand-in that keeps it scores 5 with no cap; 2 % boundary; word normalisation and multiset counting; redaction targets not counted as lost but other lost words are; regions; folder outputs including split's picked index.json; every rewriting goal carries the cap; `Ctx.cli` hook with a faked npm.

### Did the loss exist in earlier rounds? Yes, in every round. (`clean`, generated scans and the Portsmouth files)
Method: `eval/tools/text_history.py`, detached worktrees of 01a4d69 (round 4 official), 9391a89 (round 5 official), 2fa184f (current integration head) and wp/r6-clean (7345693), each run with `clean` and `clean --force`, outputs deleted after each run. Characters are non-blank characters of the text layer (pypdfium2). Portsmouth files: 1894-06-27, 1895-05-15, 1895-06-12 (three of the five Portsmouth files, the ones NEWS-06 also uses). Generated scans: 2 pages, 308 words, hidden layer, level or skewed 3 degrees.

Characters before, then after, per tree. "plain" = `clean`, "force" = `clean --force`.

| input | chars before | r4 plain | r4 force | r5 plain | r5 force | head plain | head force | r6-clean plain | r6-clean force |
|---|---|---|---|---|---|---|---|---|---|
| Portsmouth 1894-06-27 | 87,324 | 87,324 | 0 | 87,324 | 0 | 87,324 | 0 | 87,324 | 87,324 |
| Portsmouth 1895-05-15 | 86,022 | 45,637 | 0 | 45,637 | 0 | 45,637 | 0 | 86,022 | 86,022 |
| Portsmouth 1895-06-12 | 81,522 | 40,774 | 0 | 40,774 | 0 | 40,774 | 0 | 81,522 | 81,522 |
| generated, level | 2,048 | 2,048 | 0 | 2,048 | 0 | 2,048 | 0 | 2,048 | 2,048 |
| generated, skewed 3 deg | 2,048 | 0 | 0 | 0 | 0 | 0 | 0 | 2,048 | 2,048 |

Words lost (share of the input's words) are 0 % where chars are unchanged, 46.6 % and 50.1 % for the two Portsmouth files in plain mode (only the pages `clean` rewrote), 100 % where chars are 0. Reading it:
- 01a4d69, 9391a89 and the current head behave identically: a rewritten page loses its whole text layer. `--force` rewrites every page, so the whole document loses its text; plain mode loses the pages that were skewed enough to be rewritten (the 1894-06-27 file has no such page).
- The help text of head already says "An existing hidden text layer on a re-written page is dropped; run `searchable` afterwards", so this was known as a behaviour, but no check ever priced it, and no round's score showed it.
- wp/r6-clean at its tip (7345693, "clean keeps text layers") lost nothing in any mode on any input: 0 % words lost, characters equal before and after. I could not reproduce "r6-clean drops the text layer". The merge commit under it (0cb6c5d) is the current head's behaviour, so the finding was true of that commit and is fixed by 7345693. The output pages of the tip are still re-written and deskewed; I did not check that the kept layer is aligned to the deskewed image, only that the words are there.

### Same quick check on other commands (current head, generated scans level and skewed unless noted)
| command | result |
|---|---|
| compress / optimise / deskew | there is no such command in the CLI at the head: `clean` is the deskew path and `clean --force` the re-compress path (RES-06 uses it); both rows above. `searchable` has no optimise flag; BOOK-05 uses plain `searchable` (0.3 % lost, see below). |
| redact (`--keywords harbor`, targets excluded) | 0.0 % of the other words lost on both scans (the 9 targets disappeared as intended; each run takes about 55 s on a 2-page scan). On one Portsmouth page: no result, it had not finished after 15 minutes (killed; an earlier whole-file attempt ran 20 minutes). MAN-06 (real manual pages) lost 0 of 11 words and FORM-04 0 of 11,693. |
| searchable | default: 0.6 % lost on the level scan, 0.0 % on the skewed one (it replaces the old layer with its own OCR; with the first fixture, which had digits glued to words, it lost 3.6-4.9 %, all of it OCR misreads of those digits). `--keep-existing-text` keeps both layers (0 % lost, text doubled). |
| flatten, make-fillable, bookmarks, split | 0.0 % lost |
| clean (r4, r5, head) | loses text, see above. |

### Goals whose score changes on the current head with the new cap
Each goal was run alone in its official mode (`--no-other-mode --no-robust`, run ids r6c-<goal>, results.json kept in eval/results/). Scores before are from eval/results/round5-full (the last full run); the head's own uncapped score is the metric's score.

| goal | metric | score by metric | with cap | round 5 full | text lost | weight x change |
|---|---|---|---|---|---|---|
| MAN-05 | figure_ssim 0.923 | 4 | **2** | 4 | 49.5 % (308 of 622 words: the skewed fixture, 100 %) | -4 |
| RES-06 | figure_ssim 0.976 | 5, 3 after the size cap | **2** | 3 | 24.3 % (308 of 1,266 words: the skewed fixture lost 100 %; the official mode is auto, which drops `--force`, so the level fixture passed through; with `--force` both would lose everything) | -2 |
| NEWS-06 | completion 1.0 | 5, 4 after the speed cap | **2** | 4 | 24.2 % of 204,050 words, worst page 33.9 % | -4 |

Total effect on the 430-point scale: -10 points. Every other rewriting goal is unchanged: NEWS-02 2, BOOK-05 5, RES-04 4, MISC-04 2 (searchable fixtures 0.3 % lost), FORM-05 5, FORM-06 5, FORM-01 3, FORM-02 5, BOOK-06 3, MAN-04 4 (984 words, 0 lost), MISC-05 5, FORM-04 5, MAN-06 5, NEWS-01 3 (its skew variants are PNG crops with no text: vacuous).

NEWS-06 needs a ruling. The pipeline writes a new searchable PDF and text from its own OCR; the 24 % are words the old archive layer had and Tesseract did not read the same way (pooled 24.2 %, worst page 33.9 %; I did not break it down per file), not an emptied layer like `clean`'s. Under the rule as written (more than 2 % of input words not found in any output) the cap binds. Options for the reviewer: keep the cap (the pipeline should keep or merge the existing layer, as `searchable --keep-existing-text` can), or exclude pages the pipeline re-reads from the check. I applied the rule as written and did not special-case it.

### Other commands that lose text
Only `clean` (all rounds) and the pipeline's re-OCR (NEWS-06, above). Everything else measured lost nothing beyond OCR disagreement. Not measured: redact on a newspaper page (does not finish in 15 minutes), searchable/pipeline on pages that carry an archive text layer in the corpus cases (the harness strips that layer there).

### Things that bit during this round
- The `pipeline` over five newspapers peaks near 10 GB resident; under a 6 GB scope it is killed (SIGTERM, empty log) and the goal produces no result. NEWS-06 here was run unscoped with 21 GB free. Piping a run through `head -4` kills `eval/run.py` with SIGPIPE before it writes results.json (RES-06 and NEWS-06 lost their first run that way); redirect to a file instead.
- `eval/tests/test_round5e.py::test_ui_claims_match_the_react_source` is red on the unmodified head (checked in a clean worktree of 2fa184f), unrelated to this round: since wp/r6-ui the app has a clean tool with a "tidy scans that are already level" checkbox (`--force`) and a document-kind picker. HINTS (commands.py) still say the UI offers neither, so the tripwire fires. Following the rule it would flip the official mode of RES-06 and the seven `--kind` goals to hinted, which changes scores; I left HINTS alone and need a ruling.

### What this round taught
- Why needed: the harness scored what a page-rewriting tool produces visually and never asked what it threw away; the degraded and text-stripped inputs made the corpus cases blind to a text layer.
- Why not right first time: every goal's metric was chosen from the sheet's anchors for the feature (SSIM, size, CER), and "do no harm to what the input already had" was assumed. A tool that changes pages has to be checked against what the input contained, on inputs that contain it.
- Next: any new rewriting command goes into `core.REWRITE_COMMANDS` and its goal gets the cap (a test fails otherwise); any case that feeds a rewriting tool image-only inputs adds `textfix.run_fixtures`. A new input-preserving property (annotations, bookmarks, links) gets a check of the same shape, measured on a fixture that has it.


## Review round 6b: clean and not-a-form guard

Checker: independent (did not build wp/r6-clean). Branch wp/chk-clean6. No product code, eval/ or test changed. Scratch work in ~/Desktop/pdfmanager-data/_tools/chk-clean6/ (generated forms and scripts only; renders and run outputs deleted).

### Verdicts
- A (clean decides from the page): ship on WITH NAMED FIXES. The size path is sound on what I could test; the speckle path and the size path both silently erase the OCR text layer, and the speckle path grows the file.
- B (not-a-form guard): ship OFF until fixed (or on with the two named fixes below). It lost no true field on 11 generated forms except one new layout where it wiped every field, and on 17 held-out non-form documents it removed 3 of 148 false fields, so there is next to no measured benefit outside the one NASA paper it was fitted on.

### A. clean in auto mode (measured, own checks)
Method: CLI `clean --pages 1-15 --json`, integration branch (detached temp worktree, removed) vs this branch, on 46 corpus-full scans (books 12, newspapers 12, manuals 16, misc 13 minus RES-06 and MAN-05 files, plus 5 research/forms files that hold JPEG pages). The 23 corpus-damaged files fail to open identically before and after (parse error, expected). Plus 6 synthetic single-image scans built from corpus pages (gray JPEG q95 300 dpi, q60, q98 400 dpi, 1.5 degree skew, RGB q95, with a hidden text layer, a link, a text annotation and a bookmark).

Files whose result changed between integration and this branch (everything else: identical actions and identical bytes):
| file | pages changed before -> after | bytes ratio before -> after | text layer |
|---|---|---|---|
| portsmouth-daily-times-1894-06-05 | 1 -> 4 of 4 (speckle) | 1.003 -> 1.037 | pages with text 3 -> 0 |
| portsmouth-daily-times-1894-06-16 | 0 -> 4 of 4 (speckle) | 0.981 -> 1.010 | 4 -> 0 |
| portsmouth-daily-times-1894-06-27 | 0 -> 2 of 4 (speckle) | 0.981 -> 1.003 | 4 -> 2 |
No other corpus file changed. No corpus file other than RES-06 took the oversized (re-encode) path: the corpus has no other level gray JPEG single-image scan (the other JPEG pages are RGB or vector).

Look: three Portsmouth pages rendered at 100 dpi next to the original; specks are reduced, text is intact, strokes look a little heavier (dark-pixel share 16% -> 20% on page 1 of 06-05, SSIM to the original 0.73-0.93 at 100 dpi because the page is rewritten 1-bit). I judge them not worse to the eye, but the rewrite buys little: the specks are only partly removed and the file grows. Synthetic oversized pages: s1 (q95) 726 KB -> 474 KB, SSIM 0.9997; s6 (q98, 400 dpi) 614 KB -> 195 KB, SSIM 0.993; looked at, clean. q60 (compact) page left alone ("re-encoding saves only -29%"), RGB page left alone, 1.5 degree page rotated as before.

Preservation:
- Links, annotations, bookmarks: survive on every rewritten synthetic page and every real page (checked with pypdf).
- OCR text layer: LOST on every re-written page. s1 and s6 (oversized path) had a hidden text layer before and none after; Portsmouth speckle pages went from ~25-39k characters of text to 0. The `clean` usage text admits it ("run `searchable` afterwards"), but before this change a level scan kept its text; now a user who runs default `clean` on a searchable newspaper or re-encodable scan loses search and copy without any warning in the one-line output. This is the main finding.

Thresholds (constants in clean.ts): minSkew 1 degree (pre-existing), speckle 0.05% of pixels, impulse 0.1% (pre-existing), size ratio 0.75, colour-free 0.1% with channel gap 16. None is a RES-06 number: RES-06 is gray JPEG and none of them was tuned on it; the builder's note shows the 0.5 degree experiment was rejected because it hurt RES-06. Measured speckle share per page over 19 newspaper/book/manual files: clean pages 0.000-0.017%, Portsmouth pages 0.029-0.097%. 0.05% sits inside the Portsmouth cluster, so about half its pages do not qualify while a gap exists at 0.02-0.03%; it looks picked, not fitted to a file, and is only checked on one newspaper family. The 0.75 size ratio has no measurement between 0.67 (RES-06) and 1.29 (my q60); the synthetic scans give 0.65 and 0.32. Not fitted to RES-06 but also only ever exercised by it.

Harness re-run (chk6c-1, folder deleted): RES-06 5 (ssim 0.974087, size_ratio 0.664158) and MAN-05 4 (0.923049): the builder's numbers hold.

Named fixes for A (before default ON is accepted):
1. A page that carries an OCR/hidden text layer must keep it. Either skip such pages unless `--force`/skew is the reason, or carry the layer across (re-draw the invisible text on the new page; for a rotated page transform it). Add a unit test with a hidden text layer, link and bookmark.
2. Speckle rewrite must not enlarge the file: keep the new 1-bit page only when it is not bigger than the old image (the same try-and-keep rule the size path already has), and report `reasons` in the one-line output.
3. Re-derive 0.05% from a stated rule (for example the gap between clean and speckled pages) and test the size path on at least one real level gray JPEG scan from outside RES-06.
(Product note from the builder stays true: `clean` has no app control.)

### B. not-a-form guard
Held-out generated forms (pdf-lib, scratch folder, not committed; layouts the builder did not use), detection through makeFillable with `notFormGuard` false and true, text layer only. "Truth" = the entry areas I drew.
| form | truth | found, guard off | found, guard on | guard lost |
|---|---|---|---|---|
| job application, labelled boxes | 19 | 19 | 19 | 0 |
| medical intake, checkboxes and lines | 15 | 12 | 12 | 0 |
| invoice table, 12 empty rows | 51 | 51 (+4 extra) | 51 (+4) | 0 |
| survey, numbered questions, answer lines | 10 | 0 | 0 | 0 |
| order form, qty and price columns | 22 | 20 | 20 | 0 |
| instructions page, 3 short lines | 3 | 3 | 3 | 0 |
| consent text, labelled signature lines | 3 | 3 | 3 | 0 |
| survey with full-sentence questions | 6 | 0 | 0 | 0 |
| complaint form, big free-text boxes | 2 | 0 | 0 | 0 |
| long prose, boxes under sentence prompts | 3 | 0 | 0 | 0 |
| release form: long prose, fill-in lines with 10+ word captions | 3 | 2 | 0 | 2 (all) |
So the guard lost no field on 10 of 11 layouts and wiped the only two detected fields on the release form (14+ prose lines and captions longer than 8 tokens make the page "prose with no cue"). That is a realistic layout (consent, release, application with long printed sentences). Independent of the guard, field detection itself misses numbered-question surveys, full-sentence prompts and large free-text boxes (0 of 10, 0 of 6, 0 of 2): the guard cannot be blamed, but the held-out recall is much lower than FORM-01's.

Non-form documents the builder did not list (17 documents, first 8 pages, 136 pages, OCR off; every field is false): guard off 148 false fields (1.09 per page), on 145 (1.07 per page). Only the 1898 Hawaiian Gazette changed (42 -> 39). The big residuals (NASA 20250006213 21, 20250004156 18, FM16-100 19, sim_wireless-age 16, sim_dial 15) are untouched. So the thresholds that remove 121 fields on the NASA paper they were read from do not transfer: nearly all of the 456 -> 283 gain is the builder's named files.

Harness re-run (chk6c-1, folder deleted): FORM-01 score 3, F1 0.687762 (text 1304/2028, checkbox 337/347); FORM-02 5 (roundtrip 1.0); FORM-04 5 (pii 1.0). All equal to the builder's numbers: no true field lost on the 20 IRS forms. The IRS set is not held out; the generated set above is.

Named fixes for B: (1) never suppress a page when any slot is a line or comb with a nearby caption of any length: count a caption of up to ~16 tokens ending in a colon or sitting on the same baseline as the slot as a cue; (2) re-check on the generated set in this note (kept as a recipe: six form layouts plus the release form) and on a form-free corpus set before turning the default on; (3) until then ship with `notFormGuard` false by default (the builder's own rule for unchecked heuristics), keeping only the off-page slot drop, which is safe.

### What this round taught
- Why needed: both changes were checked only on the files they were tuned on; side effects (text layer, size growth, long captions) lay outside those files.
- Why not right first time: the clean check compared scores (SSIM, size ratio) but not what else a page carries; the guard check used the IRS forms as "held out".
- Next: any change that re-writes a page must run a carry-over check (text layer, links, bookmarks, size); any page-level heuristic is checked on generated layouts made by someone else, including adversarial ones (long captions on prose pages).

## Review round 6d: a page with no usable input text owes nothing

Reviewer ruling: "the cap is about losing text, so a page that had no usable text and gains a reading is not a loss." The 6c check now says exactly that. Nothing else changes: no goal's metric, threshold, ground truth, input or command; the 2 % cap and its goal list are as in 6c.

### The rule (eval/harness/textsurvival.py, constants MIN_REAL_WORDS = 3, MIN_REAL_SHARE = 0.5)
- A real word is a normalised token of 2+ characters that is all digits, or contains a vowel letter (a e i o u y, or any non-ASCII letter) with digits at most 40 % of its characters. "xqzv", "l1", "n7k3z", single letters are junk.
- An input page has usable text when it has at least 3 real words and real words are at least 50 % of its words. Judged on the words that would be counted (after redaction targets and `regions` are removed). Only the input is judged, never the output.
- A page without usable text is removed from the lost count and from the input-word denominator, and counted in new secondary numbers `text_pages_no_usable_input` (pages, zero-word pages included) and `text_words_no_usable_input` (junk words dropped). Both appear only when non-zero. They never cap.
- Zero-word pages: unchanged (nothing owed; now also counted in the new page number).
- Why these numbers: 3 real words is the smallest page a person could call "a reading"; below that a layer is a stray mark. The 50 % share catches OCR junk (rules, speckle read as characters). A page with three real words that then loses them is still caught only if the other pages' total is large enough to pass 2 %: acceptable, the cap is a share of the document.

### Tests (eval/tests/test_round6d.py, generated PDFs only)
Rule on words and pages; boundary at 2 vs 3 real words and at 50 % vs under; junk or empty page that gains a reading is not lost (and a vanishing junk layer is not lost); real text that is lost still counts while a junk page beside it is excluded; mixed document pooling; zero-word pages as before; the 6c scan fixture still counts as usable and still shows loss; through `Ctx.finish`: junk input scores 5 with no cap, real text dropped is capped at 2.
Result: `pytest -q eval` 194 passed, `npm run typecheck` clean.

### Re-runs
NOT MEASURED YET: the disk fell to 690 MB free (the rule stops at 1 GB), so no eval was started. Before -> after table goes here once space is freed (goals to run, alone and one at a time: MAN-05, RES-06, NEWS-06, then BOOK-05, MISC-04, NEWS-02, RES-04 which share the generated-scan fixture). From the 6c records, the only goals with input words are the generated fixtures (308 words a page, real by the rule, so they stay counted), so MAN-05 and RES-06 are expected to be unchanged unless a corpus page carries a junk layer.

### What this round taught
- Why needed: the 6c check treated every input word as owed, including words of a junk layer that a good tool rightly replaces.
- Why not right first time: 6c defined "no text" as zero words, but a junk or empty-ish layer is a different state from "text that was there".
- Next: any owed-quantity check states when the input owes nothing, in the code and the notes, and has a boundary test for it.

## Review round 6e: NEWS-06 says where its text came from, and carries a stripped-text secondary run

Code and tests only; no eval goal was run (disk). The official NEWS-06 score, metric, caps and timing are unchanged.
- (a) `batchcheck.pipeline_text_report` reads the pipeline's own `summary.csv` (columns pages, pages_ocr, pages_text_layer, pages_replaced; the columns wp/r6-pipekeep writes) and the record gets a note such as "OCR ran on 0 of 24 pages; text is the archive's own layer", plus secondary numbers `ocr_pages`, `text_layer_pages`, `pages_total`, `pages_replaced`. Nothing is inferred: if the report or its columns are missing (an older pipeline) the note says "OCR page count not reported" and no numbers are written.
- (b) `batchcheck.stripped_run`: one more pipeline run on the same five files with the text layer removed by `Ctx.image_only` (the stripping every other case uses; the stripped copies live in the eval cache, not in git). Secondary results: `stripped_s_per_page`, `stripped_completed`, `stripped_exit`, `stripped_ocr_pages` and a note ending "(not scored)". The run is made after the official run and determinism check; its seconds, run entry and text-survival entry are rolled back, so it cannot change did_work, sec_per_page, the text cap or the score. If it cannot be made (stripping fails) a note says so.
- Tests: eval/tests/test_round6e.py (generated scans, fake npm that writes a summary.csv): zero-OCR sentence, mixed and replaced counts, nothing inferred when the report is absent or old, the stripped run is reported and absent from official timing/runs/survival, stripped copies carry no text. The 6d "no usable input" counter is not polluted by the stripped inputs.
- Cost note for whoever runs it: the stripped run adds roughly the old OCR time of NEWS-06 (24 pages, about 1.2 to 7.5 s a page by the pipekeep notes) and writes five stripped PDFs to eval/.cache; check disk first.
- Round questions. Why: with the pipeline keeping archive layers, 5 / 0 OCR pages would look like a speed result without saying OCR never ran. Not right first time: 6c recorded loss, not provenance of text. Next: any case whose speed depends on a keep/read decision records the tool's own count of both, and a stripped run shows the read path's cost.

## Round 7a: NEWS-04 scored over labels with 5 or more key boxes

Ruling (Fable, 2026-12-18), made before any score on the six added key pages was seen: the NEWS-04 key is
growing from one page to seven (wp/gt-news04), and several labels have 1 to 4 boxes (figure, caption, other,
callout, pageNumber, table, masthead) while body has 147. In a plain macro each of those swings the score as
much as body does. The official metric is now macro F1 over labels with at least `min_label_support` (5)
boxes in the key (bands.json); the all-label macro (`block_f1_all_labels`) and the support-weighted F1
(`block_f1_weighted`) are reported as secondary results, and the per-label note shows each label's box count.
If no label reaches 5 boxes, every label is scored. Tests: eval/tests/test_round7a.py. Changed by the
orchestrator, not a feature builder; nothing about box matching (IoU 0.5) changed.
