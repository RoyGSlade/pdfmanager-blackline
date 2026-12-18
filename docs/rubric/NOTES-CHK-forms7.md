# NOTES-CHK-forms7: held-out check of plain-form detection (wp/r7-forms, head 9d0d78d)

Independent checker (not the builder). Nothing under src/, cli/, eval/ was edited. All numbers are "measured (own check)".

## Method
* Held-out half `/dev/shm/form-fixtures/heldout/`: 20 forms x text, scan, degraded = 60 files, 1815 truth fields. The builder never opened it.
* CLI: `node cli/bin.mjs make-fillable <pdf> --out <pdf>` (the command FORM-01 maps to), widgets read back with `harness.formutil.field_boxes`
  (types text/checkbox/choice), matched per page with `harness.metrics.match_boxes` imported (greedy one-to-one IoU, all types together, micro P/R/F1).
  Same rule as `tc_form_01.py`.
* (a) base ce376fd (temporary worktree, removed), (b) head defaults, (c) head `--plain-forms off`. Note (c) still has the new raster scan path
  (rasterstruct.ts, not switchable), so a-to-c = raster path, c-to-b = plainForms rules.
* All 180 runs exited 0; every output a valid AcroForm with 0 overlapping widgets (all three configs).
* Decoys: a false positive counts as a decoy hit when >= 50% of either box overlaps a truth decoy.

## Results, IoU >= 0.5 (F1 (precision/recall))

### (a) base ce376fd, IoU>=0.5
| archetype | text F1 (P/R) | scan F1 (P/R) | degraded F1 (P/R) | all F1 (P/R) |
|---|---|---|---|---|
| survey-numbered | 0.47 (0.89/0.32) | 0.11 (1.00/0.06) | 0.00 (0.00/0.00) | 0.21 (0.66/0.13) |
| survey-grid | 0.49 (0.83/0.35) | 0.00 (0.00/0.00) | 0.00 (0.00/0.00) | 0.18 (0.39/0.12) |
| sentence-prompts | 0.44 (0.42/0.46) | 0.41 (0.45/0.38) | 0.08 (0.05/0.17) | 0.24 (0.19/0.33) |
| freetext-boxes | 0.48 (0.44/0.53) | 0.34 (0.39/0.30) | 0.03 (0.02/0.07) | 0.22 (0.17/0.30) |
| label-lines | 0.82 (0.77/0.88) | 0.65 (0.71/0.60) | 0.01 (0.01/0.02) | 0.45 (0.41/0.50) |
| boxed-labels | 0.68 (0.59/0.80) | 0.41 (0.49/0.35) | 0.02 (0.01/0.05) | 0.27 (0.20/0.40) |
| combs-ids | 0.70 (0.60/0.83) | 0.41 (0.44/0.39) | 0.00 (0.00/0.00) | 0.29 (0.23/0.41) |
| tables | 0.81 (0.72/0.91) | 0.71 (0.66/0.77) | 0.06 (0.06/0.06) | 0.55 (0.52/0.58) |
| **ALL** | 0.63 (0.69/0.58) | 0.38 (0.57/0.29) | 0.02 (0.02/0.03) | 0.31 (0.33/0.30) |
counts tp=538 fp=1078 fn=1277

### (b) head, defaults, IoU>=0.5
| archetype | text F1 (P/R) | scan F1 (P/R) | degraded F1 (P/R) | all F1 (P/R) |
|---|---|---|---|---|
| survey-numbered | 1.00 (1.00/1.00) | 1.00 (1.00/1.00) | 1.00 (1.00/0.99) | 1.00 (1.00/1.00) |
| survey-grid | 0.99 (0.98/1.00) | 0.99 (0.99/1.00) | 0.98 (0.96/0.99) | 0.99 (0.98/1.00) |
| sentence-prompts | 0.90 (0.88/0.92) | 0.90 (0.88/0.92) | 0.90 (0.88/0.92) | 0.90 (0.88/0.92) |
| freetext-boxes | 0.97 (0.94/1.00) | 0.98 (0.97/1.00) | 0.92 (0.90/0.93) | 0.96 (0.94/0.98) |
| label-lines | 1.00 (1.00/1.00) | 1.00 (1.00/1.00) | 1.00 (1.00/1.00) | 1.00 (1.00/1.00) |
| boxed-labels | 0.98 (0.95/1.00) | 0.93 (0.90/0.95) | 0.79 (0.91/0.70) | 0.90 (0.92/0.88) |
| combs-ids | 1.00 (1.00/1.00) | 0.97 (0.97/0.97) | 0.90 (0.91/0.89) | 0.96 (0.96/0.95) |
| tables | 1.00 (1.00/1.00) | 0.89 (0.81/1.00) | 1.00 (1.00/1.00) | 0.96 (0.93/1.00) |
| **ALL** | 0.99 (0.98/1.00) | 0.97 (0.94/0.99) | 0.96 (0.97/0.95) | 0.97 (0.96/0.98) |
counts tp=1778 fp=69 fn=37

### (c) head, --plain-forms off, IoU>=0.5
| archetype | text F1 (P/R) | scan F1 (P/R) | degraded F1 (P/R) | all F1 (P/R) |
|---|---|---|---|---|
| survey-numbered | 0.98 (0.96/1.00) | 0.98 (0.96/1.00) | 1.00 (1.00/0.99) | 0.99 (0.97/1.00) |
| survey-grid | 0.95 (0.93/0.97) | 0.94 (0.92/0.97) | 0.95 (0.93/0.98) | 0.95 (0.93/0.97) |
| sentence-prompts | 0.44 (0.42/0.46) | 0.39 (0.41/0.38) | 0.41 (0.45/0.38) | 0.41 (0.43/0.40) |
| freetext-boxes | 0.48 (0.44/0.53) | 0.46 (0.43/0.50) | 0.51 (0.52/0.50) | 0.48 (0.46/0.51) |
| label-lines | 0.82 (0.77/0.88) | 0.81 (0.75/0.88) | 0.84 (0.81/0.88) | 0.82 (0.78/0.88) |
| boxed-labels | 0.68 (0.59/0.80) | 0.68 (0.62/0.75) | 0.72 (0.72/0.72) | 0.69 (0.64/0.76) |
| combs-ids | 0.70 (0.60/0.83) | 0.70 (0.60/0.83) | 0.75 (0.68/0.83) | 0.71 (0.62/0.83) |
| tables | 0.81 (0.72/0.91) | 0.81 (0.72/0.91) | 0.80 (0.72/0.90) | 0.80 (0.72/0.91) |
| **ALL** | 0.83 (0.77/0.89) | 0.82 (0.78/0.88) | 0.85 (0.82/0.88) | 0.83 (0.79/0.88) |
counts tp=1601 fp=429 fn=214

## Results, IoU >= 0.4

### (a) base ce376fd, IoU>=0.4
| archetype | text F1 (P/R) | scan F1 (P/R) | degraded F1 (P/R) | all F1 (P/R) |
|---|---|---|---|---|
| survey-numbered | 0.47 (0.89/0.32) | 0.11 (1.00/0.06) | 0.00 (0.00/0.00) | 0.21 (0.66/0.13) |
| survey-grid | 0.49 (0.83/0.35) | 0.00 (0.00/0.00) | 0.00 (0.00/0.00) | 0.18 (0.39/0.12) |
| sentence-prompts | 0.44 (0.42/0.46) | 0.41 (0.45/0.38) | 0.08 (0.05/0.17) | 0.24 (0.19/0.33) |
| freetext-boxes | 0.48 (0.44/0.53) | 0.34 (0.39/0.30) | 0.03 (0.02/0.07) | 0.22 (0.17/0.30) |
| label-lines | 0.82 (0.77/0.88) | 0.65 (0.71/0.60) | 0.01 (0.01/0.02) | 0.45 (0.41/0.50) |
| boxed-labels | 0.68 (0.59/0.80) | 0.41 (0.49/0.35) | 0.02 (0.01/0.05) | 0.27 (0.20/0.40) |
| combs-ids | 0.70 (0.60/0.83) | 0.41 (0.44/0.39) | 0.00 (0.00/0.00) | 0.29 (0.23/0.41) |
| tables | 0.81 (0.72/0.91) | 0.71 (0.66/0.77) | 0.06 (0.06/0.06) | 0.55 (0.52/0.58) |
| **ALL** | 0.63 (0.69/0.58) | 0.38 (0.57/0.29) | 0.02 (0.02/0.03) | 0.31 (0.33/0.30) |
counts tp=538 fp=1078 fn=1277

### (b) head, defaults, IoU>=0.4
| archetype | text F1 (P/R) | scan F1 (P/R) | degraded F1 (P/R) | all F1 (P/R) |
|---|---|---|---|---|
| survey-numbered | 1.00 (1.00/1.00) | 1.00 (1.00/1.00) | 1.00 (1.00/0.99) | 1.00 (1.00/1.00) |
| survey-grid | 0.99 (0.98/1.00) | 0.99 (0.99/1.00) | 0.98 (0.96/0.99) | 0.99 (0.98/1.00) |
| sentence-prompts | 0.94 (0.92/0.96) | 0.94 (0.92/0.96) | 0.94 (0.92/0.96) | 0.94 (0.92/0.96) |
| freetext-boxes | 0.97 (0.94/1.00) | 0.98 (0.97/1.00) | 0.92 (0.90/0.93) | 0.96 (0.94/0.98) |
| label-lines | 1.00 (1.00/1.00) | 1.00 (1.00/1.00) | 1.00 (1.00/1.00) | 1.00 (1.00/1.00) |
| boxed-labels | 0.98 (0.95/1.00) | 0.98 (0.95/1.00) | 0.81 (0.93/0.72) | 0.93 (0.95/0.91) |
| combs-ids | 1.00 (1.00/1.00) | 1.00 (1.00/1.00) | 0.93 (0.94/0.92) | 0.98 (0.98/0.97) |
| tables | 1.00 (1.00/1.00) | 0.89 (0.81/1.00) | 1.00 (1.00/1.00) | 0.96 (0.93/1.00) |
| **ALL** | 0.99 (0.98/1.00) | 0.97 (0.95/1.00) | 0.96 (0.97/0.96) | 0.98 (0.97/0.98) |
counts tp=1787 fp=60 fn=28

### (c) head, --plain-forms off, IoU>=0.4
| archetype | text F1 (P/R) | scan F1 (P/R) | degraded F1 (P/R) | all F1 (P/R) |
|---|---|---|---|---|
| survey-numbered | 0.98 (0.96/1.00) | 0.98 (0.96/1.00) | 1.00 (1.00/0.99) | 0.99 (0.97/1.00) |
| survey-grid | 0.95 (0.93/0.97) | 0.94 (0.92/0.97) | 0.96 (0.94/0.99) | 0.95 (0.93/0.98) |
| sentence-prompts | 0.44 (0.42/0.46) | 0.39 (0.41/0.38) | 0.45 (0.50/0.42) | 0.43 (0.44/0.42) |
| freetext-boxes | 0.48 (0.44/0.53) | 0.46 (0.43/0.50) | 0.58 (0.59/0.57) | 0.51 (0.48/0.53) |
| label-lines | 0.82 (0.77/0.88) | 0.81 (0.75/0.88) | 0.88 (0.84/0.91) | 0.84 (0.79/0.89) |
| boxed-labels | 0.68 (0.59/0.80) | 0.68 (0.62/0.75) | 0.75 (0.75/0.75) | 0.70 (0.64/0.77) |
| combs-ids | 0.70 (0.60/0.83) | 0.70 (0.60/0.83) | 0.80 (0.73/0.89) | 0.73 (0.64/0.85) |
| tables | 0.81 (0.72/0.91) | 0.81 (0.72/0.91) | 0.83 (0.74/0.93) | 0.81 (0.73/0.92) |
| **ALL** | 0.83 (0.77/0.89) | 0.82 (0.78/0.88) | 0.87 (0.84/0.90) | 0.84 (0.80/0.89) |
counts tp=1615 fp=415 fn=200

## Decoys
Of the head's 69 false positives at IoU 0.5, 5 land on decoys (3 zebra row-shade, 2 section bars; 0 notice boxes, 0 table headers).
For comparison: base ce376fd 105 of 1078 (74 section bars, 25 notice boxes, 5 table headers, 1 row-shade); head with plainForms off 31 of 429
(25 section bars, 3 row-shade, 3 table headers). So the rules do remove decoy hits, but decoys are not where the remaining head errors are:
64 of 69 are other things (below).

## Five worst failure classes at the head (defaults, IoU 0.5: 69 FP, 37 FN; pictures in /dev/shm/chk-forms-shots/)
Overlay: truth green, found red.
1. **Printed item cells read as fields on scanned tables**: 24 FP (8 per form in f08, f24, f40, scan variant only; text and degraded are clean).
   The first-column cells that hold a printed item name come back as fields right of the text (and two as thin slivers under it). The
   "column of cells each holding one printed line is data" rule does not fire here. Picture `1-tables-scan-spurious-rows.png`. Scan tables F1 0.89 (precision 0.81).
2. **Pale-filled entry boxes dropped on tilted scans**: 12 text FN plus 3 more (f22, f38 degraded; boxed-labels degraded recall 0.70 against 0.95 on the clean scan).
   Entry boxes carry a pale grey fill; `detect.ts` skips a cell on a scan when `shade(b) < 238` (shaded heading bars). Measured mean grey of the truth boxes
   against the page paper: 0.961 on the clean scan (kept), 0.90 to 0.93 on the degraded scans (cut is 0.933: dropped). Pictures `2b-boxed-labels-degraded-missed.png`, `2-boxed-labels-degraded-missed.png`.
3. **A stack of ruled lines split into pieces**: f27 sentence-prompts, identical in text, scan and degraded (3 FP + 1 multiline FN + 1 text FN each, so structural, not a scan problem).
   The right-hand column answer block of four lines comes out as three separate thin fields. Picture `3-sentence-prompts-split-box.png` (plainForms off: `7-sentence-prompts-plainforms-off.png`).
   Sentence-prompts is the weakest archetype (F1 0.90).
4. **Dates and signatures found but too small**: 7 date + 3 signature FN, each with an FP beside it at IoU 0.3 to 0.5 (a strip of about 15 pt where truth is 24 to 35 pt,
   or only the first part of a comb date). Mostly boxed-labels and combs-ids degraded; they turn into hits at IoU 0.4 (0.5 to 0.4 gains 9 true positives). Pictures `5-combs-date-narrow.png`, `5b-signature-date-narrow.png`.
5. **Survey-grid matrix header strip and zebra rows read as fields, and one big ruled block missed on a tilted scan**: 8 spurious FP + 3 zebra-row/section-bar decoys in survey-grid (the strip
   next to the column labels, a bit under a section bar), plus 2 missed multiline blocks (f20 degraded: a 6-line ruled block not found). Pictures `4-survey-grid-degraded-rowshade.png`, `6-freetext-degraded-missed.png`.

## FORM-01 with each OFF switch on (official harness, `--no-robust --no-other-mode`)
The harness cannot pass a flag. A wrapper outside the repo (`/dev/shm/chk-forms/f01.py`, not committed) replaced `commands.COMMANDS["FORM-01"]` with the same command plus the flag
and ran `eval/run.py --goal FORM-01` unchanged (run ids chk-forms7-d / -h / -g; run folders deleted afterwards).

| form | default | --heading-rows on | --grid-entry-line on |
|---|---|---|---|
| f1040 | 0.933 | 0.933 | 0.933 |
| f1040s1 | 0.719 | 0.703 | 0.719 |
| f1040s2 | 0.758 | 0.750 | 0.758 |
| f1040s3 | 0.690 | 0.674 | 0.690 |
| f1040sa | 0.494 | 0.494 | 0.494 |
| f1040sb | 0.698 | 0.698 | 0.698 |
| f1040sc | 0.843 | 0.843 | 0.843 |
| f1040sd | 0.270 | 0.270 | 0.703 |
| f1040se | 0.893 | 0.893 | 0.893 |
| f1099msc | 0.823 | 0.823 | 0.823 |
| f1099nec | 0.809 | 0.809 | 0.809 |
| f2848 | 0.545 | 0.545 | 0.670 |
| f4506t | 0.651 | 0.651 | 0.651 |
| f4868 | 0.800 | 0.800 | 0.800 |
| f8949 | 0.191 | 0.191 | 0.823 |
| f941 | 0.642 | 0.642 | 0.642 |
| fss4 | 0.751 | 0.751 | 0.751 |
| fw2 | 0.643 | 0.643 | 0.643 |
| fw4 | 0.865 | 0.865 | 0.865 |
| fw9 | 0.594 | 0.594 | 0.594 |
| **total F1** | **0.6897** | **0.6886** | **0.7598** |
| precision / recall | 0.687 / 0.692 | 0.687 / 0.691 | 0.757 / 0.763 |

FORM-01 default reproduces the builder's 0.6897.

## The two switches on the held-out plain forms (extra check, same runner)
* `--heading-rows on`: identical to defaults on all 60 files (tp 1778, fp 69, fn 37). It did nothing there.
* `--grid-entry-line on`: tables scan goes 102/24/0 to 84/42/18 (tp/fp/fn), F1 0.89 to 0.74; every other cell identical. Whole half F1 0.971 to 0.961.
  It fires on the 21-28 pt two-line cells of plain tables and moves the field to the bottom line, which the plain truth (whole cell) does not accept.

## Verdicts
* **Ship plainForms ON: yes.** Held-out F1 0.97 (text 0.99, scan 0.97, degraded 0.96) against 0.83 with it off and 0.31 at base; at IoU 0.4 0.98.
  Drop from the builder's tune numbers is about 0.01. FORM-01 flat (0.6875 to 0.6897). Caveat: same generator and family as tune, so this proves the rules
  are not memorised to 20 forms, not that real-world scans are covered. No real surveys or real scans were tested.
* **headingRows: keep OFF.** No effect on held-out; FORM-01 0.6897 to 0.6886 (f1040s1, s2, s3 lower).
* **gridEntryLine: keep OFF as a default.** FORM-01 +0.070 (f8949 +0.63, f1040sd +0.43, f2848 +0.13, none lower) but it costs the plain tables scan 0.15 F1. The
  two conventions conflict; ship it only behind an explicit data-table choice, not globally.
* **Constants the held-out half shows to be fitted:** (1) the scan shade cut `shade(b) < 238` in `detect.ts` (class 2: clean pale fill 0.96 passes, tilted scans 0.90-0.93 fail; fix by comparing against the box's
  own surroundings or a lower cut, then re-run). (2) the printed-data-column test (class 1: it works on text and degraded, fails on clean scan tables; I did not isolate which threshold).
  (3) gridEntryLine's 21-28 pt window (class above). Builder's other distrusted constants (stack spacing 12-40 pt, five-word prompt, 33 pt signature, footer position, notice 0.8/6 words/8 pt, 0.6 rule scale, ring window
  8.5-30 pt) were not shown wrong here; stack spacing is the suspect for class 3 and the signature/date size for class 4, but I did not isolate either.

## Real forms (follow-up request: non-IRS forms from pdfmanager-data)
Not run: there are none to run. `corpus-full/forms_and_printouts/` holds exactly 20 files, all `irs_*` (README: "Official US IRS federal tax & reporting forms"; the
USCIS forms were blocked and replaced by IRS ones). `corpus-drive` has the same set. `CORPUS_STATUS.csv` has no other form-like category: the rest is books, newspapers,
NASA papers, military and agricultural manuals, and index/catalogue volumes (`index_cards_and_misc`, which are printed indexes, not blank forms). Nothing was copied or scored.
So the held-out result above remains the only evidence outside the 20 IRS forms (FORM-01), and it is same-generator. A real-world reading needs real non-IRS blank forms
(surveys, applications, order forms) added to the corpus; page-hunting inside the manuals for a stray printed form page would be a hand-picked, tiny sample and was not done without a go-ahead.
