# Fix round 5: FORM-01 entry-line placement (src/engine/fielddetect)

## What was built
`placeOnEntryLine` (detect.ts, option `entryLines`, default ON). For a text slot at least 20 pt tall, the field sits on the printed entry line when exactly one is found in the lower part (below 40% of the slot, and at least 9 pt under its top):
- a drawn horizontal rule inside the cell (not the cell's own walls); or
- an underscore / dot leader word; or
- a "$" on the cell's bottom row, at its left edge or just outside it (the amount is typed beside it).
Height 12 pt, x-range = the line (or beside the "$" to the cell's right edge). No change when: no line (whole cell kept), two or more rules (a ruled writing area, kept whole), printed text sits on the line (it underlines a label), or the line is under 30% of the slot width. The cell's remaining area stays claimed so its bottom wall does not become a second write-on line.
Nothing is cut to the bottom to fit a metric: with no printed line, the whole cell stays.

## Default: ON
The behaviour is structural (fires only where a rule, leader or "$" is printed in the lower part of a tall slot). Non-IRS check shows no wrong placement and no change where no line exists (below). Switch off with `entryLines: false`.

## Non-IRS check (renders at 120 DPI in ~/Desktop/pdfmanager-data/_tools/r5-form/)
The corpus has no non-IRS form (forms_and_printouts is 20 IRS forms), so: generated layouts (pdf-lib, w/mkfix.mjs) and the three non-IRS PDFs found on the machine (a character sheet, the Infinite Ages sheet, a CUPS sample form, flattened).
- nonirs-fixture-invoice-rule(.png / -BEFORE.png): 12 tall boxed cells, label on top, entry rule near the bottom. Before: whole 38 pt cell. After: 11 pt field on the rule, no second field from the bottom wall (a first version made one; fixed with `claimed`).
- nonirs-fixture-expense-dollar.png: "$" on bottom row of tall cells -> field beside the "$"; "$" at the top of a tall cell -> unchanged, whole cell under it.
- nonirs-fixture-application-norule.png: tall address/comments boxes without a line -> whole cell kept.
- nonirs-fixture-leader-lined-notes.png: underscore leader in a tall cell -> on the leader; 3-rule notes box -> whole box kept; a short rule above a tiny printed caption -> unchanged.
- nonirs-fixture-underline-comb.png: comb boxes fine; underline-only lines are NOT detected (see below).
- nonirs-iacs-p1/p2.png, nonirs-charsheet-p1.png: real non-IRS pages; before/after field lists identical (the feature did not fire, so no harm; it also shows no benefit there).
Looked at by eye: every placement above sits where a person would type.

## Measured (harness, `eval/run.py --goal FORM-01`)
| Harness | Before | After |
|---|---|---|
| 3 forms (W-4, W-9, 1040; previous harness) | 0.886 (text 180/189) | 0.890 (text 181/189) |
| 20 forms (merged r5d harness) | 0.686 (P 0.683, R 0.690, text 1301/2028) | 0.687 (P 0.683, R 0.690, text 1302/2028) |
Only the W-4 amount cell moved. FORM-02..06 re-run: 5, 5, 5, 5, 5 (1.0, 0.9737, 1.0, 0.9999, 1.0), identical to round 4.
Independent check on the 17 untuned forms by diff: only W-4 changed.

## Honest reading
The tall-cell misses on 8949, Sch D, Sch A and 2848 are NOT fixed. Their cells have no printed rule, leader or "$" in them (checked by diffing predictions on flattened forms): the entry line is invisible on the page, so by the reviewer's ruling the whole cell stays. The feature is correct and safe but nearly worthless for the IRS score (+1 field). Do not expect the 0.19 on 8949 to move from this lever; its misses need a different cue (multi-row tables, row-count/height structure), not entry-line placement.

## Found, not fixed
Underline-only pages: when every long rule on a page is a write-on line, `contentEdges` treats them as table edges and the `> 0.8 x contentW` filter drops them all (fixture page 3, six 300 pt lines: zero fields). Real, general recall bug for plain "Name ____" forms. A frame test (no vertical rules/stroked boxes) was tried and fails when comb boxes share the page; needs a better table-vs-lines test.

## Round questions
- Why was the fix needed? Reviewer ruled slots must not be cut to the bottom line to fit the metric, but a printed entry line is a legitimate cue for where to type.
- Why could it not have been right the first time? The IRS tall cells have no printed line at all, so the premise (tall cell with a line) was true on common layouts but not on the forms that cost the score; only a non-IRS fixture check and a diff of predictions showed that.
- What makes the next attempt a large step better? Do not pursue line placement for 8949/Sch D/Sch A/2848; dump those cells' geometry (row heights, column structure, repeated cell grids) from the flattened pages and work on table/row structure; keep the non-IRS fixture generator (w/mkfix.mjs) as the placement yardstick; fix the underline-only recall bug.
