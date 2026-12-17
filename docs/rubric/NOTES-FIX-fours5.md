# Fix round 5: goals at 4 that need 5 (FORM-01, RES-02, MISC-02, MAN-02, MISC-03)

Branch `wp/r5-fours`. Measured with `eval/run.py --goal <ID>` on this machine (fx-fours-* run ids, not committed). Baseline = round 4 official run.

## Result

| Goal | Before (round 4) | After | Score |
|------|------------------|-------|-------|
| RES-02 | kendall_tau 0.807 | 0.938 (anchors found 0.98, splice 0.0) | 4 -> 5 |
| FORM-01 | field_f1 0.828 (P 0.815, R 0.842; text 145/189) | 0.886 (P 0.818, R 0.968; text 180/189, checkbox 89/89) | 4 -> 4 (0.9 needed) |
| MISC-02 | numeric_cell_rate 0.909 | unchanged | 4 (OCR-capped, see below) |
| MAN-02 | cell_exact_match 0.861 | unchanged | 4 (OCR + header rows, see below) |
| MISC-03 | group_quality 0.920 | unchanged | 4 (OCR-capped, see below) |

Goals that share the code I changed, re-run on the branch (all unchanged or better; BOOK-01/BOOK-03 gains are in the merged base too, checked by running the base commit): MAN-01 5 (1.0), BOOK-01 5 (1.0), BOOK-02 5 (0.9826), BOOK-03 4 (0.946), NEWS-03 4 (0.7206), NEWS-04 1 (0.0663), FORM-02 5 (1.0). Typecheck and `npm run test:unit` pass (72 files, 653+ tests; new: fielddetect/whitecells.test.ts, layout/slides.test.ts).

## FORM-01 (src/engine/fielddetect)

Misses before: 44 of 278 truth fields. All on the flat 1040 (tinted page, white entry boxes: name row, date row with grey MM/DD/YYYY, amount column), plus tall amount cells on W-4/W-9 and the W-9 table cells.

Attempts (measured):
1. The vector reader dropped every white-filled rectangle. On a tinted form the white boxes are the only drawn trace of the entry boxes (no rules). Now `PageVectors.whites` keeps them; `addWhiteCells` turns a white box (>=14 x 7 pt, on a bigger tint, not under a grey cell) into a cell for the normal slot search. A region the rules left undivided but white boxes split is replaced by the boxes. 0.828 -> 0.848 -> 0.870 (split regions) -> 0.886 after step 3.
2. Date placeholders: a printed MM / DD / YYYY word is one slot (6 truth fields on the 1040). 0.870 -> 0.881.
3. A white label cell holding a smaller white entry box (the "enter it here" PIN boxes) uses the inner box. 0.881 -> 0.886.
Both options default ON (`whiteCells`, `datePlaceholders`).

Independent check (rule: heuristics fitted on few files need files never opened): I flattened the other 17 IRS forms in the corpus that no one tuned on (1040 schedules, 1099s, W-2, 941, 2848, 8949, SS-4, ...) and scored them the same way as the harness, base commit vs this branch: F1 0.657 -> 0.657 (only W-2 moved: 580 truth, +2 predictions, 0 hits). So the change does not hurt untuned forms and helps the tinted one; none of the 17 is tinted, so it cannot show a gain there.

IMPORTANT finding (report to Donaven): the harness's three forms (W-4, W-9, 1040) are the ones the detector was tuned on. On the 17 untuned IRS forms the same detector scores **F1 0.657** (P 0.662, R 0.653; worst: 8949 0.19, 1040 Sch D 0.27, 2848 0.53, Sch A 0.46). A harness score of 4-5 for FORM-01 overstates the real product by about 0.2 F1. The biggest single cause on the untuned set is the one below.

What is left on the 3 harness forms (about 40 predictions with no truth field):
- Signature and "Date" boxes beside signatures (truth has no text widget there: they are signature fields), greyed-out "no entry" lines whose right-hand box is still drawn white (1040 left column), and the instruction pages (W-4 p5, W-9 p3-5) whose tables have empty cells. These are visibly slots; no general rule separates them from real ones. A page "prose density" test does not separate instruction pages (W-4 p4 has fields and 66 prose lines, instruction pages have 53-124), so I did not ship it.
- 9 text fields missed: tall amount cells (cell 22-34 pt high; truth is the bottom ~11 pt line, our slot is the whole cell, IoU 0.48 just under the 0.5 bar; 160+ cases on Form 8949 alone). A box cut to the bottom line would pass the bar but would be fitted to the metric, not to any cue on the page (no label or rule marks the line), so it was not done. Product decision if wanted: in cells taller than ~1.8 lines with no printed label, place a one-line slot at the bottom.

## RES-02 (src/engine/layout)

Per group tau before: 0.833 / 1.0 / 0.632 (slide: Case description) / 0.765. The slide page was wrong in four ways, each found by dumping blocks for the harness input:
1. Bullet marks "•" hang 17 pt left of their text; the whitespace river between them split them into their own block that was read first ("• • • Testing ..."). `buildSegments`: a bullet mark joins the line it leads (wider gap allowed, river ignored). All kinds.
2. A one-line first bullet followed by longer wrapped bullets was cut off from them (`buildBlocks` width cap on a block that is one line wide). Now a bullet-led one-line block takes a bullet-led line with the same left edge. (A first version of this rule for any one-line block merged "Introduction" with the paragraph below on another paper; the bullet-led condition fixed that, found by diffing base vs branch outputs over all 11 research papers.)
3. The heading "Experiment" sat beside/above the first bullet and was swallowed by `absorbFragments` (meant for ad fragments) once the list block grew upward. Papers only: a fragment whose centre is above the host block's top is not absorbed.
4. The slide title "Case description" is white text over a full-width banner picture: its words were treated as picture labels (dropped), and once kept it was typed a running head (ratio 1.55 < 1.6) and dropped. Papers only: a full-width strip at the top or foot with text over it is a banner (words stay text), and a head larger than 1.35 x body type is a title, not a running head.
Result 0.807 -> 0.938. The 4th group item (Mars ISRU p2, 0.833) is the footer order of "National Aeronautics..." vs the title; unchanged.
Heuristic check: changes 3 and 4 are paper-only; changes 1 and 2 touch all kinds but only for bullet marks. Independent check: reflow --kind paper over all 11 research papers (pages 1-8, text layer, base vs branch): 7 identical, 2 differ only by now-kept bullet marks, 1 by one dash/comma; the slide deck gained the missing title and order. MAN-01, BOOK-01..03, NEWS-03/04 re-run unchanged (see above).
Harness note: `M.locate` settles tied windows by luck for short anchors ("CFD" matches three places); this moves a single item's tau by about 0.02 and is not worked around.

## MISC-02, MAN-02, MISC-03: misses listed, no general non-OCR fix found

MISC-02 (264 cells, 24 missed): digit misreads (44,352,698 read 44,852,698; 30,530 as 80,530; 85 as 13; 1,153,144 as 1,158,144), dropped characters in labels ("(ft.)" read "(ft" with the ")" and "." as separate junk words; "(16 years" read without the bracket; "namber"), missing dittos, and one table where a ditto of the line above was attached to a first row. All come from the bundled OCR reading small 1880s type; the product code is fine ("(ft.)" is split into "(ft" ")" "." by OCR, the dot is indistinguishable from a leader dot). To reach 0.95 the OCR would have to read about 15 more cells right: capped by the bundled OCR engine (a bigger bundled model or optional local engine is a product decision for Donaven).
MAN-02 (144 cells, 20 missed): two group-header rows are not in our tables at all (12 cells: the "Contents. / Page." heading above a leader table, and the multi-line rotated header of the grades table: "Grade No.", "Mini-mum test weight per bushel.", "Moisture content.", ...), plus OCR errors in 6 cells ("Grainfserghiims", "gEains", "Shall pe cool", "KXumber of days", "deys back"). Header rows above the first row are a table-detection feature (shared by RES-01, NEWS-05, MAN-02, MISC) and the rotated page needs hyphen-joined, column-assigned header lines; not attempted in this round (regression surface is every table goal). If it landed, MAN-02 would reach about 0.94, still under 0.95 because of the OCR cells.
MISC-03 (group_quality 0.920; entry recall about 155/186 = 0.83, duplicates 0): the misses are OCR (page numbers read 15/185/300 for 115/155/302, "taos" for days, stray ink glued into entries). Note for the next reader: the harness writes the three index outputs under one file name (the tag is the first 20 characters of the file name, all three share it), so only the last file's output survives in the results folder; the score is read right after each run so it is not affected, but diagnosis from the folder is misleading. Evidence: the three outputs differ when run by hand.

## What did not work / dead ends
- Treating every one-line block as able to take a wider line (merged headings into paragraphs).
- A page-level "prose" guard for FORM-01 instruction pages: no threshold separates them from form pages that carry fields.

## Round questions
- Why was the fix needed? RES-02's slide page failed because four small layout rules, each right for papers and newspapers, were wrong for slides (hanging bullets, short first bullet, heading beside a list, title on a banner); FORM-01 failed on the one form whose entry boxes are white on a tint, where our reader threw away the only thing that drew them.
- Why could it not have been right the first time? The harness reports one number per goal. The per-item view (which block holds which anchor, which truth field has no prediction) is only visible when the stage input is dumped, and the three FORM-01 forms and the 4-item RES-02 ground truth are too thin to show how much of the score is fit versus real: the 17 untuned forms score 0.657 against 0.83 on the harness three.
- What makes the next attempt a large step better? (1) Keep the untuned-form check as the FORM-01 yardstick (flatten each fillable IRS form, score with the harness matcher; scripts are two screens of Python) and work from its biggest loss, the tall-cell line placement and multi-row amount tables (8949, Sch D, 2848). (2) For OCR-bound goals (MISC-02, MAN-02, MISC-03) stop at the miss list: every remaining miss is a misread glyph, so the lever is the OCR engine, not post-processing. (3) For layout goals, diff base vs branch output over every document of the same kind before keeping a rule; that caught the "Introduction" merge in minutes.

## Follow-up after the independent RES-02 review (round 5d)
The reviewer rejected the `kind === 'paper'` gate (the harness passes the kind from the corpus category; in auto mode the slide file is guessed "book") and the 1.35 head ratio tuned on one slide. Changes (commit "re-key slide fixes on page structure"):
- No kind in any slide rule. Banner: a full-width strip touching the page top or foot with at most 14 words on at most 2 rows over it (text stays text). Title: a block sitting on such a banner is a headline, never a running head (the 1.35 ratio is gone; the head test is the old 1.6 again). Heading above a block: a fragment whose centre is above the host's top and taller than the host's type (>1.05x) is not absorbed.
- Regression on the slide: "CFD" was demoted into the citation (demoteFragments) and the bullets of the second list ran together in the output. A heading directly above a bulleted list is no longer demoted; reflow starts a paragraph at each bullet-led line, but only in a block that is a list (>=2 bullet lines at one left edge, >=half the lines), so OCR noise bullets on newspapers do not split paragraphs.
- Fix 1 limited: a bullet mark only reaches past a word space and a river when other bullet marks share its left edge (a hanging list). A lone "•" is an ordinary word, so it no longer joins across a column gutter.
Measured (before = merged state e20bcee, after = this branch), reflow `--pages 1-6 --ocr off --format md`, kind as the harness passes it, over the reviewer's list (books, manuals, misc, 11 papers, 7 newspapers): 14 books/manuals/misc and 8 of 11 papers unchanged or trivially changed; slide deck and NASA lists now split bullets and keep headings (SECTION I INTRODUCTION, ABSTRACT); newspaper pages (text-layer noise) reshuffle (Oakland 92 diff lines, Hawaiian Gazette 1902 about 180, Portsmouth 44-54), same tokens, no new broken real sentences seen on samples; most of the newspaper delta is the removed lone-bullet joins and the ungated fragment rule.
Harness (before -> after): RES-02 tau 0.938 -> 0.938 (5); NEWS-03 0.7206 -> 0.7206 (4); NEWS-04 0.0663 -> 0.0691 (1); BOOK-01 1.0 -> 1.0 (5); BOOK-02 0.9826 -> 0.9826 (5); BOOK-03 0.946 -> 0.946 (4); BOOK-04 0.946 -> 0.946 (5); MAN-01 1.0 -> 1.0 (5); MISC-03 0.920 -> 0.920 (4).
RES-02 with no `--kind` (CLI run on the same page subsets, same scoring): base 0.798 -> 0.924 (the fixes now fire in auto mode; with `--kind paper` 0.938; the 0.014 gap is one tied-window pick on the first-page footer item).
Not final: an independent check follows. Known leftover: on the slide the "Experiment" label (a short heading set right of the list) is still typed body and prints on the same line as the first bullet.
