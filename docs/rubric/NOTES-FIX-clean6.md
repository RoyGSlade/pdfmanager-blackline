# Fix round 6: clean without a hidden switch (RES-06) and a not-a-form guard (field detection)

Branch wp/r6-clean. Runs are the real harness (`eval/run.py --goal X --run-id fx-r6*`, never committed). Corpus files were only used for before/after counts; unit tests use generated fixtures.

## 1. RES-06 in auto mode

### Why the default declined
`clean` only re-wrote a single-image scan when its measured skew was at least `--min-skew` (1 degree) or when `--force` was given. The RES-06 input (bloated 300 DPI gray JPEG q95 pages of the clean charts) measures 0.58 to 0.82 degrees on its pages, under the threshold, and the page was never looked at for size, so `clean` copied it unchanged: size ratio 1.00, which the case caps at 3. `--force` is not offered in the app (HINTS), so the scored default was the only path.

### What the default does now (src/engine/imaging/clean.ts)
Per single-image page, from the page itself:
- skew at least `minSkewDeg` (default 1, unchanged): rotate level, as before;
- speckle: bilevel source with more than 0.05% of its pixels in specks (new `speckleFraction`), or a gray/colour source with more than 0.1% impulse noise (existing measure): clean it;
- otherwise, a level and clean page that is a gray-looking JPEG is a size candidate: it is re-encoded, and the new image is kept only if it is at most 0.75 of the old image bytes (`minSavingRatio`). Colour pages are never turned gray this way, bilevel pages are never re-encoded when level and clean.
- Vector, layered, rotated and already compact pages are left alone. `--force` stays as an override. Each re-written page reports `reasons` (skew, speckle, oversized).

I first lowered the skew threshold to 0.5 degrees: RES-06 then rotated the 0.6 degree tilt and the figure SSIM fell from 0.976 to 0.9597 (band 4, 0.002 under the 5 line; unprocessed input is 0.962). A resample for a barely visible tilt costs more than it gains, so the threshold went back to 1 degree and the size trial does the job.

### Measured (auto mode, official run)
| Goal | Before (round5-full) | After | Notes |
|---|---|---|---|
| RES-06 | 3 (ssim 0.976, size ratio 1.00, cap) | 5 (ssim 0.974, size ratio 0.664, vector untouched 1, passthrough ssim 0.95) | residual skew 0.82 deg stays (native tilt is not levelled below 1 degree; cap is at 2 deg) |
| MAN-05 | 4 (0.923) | 4 (0.923, residual skew 0.01) | unchanged |
| NEWS-01 (DEGRADE:deskew guardrail) | 3 (cer 0.0704) | 3 (cer 0.0704, skew_deskew ok) | identical; speckle/bleed/lowdpi guardrails fail as before (not this work) |

Unit tests (src/engine/imaging/__tests__/cleanAuto.test.ts, generated fixtures): skewed scan rewritten (skew); 1.5 degree scan rewritten; level speckled scan cleaned (speckle); clean level scan byte for byte; compact level gray JPEG left alone; oversized level JPEG re-encoded below 0.8x (oversized); vector page untouched. Existing clean tests pass.

### Found, not fixed (product decision)
The clean tool has no control in the app (`TOOLS` has no clean/optimise entry; only the CLI has it). The rule "anything a scored command does must be reachable by a user in the app" is therefore not met by `clean` at all, with or without a flag. Wiring it into the app is a separate feature.

## 2. Page-level not-a-form guard (src/engine/fielddetect/notform.ts)

### Where the false fields come from (looked at)
The 121 fields on the NASA paper are on two pages: a page of plot frames (87 empty gridded cells named by axis ticks and units) and a page of a table of numbers (34 cells named "0", "2", "3"). The prose guard of round 5 failed because instruction pages carry fields; what separates them is not the prose but whether any slot has a printed caption.

### Rule (option `notFormGuard`, default true; `false` restores the old output)
A slot has a strong cue when it is named by a short caption of real words (at most 8 tokens, one of 4+ letters), is a comb box, or is a numbered worksheet line (1a, 2) with a leader or rule. A page is "not a form" when, with its fields counted:
- prose: at least 14 lines of running prose (6+ ordinary words) and at least 40% of its words in them, and no slot has a strong cue; or
- grid: at least 8 slots, at most 10% of them with a strong cue, and at least 60% captioned only by numbers or short unit marks (tick labels, data cells). A grid of blank, uncaptioned entry cells (8949) is a form.
Its slots are then all suppressed. Any slot whose centre is off the page is always dropped.

First tries and what they taught: (a) prose-only plus "at most 3 cues": killed two labelled lines on an instruction page fixture (fixed: zero cues). (b) grid rule without the numeric-caption test: removed all 108 true-looking cells of the 8949 entry table on a 20-form diff (fixed: needs numeric captions). (c) numbered worksheet lines (W-4 pages 3 and 4, 26 fields) were suppressed until numbered lines with leaders counted as cues. Each of these was caught by the diff over the flattened forms, not by the ground truth.

### Checks
FORM-01 on the 20 forms (harness, ground truth not read for tuning):
| | P | R | F1 | TP text / checkbox |
|---|---|---|---|---|
| before (round5-full) | 0.684035 | 0.690947 | 0.687474 | 1304 / 337 |
| after (guard on) | 0.684606 | 0.690947 | 0.687762 | 1304 / 337 |
No true field lost (recall and both TP counts identical). Only change on the 20 forms (65 pages): 2 fields on the W-2 instruction page (right-margin leader dots captioned "is"), both false by precision. FORM-02 5 -> 5 (roundtrip 1.0); FORM-04 5 -> 5 (pii_score 1.0).

Non-form documents (52 documents, first 8 pages, 364 pages, text layer only, OCR off): false fields 456 -> 283 (1.25 -> 0.78 per page). Largest changes: NASA 19990008037 121 -> 0, 19940012018 17 -> 1 (the off-page ruling fields), 20250000680 16 -> 6, 20030000845 46 -> 25, 19730022970 16 -> 15, a few manuals 1 each. 42 documents unchanged.
Remaining false fields (283) are mostly: archive.org scans where the raster rule search finds underlines and OCR text carries dotted leaders in index/contents pages ("blank" source, 150 or so), and cells in the NASA report-documentation page and the Hover/Computational papers (tables with words as captions). A contents-page leader followed by a page number is not an entry area; it was not handled because it needs a rule on the form side that I could not make safe on the IRS line-number leaders. Follow-up.

Generated fixtures (src/engine/fielddetect/__tests__/notform.test.ts, 7 tests): research-paper page (prose and a plot frame) 10+ fields -> 0; grid of numbers -> 0; underline-only page 6 -> 6 (equal to guard off); underlines plus a captioned table equal to guard off; instruction page with two captioned lines 2 -> 2; numbered worksheet lines kept; an off-page slot dropped.

### Status of the heuristic
(Superseded by the 6b section: the guard now ships OFF.) No true field is lost on the 20 forms, so the guard ships ON (the task's condition for OFF is not met). Round 5 and 6 rules say a heuristic fitted on a few files stays OFF until a non-builder checks it on held-out files: the thresholds (14 lines, 40%, 60%, 10%) were chosen from reading one NASA paper and the fixtures, then checked on the forms, not tuned on the forms. The orchestrator can flip the default in `detectFields` (`opts.notFormGuard === false`) if a held-out check is wanted first.

## Review round 6b fixes (independent checker, branch wp/chk-clean6)

### clean
1. Text layer (data loss): a rewritten page lost its hidden OCR text. Now a page that carries text keeps it: the new image is drawn first, the page's own content follows unchanged (its hidden text stays in place) and the old image name points to an empty mask. This path never rotates. A skewed page with a text layer is left as is and the output says why (rotating would misplace the text). Tests (cleanAuto.test.ts, generated scan with a render-mode-3 text layer): oversized-JPEG path, speckle path, forced rewrite keep the text and the picture; skew path is skipped with the note, text untouched.
2. A speckle-only rewrite is kept only if the new page is not bigger than the old image. Portsmouth newspaper pages (the checker's growth cases) now report "despeckling would grow the page" and stay untouched; sizes x0.982, x0.981, x0.981 (were 1.037, 1.010, 1.003).
3. Speckle threshold rule: 0.023% of pixels = the midpoint of the gap between the worst clean page and the mildest speckled page the checker measured (clean 0.000-0.017%, speckled 0.029-0.097%). Stated in a comment on `SPECKLE_FRACTION`; a test checks a clean text page is under 0.017%. The no-growth rule covers pages near the line. The 0.75 size ratio is still only exercised by RES-06 and synthetic scans (0.65, 0.32 by the checker).
4. The one-line output now lists each rewritten page with its reasons and each skipped page with its note.

### not-a-form guard
Default OFF (`notFormGuard: true` enables it); only the off-page slot drop stays on. A caption of any length beside a rule, leader or comb now counts as a cue (the release-form layout that wiped all fields). Test added for that and for the default. It stays off until a later independent re-check.

### Re-run (after = this branch; before = round5-full / earlier in this note)
| Goal | before (round5-full) | after |
|---|---|---|
| RES-06 | 3 | 5 (0.974087) |
| MAN-05 | 4 (0.923049) | 4 (0.923049) |
| NEWS-01 | 3 (cer 0.0704) | 3 (cer 0.070361) |
| FORM-01 | 3 (F1 0.687474) | 3 (F1 0.687474; guard off, identical to before) |
| FORM-02 | 5 | 5 (1.0) |
| FORM-04 | 5 | 5 |
typecheck and test:unit pass (701 tests); browser tests (vite on 4391, playwright --workers 2): 45 passed; server stopped by PID.

### Lesson
Any rewrite of a page must check what else the page carries (text layer, size, links); my checks looked at SSIM and size ratio only.

## Round questions
- Why was the fix needed? (1) The scored default of `clean` never looked at what a bloated scan needs, so the case read it as a tool that does nothing; (2) field detection wrote 121 fake fields onto plots and tables of a research paper, because only line geometry was used and nothing asked whether the page had any caption for an entry area.
- Why could it not have been right the first time? (1) The harness used to pass `--force`, which hid that the default had no size rule; my first threshold (0.5 degrees) lost fidelity, only the harness SSIM showed it. (2) The earlier prose-only guard ignored that real instruction pages have fields; the numeric-caption test and the numbered-line cue came from three diff runs over the flattened IRS forms (8949 and W-4 worksheets nearly got suppressed).
- What makes the next attempt a large step better? A repeatable before/after: cnt/both scripts over 20 flattened forms and 52 non-form documents (about 6 minutes) print per-page lost fields, so any new rule is checked on both sides in one run. Next: contents-page leaders and scan underline noise are the biggest remaining false-field sources; the clean tool still needs an app control.
