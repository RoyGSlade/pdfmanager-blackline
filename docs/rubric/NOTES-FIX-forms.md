# NOTES-FIX-forms: field detection on plain forms (round 7, branch wp/r7-forms)

Scope: `src/engine/fielddetect/` (make-fillable CLI command and the app's fillable tool).
Review finding that started this round: FORM-01 (IRS forms only, F1 0.687) hid three shapes of form that detection
missed completely: numbered-question surveys (0/10), full-sentence prompts (0/6) and large free-text boxes (0/2).

## Data and scoring

* Tune only: `/dev/shm/form-fixtures/tune/` (20 generated forms x text / clean scan / tilted grey scan, truth beside each).
  `heldout/` was never opened.
* Scorer: scratch script (not committed, not in eval/) that runs `make-fillable --fields`, then matches per page with
  `harness.metrics.match_boxes(truth, pred, 0.5)` imported from the case's own module (same rule as `tc_form_01.py`:
  greedy one-to-one, IoU >= 0.5, all field types together, micro P/R/F1).
* Degraded truth boxes are axis-aligned bounds of tilted boxes (README of fx-forms). IoU 0.5 is the headline; 0.4 is
  shown too. Detected boxes on a tilted scan are the bounds of the levelled box mapped back, so they are comparable.
* Every number below is "measured (own check)" on the tune half, which the rules were written against. Expect the
  held-out half to be lower.

## Result (tune half, F1 before -> after, IoU >= 0.5)

| archetype | text | scan | degraded | all |
|---|---|---|---|---|
| survey-numbered | 0.83 -> 1.00 | 0.07 -> 1.00 | 0.00 -> 1.00 | 0.39 -> 1.00 |
| survey-grid | 0.63 -> 0.99 | 0.02 -> 1.00 | 0.00 -> 0.97 | 0.25 -> 0.99 |
| sentence-prompts | 0.35 -> 0.99 | 0.38 -> 0.97 | 0.06 -> 0.92 | 0.19 -> 0.96 |
| freetext-boxes | 0.49 -> 1.00 | 0.32 -> 1.00 | 0.04 -> 0.95 | 0.15 -> 0.98 |
| label-lines | 0.78 -> 1.00 | 0.69 -> 0.99 | 0.00 -> 0.99 | 0.53 -> 0.99 |
| boxed-labels | 0.70 -> 1.00 | 0.38 -> 0.97 | 0.04 -> 0.95 | 0.36 -> 0.98 |
| combs-ids | 0.72 -> 1.00 | 0.41 -> 0.94 | 0.00 -> 0.96 | 0.26 -> 0.97 |
| tables | 0.85 -> 1.00 | 0.82 -> 0.94 | 0.35 -> 0.94 | 0.67 -> 0.96 |
| **all** | **0.72 -> 1.00** | **0.40 -> 0.98** | **0.05 -> 0.97** | **0.36 -> 0.98** |

At IoU >= 0.4 (the looser threshold the fixture README suggests for tilted boxes) the totals are 1.00 / 0.99 / 0.98 / 0.99.
Counts at IoU 0.5: tp 616 -> 1732, fp 1025 -> 39, fn 1133 -> 17 (1749 truth fields).

IRS check (official harness, defaults): FORM-01 0.6875 -> 0.6897 (no form below its old score; f1040sa +0.032,
f941 +0.032, f2848 +0.008, fw4 +0.008). FORM-02 5 -> 5 (178 of 178 values filled, was 179 of 179; round trip 1.0).
FORM-04 5 -> 5 (it does not call make-fillable; re-run because the engine changed). Only FORM-01 and FORM-02 call
make-fillable.

Overlay pictures (truth green, detected red, degraded variant, page 1): `/dev/shm/forms-shots/<archetype>.degraded.png`.

## What was wrong (diagnosis, measured before changing)

1. Scans and tilted scans were barely read: baseline F1 0.40 (clean) and 0.05 (tilted).
   * The raster fallback (`rasterRules`) only found long lines at 150 dpi, ignored tilt (a 1 to 2 degree tilt broke every
     rule into pieces and made rule widths unusable), had no short cell walls (combs, row cells under 22 pt), and could not
     see hollow tick boxes or rating circles at all.
   * OCR reads empty circles and comb walls as words ("oOo", "|", "HENNE"), which then count as printed text inside the cell.
   * A page edge on a grey scanner bed showed up as a line.
2. Rating circles were invisible on every page type: curved paths were skipped by the vector reader.
3. Text pages (baseline F1 0.72): the cell search treated the empty space between sections (closed only by the artificial
   table edges) as a cell; a prompt sentence inside it made a slot to the right of the sentence. Full-page-wide frames
   were rejected as "gaps between sections", framed boxes with no label were dropped, ruled-line stacks became one field per
   gap, slash dates became three fields, `MM DD YYYY` captions under the boxes became fields, a footer rule and signature lines
   became one-line fields.

## What changed (src/engine/fielddetect/ plus the CLI flags)

New `rasterstruct.ts` (scans only, greyscale, pure TS, no new dependency):
* bed mask (a page edge on a darker scanner bed is not a line), tilt from row projections of dark pixels (0.025 degree
  steps over +-3.5 degrees; a level page stays exactly level), bilinear levelling, dark threshold relative to the paper level;
* rules from the existing line finder on the levelled image, pieces a few points apart joined, rule width scaled back
  from the blur-fattened width (0.6x) so thin write-on lines still read as thin;
* short cell walls between two stacked rules (combs, tick-box rows, table rows under 22 pt);
* rings (hollow squares, rounded boxes and circles, 8.5 to 30 pt, closed, empty inside) and slashes (leaning strokes
  the height of print) as connected components; `shade(box)` for how dark a box's paper is (section bars, header rows).
* `page.ts`: `readPage` (what a page shows, in the levelled frame) and `detectPage`; words move into the levelled frame;
  detected boxes map back as bounds of the four corners; `separateBoxes` trims overlaps that tilt creates (a PDF widget
  cannot be tilted, and the CLI refuses overlapping widgets). OCR noise removal: words centred in a ring, words a ruled
  line runs through, line-like marks on a rule, a ring inside a longer letter word (a round letter of a heading).
* `vector.ts`: small closed curves become a ring (rect + four rules) on text pages too.

`detect.ts` (option `plainForms`, default on; `--plain-forms off` restores the old behaviour):
* a cell with no drawn wall on either side that is taller than one line is the space between rules, not a cell (unless a
  label starts at its very top, the usual captioned entry box);
* empty frames with walls on both sides are fields even full-width and even with no label (>= 28 x 100 pt);
* rows of empty cells in one drawn frame are one multi-line field; open-ended ruled lines at an even spacing with nothing
  between and no label on the same row are one multi-line field (box from one line-height above the first line to just
  under the last);
* a long thin rule is an answer line when a sentence of five or more words sits just above it and nothing just under it;
  a short rule piece with a slash beside it counts (written dates); the top edge of a drawn box is not a line;
* a rule with a caption containing "sign" and room above is a 33 pt signature box; a margin-to-margin rule near the foot of
  the page with small print under it is a footer, not a line;
* date parts divided by slashes (boxes or lines, not the IRS-style MM/DD/YYYY placeholder slots) are one field;
  `MM DD YYYY` printed under a short rule or inside a sentence is a caption;
* scans only: shaded cells are walls, text running across a cell with no free band under it is a notice box;
  a column of cells each holding one printed line is data that came printed.

Options that ship OFF (fitted on very few forms; CLI flags `--heading-rows`, `--grid-entry-line`):
* `headingRows`: an empty cell next to a heading and directly over a bigger answer area is part of the heading row.
  Fitted on 4 cases in 2 fixtures. The numbers above were measured with it OFF.
* `gridEntryLine`: in a grid of 3 x 3 or more empty cells two lines tall (21 to 28 pt), the field is the bottom line,
  one line high. This is the secondary goal (IRS data tables): with the flag, FORM-01 goes 0.690 -> 0.760
  (f8949 0.19 -> 0.82, f1040sd 0.27 -> 0.70, f2848 0.55 -> 0.67, no form lower; measured with my own copy of the
  case's matching, not the harness). It encodes a convention seen in three IRS tables, so it stays OFF until a checker
  runs it on forms it was not fitted on. f1040sa is 0.49 (was 0.46): its tall cells carry the left-hand description text
  in the same cell, and no general structure rule was found that did not need a per-form guess.

## Fitted parts and what to treat as risky (a held-out checker should look here first)

Everything under `plainForms` was written against the 20 tune forms, so it is "fitted on few files" in the strict sense of the
round rules, even though each rule is about drawn structure (walls, spacing, captions), not about any document. It ships
ON because FORM-01 stays level (0.6875 -> 0.6897) and the `--plain-forms off` switch restores the old results. The numbers I
would distrust most on unseen forms: stack line spacing 12 to 40 pt and "first line minus 15 pt" for the top of a stack;
"five words above" for a prompt line; signature box height 33 pt; the footer position (bottom 12 percent, symmetric
margins); the notice-box test (0.8 of the width, 6 words, no 8 pt free band); the printed-data-column test; the 0.6 rule-width
scale on scans; the ring size window 8.5 to 30 pt. The raster pass itself (tilt, bed, short walls, rings, noise
filters) is generic image handling and is not switchable.

## Attempts log (measured, tune half F1 over all 60 files)

1. Baseline 0.363 (text 0.72, scan 0.40, degraded 0.05).
2. Raster pass: tilt + levelling + short walls + rings, circles in vector pages: 0.635.
3. Drop OCR letters inside rings: 0.767.
4. Rule widths scaled back on scans (thin lines were read as heavy dividers): label-lines degraded 0.43 -> 0.92;
   but the CLI then refused survey-grid degraded (overlapping tilted widgets) -> `separateBoxes`: 0.803.
5. Plain-form structure (open cells, stacks, signatures, slash dates, footer): 0.916.
6. Prompt lines, short date pieces, top-of-box rule, label-less frames: 0.933.
7. Scan word noise (rule-crossing words, "|"): 0.966.
8. Slashes from ink, shaded cells, notice boxes, data columns: 0.975. FORM-01 here fell to 0.685.
9. IRS regressions chased with a temporary per-rule switch (a global set of rule names, not committed): the open-cell rule
   killed single-line IRS entry rows (height <= 17 pt is now exempt), the notice rule hit label cells with long text on
   vector pages (now scans only), row stacks merged IRS table columns (now needs a frame the size of the stack), the
   slash-date merge merged IRS placeholder slots (now only drawn parts), a stack with a label far to the left (labels on
   the row at any distance now). FORM-01 0.6903 and tune 0.973.
10. Broken scan rules joined, rings kept when OCR reads a row of circles as one long word, slash boxes read as tick
    boxes now join into the date: 0.984 (text 0.997, scan 0.983, degraded 0.972).

Dead ends: a caption test that needed "no rule below" (adjacent boxes break it); a caption test by "inside a small face"
(IRS placeholders float in open space); a loosened data-column test and a looser signature-caption regex (no change).

## Harness / fixture observations

* Degraded truth is the bounds of a tilted box; a perfect detector can score IoU < 0.5 on the thinnest boxes at 2 degrees.
  Our boxes are bounds too, so this was not a limit here (IoU 0.4 and 0.5 totals differ by 0.01).
* FORM-01 rewards one convention (12 pt widgets inside 24 pt cells) that the plain-form truth does not share (whole
  cell). Both cannot be default at once; that is why `gridEntryLine` is an option.
* Disk filled to 0 free during the last step; one write truncated this notes file and detect.ts to zero bytes and both were
  restored (detect.ts from git, this file rewritten). No result depended on the lost copies.

## Round questions

1. Why was the fix needed? FORM-01 was IRS-only, so the three shapes of form most people hold (surveys, written-answer
   forms, free-text boxes) were never measured, and a scan or a tilted scan was never read properly: the raster fallback
   was written for long straight lines on a level page. The review that tried plain forms scored 0 of 18.
2. Why could it not have been right the first time? There was no plain-form test set with known field boxes, and the
   scan path had never been run on forms with circles, combs and short walls. Four problems hid behind one number
   (tilt, OCR noise on lines, short walls, structure of open cells); each showed only once the one before was fixed. The IRS
   convention (fields on the bottom line of tall cells) also conflicts with the plain convention (whole cell), which
   only a side-by-side measurement shows.
3. What makes the next attempt a large step better? The generated fixtures (40 forms x 3 variants with truth) plus the
   scratch scorer and overlay script are a 60 to 120 second loop that separates text from scan from tilted scan; the
   per-rule switch found each IRS regression in minutes and is worth keeping as a real option list. Next: have the
   held-out checker run with `--plain-forms on/off` and the two OFF flags, keep what it confirms, and turn the OFF flags
   on only with its numbers. Candidate next work: f1040sa-style cells with description text and an entry line, and slash
   dates in scans where the slash touches the underline (still 1 FP + 1 FN per form).
