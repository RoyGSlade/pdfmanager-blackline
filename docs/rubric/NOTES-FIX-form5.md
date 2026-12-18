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

## Found, then fixed in step 2 (below)
Underline-only pages: when every long rule on a page is a write-on line, `contentEdges` treats them as table edges and the `> 0.8 x contentW` filter drops them all (fixture page 3, six 300 pt lines: zero fields). Real, general recall bug for plain "Name ____" forms. A frame test (no vertical rules/stroked boxes) was tried and fails when comb boxes share the page; needs a better table-vs-lines test.

## Step 2: write-on lines are not table edges (fixed)
Bug: when every long rule on a page is a write-on line, `contentEdges` read the aligned stack as table edges, closed the page there, and the `> 0.8 x content width` filter dropped every line (six "Name ____" lines gave zero fields).
Fix (detect.ts, option `writeOnLines`, default ON): `findWriteOnRules` marks a rule as write-on by structure alone: thin (< 1 pt), at least 30 pt long, no vertical rule touching it, no stroked box edge running along it, and label text on its own baseline within 90 pt before or after it, or a caption starting right under it (signature line). Marked rules are left out of `contentEdges` and skip the content-width / 0.92-page-width length filters. Grid rules are never marked (a vertical meets them), so tables and comb boxes keep working.
Tests (writeon.test.ts, 6): underline-only page, full-width signature lines, underlines plus a table (cell count equal with and without), underlines plus comb boxes (comb kept), long dashed lines plus underscore leaders, and a negative test (table edges, heading rule, rule with a touching vertical are not write-on). Each fix test asserts the result with `writeOnLines: false` is worse, so it fails without the fix. Honest limit: the underscore-leader case alone already worked before; the test makes it fail-without only through the long dashed lines beside it.
Renders (non-IRS, generated): _tools/r5-form/nonirs-writeon-p3/p6/p7/p8.png and nonirs-writeon-p6-BEFORE.png (0 fields before, 7 after: five labelled lines and two full-width signature/date lines).

False-field check (before = `writeOnLines:false`, after = default, same code otherwise):
- 20 flattened IRS forms, pages 1-8: 17 forms identical. Changes: f2848 p2 +1 line (beside "List any other specific deletions...") and one box 1 pt narrower; f4506t p1 +1 (between the "Signature" and "Title" captions, the signing line; likely a signature widget in truth); f4868 p3 -2 (both removed fields were false: one beside the "Specific Instructions" heading on an instruction page, one on a prose page; viewed by eye).
- 18 non-form corpus documents, first 6-8 pages each (research papers x9 incl. nasa 19990008037 with 121 fields, manuals FM16-100, FM17-71, handbook grain, MATA handbook, CAT manual, census 1883, catalogue 1916, dial index 1910, a book): zero fields added or removed. (OCR off, text layer only.)
- Known gap, not caused by this: those prose and table pages already carry false fields (e.g. 121 on one NASA paper); a page-level "this is not a form" guard is still open.

Measured (20-form harness): FORM-01 field_f1 0.686 -> 0.6875 (P 0.684, R 0.691, text 1302 -> 1304 of 2028), score 3. Per form: f4868 0.750 -> 0.800, f4506t 0.619 -> 0.651, f2848 0.529 -> 0.537; others unchanged. FORM-02..06: see report (all 5, unchanged).
The IRS scores barely move because IRS forms are mostly boxed tables; this bug mattered for plain underline forms, which the IRS set under-represents.

## Round questions (step 2)
- Why was the fix needed? Table-edge detection treated any stack of aligned long rules as table edges, so the most common plain form layout (label and line) produced no fields at all.
- Why could it not have been right the first time? The corpus only holds IRS forms, which are boxed tables; the bug has no visible case there. Only a generated non-IRS fixture exposed it, and my first guess (no frames on the page) failed because comb boxes share such pages.
- What makes the next attempt a large step better? The generated fixture page set (w/mkfix.mjs: 8 layouts) plus the before/after diff over 20 IRS forms and 18 non-form documents (w/det2.mts, w/cmp.py) is now a repeatable false-field check; next work is the page-level "not a form" guard and table-row structure for 8949 / Sch D.

## Round questions (step 1, entry lines)
- Why was the fix needed? Reviewer ruled slots must not be cut to the bottom line to fit the metric, but a printed entry line is a legitimate cue for where to type.
- Why could it not have been right the first time? The IRS tall cells have no printed line at all, so the premise (tall cell with a line) was true on common layouts but not on the forms that cost the score; only a non-IRS fixture check and a diff of predictions showed that.
- What makes the next attempt a large step better? Do not pursue line placement for 8949/Sch D/Sch A/2848; dump those cells' geometry (row heights, column structure, repeated cell grids) from the flattened pages and work on table/row structure; keep the non-IRS fixture generator (w/mkfix.mjs) as the placement yardstick; fix the underline-only recall bug.
