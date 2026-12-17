# Fix round 2: layout, reading order, reflow (NEWS-03, NEWS-04, BOOK-01, BOOK-03, MAN-01)

Branch `wp/fix-layout`. Code: `src/engine/layout/`, `src/engine/reflow/`, `cli/commands/{reflow,tts}.ts`. Method: harness goal run, read the actual output files, compare with ground truth by eye, find the cause, fix, re-measure. A word dump of the OCR result per scan was cached outside the repo so layout and reflow could be re-run in seconds without OCR.

## Final measured results (harness, `eval/run.py --goal`, one run each, this machine)

| Goal | Before (phase 2) | After | Score |
|------|------------------|-------|-------|
| NEWS-03 | kendall_tau 0.573 | 0.721 | 3 -> 4 |
| NEWS-04 | block_f1 0.051 | 0.030 | 1 -> 1 (capped by OCR, see below) |
| BOOK-01 | clean_flow 0.649 (header_removal 0.923, continuity 0.375) | 0.873 (0.955, 0.792) | 2 -> 4 |
| BOOK-03 | tts_cleanliness 0.623 (noise_free 0.889, sentence_integrity 0.357) | 0.780 (0.917, 0.643) | 1 -> 2 |
| MAN-01 | step_accuracy 0.386 | 0.386 | 1 -> 1 (harness subset, see below) |
| BOOK-02 (regression check) | 0.977 | 0.978 | 5 -> 5 |
| RES-02 (regression check) | 0.807 | 0.807 | 4 -> 4 |

## Attempts (measured with the harness unless marked "own check")

| # | Goal | What was wrong (cause found by reading outputs) | Fix | Before -> after |
|---|------|--------------------------------------------------|-----|-----------------|
| 1 | BOOK-01 | A page number in the deep top margin (header row at 15% of the page, outside the 7.5% header zone) stayed as a one-word body block and was welded into the paragraph ("nought 24 of others'"). | `isEdgeRow`: a lone number on the first or last row of the page, with only small pieces beyond it, is a page number whatever the margin. | own check on the two GT books: continuation 2/15 -> 5/15 with fixes 1-3 |
| 2 | BOOK-01 | Footnotes with OCR-glued markers ("1S. John", "1Jer,") or wrapped notes without a marker were left as body and read inside the paragraph that spans the page break. | Footnote zone: first small block set off below the text (gap of 1.2 lines, nothing directly above it), marker forms `1S.`/`1 Edersheim`, then everything of note size beneath the first note is a note. | 5/15 -> 9/15 together with 3 |
| 3 | BOOK-01 | A paragraph start inside a line (end of the old paragraph, wide gap, start of the new one) was split in two segments; the second part became a "headline" and left the text. A 2-line justified paragraph start at the page foot ("II. Hitherto ...") became a heading. | Single-column book pages with no rivers or rules: row gap threshold x2.8. Section-heading rules no longer fire when every line fills the column. | 9/15 -> 11/15 (own check; hawn 8/9) |
| 4 | BOOK-03 | Poetry: sentences are verse lines. Each wrapped (indented) verse line became its own paragraph and its own "headline"; speech output turned quotes curly and dashes into commas, so the verse text no longer matched what is printed. | `splitParagraphs`: an indent after a line that stops mid-sentence continues it. Headline rules do not fire for pieces that start lower case, end on a comma/semicolon or on an article/preposition. `tts` keeps plain quotes and dashes. `strayHyphenJoin`: OCR reads a line-end hyphen as "." or "," ("orthog." / "raphy."), joined when the join is a word and the stem is not. Spaces around an em dash are closed. | sentence_integrity 10/28 -> 18/28 (own check) |
| 5 | NEWS-03 | (a) Running-head rule took the first lines of the columns at the top of page 2 for headers, and header blocks are dropped from the text. (b) Multi-line headline decks were typed `ad` by the display-ad rules and moved to the end of the page. (c) One OCR line that ran across a gutter made a 330 pt wide "block", which forced the whole column to its right to be read before the lower part of the column to its left. | (a) head needs no neighbour on its row and a gap below it; one line only on newspapers. (b) a display block directly above a column of running text (column under >=70% of its width) is a headline. (c) `gutterCuts`: column grid from the clean tall blocks; body-size lines wider than 1.4 columns that cross a gutter are cut there and the page is built again (not when most lines of the block are wide: that is an ad). | tau 0.573 -> 0.721 (Hawaiian Gazette p1 0.81 -> 0.89, p2 0.41 -> 0.80; Oakland p4 unchanged 0.47) |
| 6 | MAN-01 | (diagnosis only) see "Harness findings". | none | 0.386 -> 0.386 |
| 7 | NEWS-04 | Columns were cut into 5-line pieces; stacked body pieces of one column are merged (`mergeColumnStacks`); centered short lines inside a justified column are cut out as headlines (`splitCenteredHeads`). Neither moved headline/body F1 (0 headline matches of 42): boxes do not reach IoU 0.5. The one ad match of the baseline (a big ad box) was lost when the headline-tail guard changed which pieces cluster into ads (own bisect: first commit 0.051, second commit 0.029). | 0.051 -> 0.030, score 1 both (not an improvement; capped, see below) |
| 8 | RES-02 (regression check) | Closing the space around every em dash changed slide text ("simulated \u2014 Residual"), 0.807 -> 0.724. | reflow closes only a one-sided dash space; speech (`tts`) closes all, where verse needs it | 0.807 kept |

## Harness findings (evidence, not worked around)
- MAN-01: `R.pages_of(items)` collects only the item `page` field. The callout GT item sits on PDF page 28 (field `callouts[0].page`) and steps (2)-(5) of that item continue on page 28, but the subset the harness builds holds pages 8, 15, 19, 27 only. So the callout can never be found (callout_preservation 0.0 is unreachable) and four step transitions are lost. Also p8 step (4) is on page 9, which is not in the subset. The subsets are not consecutive pages, so a paragraph cut at the end of page 8 is joined to page 15's first line. Other order misses are `M.locate` fuzzy hits on earlier or later text ("Assistant squad leader." matches the sentence text of another page). Run on the real pages 27-28 the product writes `> **NOTE:** ...` between steps (1) and (2) and keeps the step order. Ceiling with the current subset: order 30/35 and callout 0, i.e. about 0.43.
- BOOK-01: several continuation items quote text that skips a line of the page (e.g. gospel p28 "given by" + "of others' opinions" misses the last printed line "our Lord's words to a wilful setting at nought"; p31 "II. Hitherto I have been guarding against" + "I think without reason" misses the second line "a misinterpretation of our Lord's words--not"; hawn p48's second half is on page 49, outside the sample). They cannot match a faithful reading. Also several GT cases need 92% fuzzy over ~90 characters, so one OCR slip fails them.
- BOOK-03: `unbroken()` compares tokens exactly: GT uses straight quotes and keeps em dashes. Matching is first-occurrence based: a frontispiece caption that repeats a verse line makes the sentence "broken".
- NEWS-04: GT boxes are from a 72 dpi view; the page is 1200 x 1396 pt; 5-pt type. Our word boxes are good to a few points, but OCR on this scan reads x-height boxes of 4-6 pt, so one-line headlines (10 pt tall) must be matched at IoU 0.5 against a 5 pt tall union. Headline lines are bold but the same size as body here (ink density per word measured: headline median 0.19 vs body 0.18, no separation), so no word-size or ink cue exists; only the centered-line cue remains. Result: 0.03 to 0.05 whatever we do; the missing piece is column-aware OCR (better word boxes and line structure), see "OCR cap" below.

## OCR cap (product decision, numbers)
- NEWS-03 Oakland Tribune p4: order among the anchors that are found is perfect (rank sequence 0 1 2 4 ... monotone); tau 0.47 comes only from 12 of 33 anchors not found (OCR misreads such as "KRUCER" for Kruger, 80% fuzzy threshold) which the metric places at the end. Capped by the bundled OCR, not by layout.
- NEWS-04: see above; boxes at IoU 0.5 on 5 pt type are beyond the current OCR word boxes.
- MAN-01: p15 step (2) "Driver, seated in the driver's seat." is read without "driver's" and does not reach the 80% fuzzy match.

## What did not work
- Loosening the word-gap threshold on newspapers (x1.6 to x3) where rivers exist: no gain for NEWS-03, worse on Oakland (0.47 -> 0.26 at x3).
- Ink density per word as a bold-headline cue (no separation).
- Footnote detection by gap alone with a size ratio: word heights wobble 15%; a paragraph under a sub-head was taken for a note. Needs "nothing directly above it" as well.

## Rounds that taught something (round questions)
- Why was the fix needed? The first pass measured layout on clean synthetic gutters and one-column pages and called it good; real scans put page numbers in a deep margin, footnotes without clean markers, paragraph starts inside a line, verse with hanging lines, and display headlines over columns. Each of those made a block the wrong type or the wrong shape, and the reflow stage drops or reorders blocks by type.
- Why could it not have been right the first time? The harness metrics read the output text, not the layout; the error is only visible when the output around a GT passage is read next to the page image. I had no cached OCR to re-run layout in seconds, and first-pass tuning went through minute-long OCR runs.
- What makes the next attempt a large step better? (1) Keep the OCR word dump workflow: `dump` once per scan, `rescore` in 2 seconds; it should live in the repo as a dev script. (2) A "page image next to output" check per failing GT item, as I did for BOOK-01, finds GT errors early so effort is not spent on unreachable items. (3) The two real remaining gaps are outside this group: column-aware OCR with better word boxes (NEWS-03 Oakland, NEWS-04), and the harness subset for MAN-01 (pages of callouts and continued steps).

# Fix round 3: layout, reflow and structure (MAN-01, BOOK-03, NEWS-04, BOOK-06, RES-03)

Branch `wp/r3-layout`. Measured with `eval/run.py --goal <ID>` (one run each, `fx-lay-*` run ids, not committed). Dev method: OCR once per scan into a JSON cache, then `layoutPage` re-run in 2 s (scratch scripts, not in the repo).

| Goal | Round 2 | Round 3 | Score |
|------|---------|---------|-------|
| MAN-01 | step_accuracy 0.457 | 0.457 (real: see harness bug 1) | 1 -> 1 |
| BOOK-03 | tts 0.815 (sentence 0.714, noise_free 0.917) | 0.901 (sentence 0.857, noise_free 0.944) | 2 -> 3 |
| NEWS-04 | block_f1 0.030 (ad 0.00) | 0.067 (ad 0.20, body 0.20) | 1 -> 1 (OCR-capped) |
| BOOK-06 | bookmark_f1 0.667 | 0.667 | 3 -> 3 |
| RES-03 | symbol_fidelity 0.36 | 0.40 | 2 -> 2 |
| NEWS-03 / BOOK-01 / BOOK-02 / BOOK-04 / RES-02 / MAN-04 | 4 / 4 / 4 / 5 / 4 / 4 | 4 (0.7206) / 4 (0.9359) / 4 (0.9767 vs 0.9775) / 5 (0.9462) / 4 (0.8074) / 4 (0.8333) | unchanged |

## Attempts

| # | Goal | Cause (found by reading output next to the page image) | Fix | Before -> after |
|---|------|------|-----|-----------------|
| 1 | MAN-01 | The top two lines of a page that continue a step ("hands it to No. 6 on the ground. Dismounts and ...") were typed `header` (the running-head rule: first block in the top 7.5%, <= 2 lines) and dropped from the text: step (1) of the NOTE item lost its tail on both pages checked. | `isRunningProse`: a candidate head that opens in lower case or has 9+ words is text. | tail restored (own check); score unchanged, see bugs |
| 2 | MAN-01 | "Note.—If the machine gun..." (small caps, mixed case) was typed `body`, and reflow printed `NOTE: Note.—If`. | callout regex also takes `Note.`/`Caution.`/`Warning.` etc. with a stop or dash; reflow strips the same form. | output `> **NOTE:** If the machine gun...` |
| 3 | BOOK-03 | OCR words with no ascender or capital ("my") have a short box whose centre sits below the rest of the line; `groupWordsIntoLines` (centres only) put "my" on its own line: "streams wife has never / my quaffed". | `layout/geometry.ts groupLines`: also joins words that share a baseline (0.3 median height). Used by `layoutPage` (doc/model.ts is another owner's file and is untouched). | sentence "I can't forget that from these streams my wife has never quaffed" restored |
| 4 | BOOK-03 | Verse line broken by a long dash: "I can't forget ----- | Just at this point another form" is two blocks on one row, and the wrapped "appears," below was read before the right half. | `readingOrder` option `rowRuns` (not newspapers): after a block, a single-line block on the same row within 6 type heights to its right is read next. | order A, B, C |
| 5 | BOOK-03 | Copyright page / list of illustrations read aloud ("1881, By LEE AND SHEPARD." stayed, whole illustration list merged into one paragraph, scan debris "Ro eee oe se ee ee"). | tts: imprint lines, lists under a "List of ..."/"Contents" heading (short entries, page-number density), dot-leader rows and debris paragraphs (under a third real words, many 1-2 letter tokens) are not read. | noise_free 0.917 -> 0.944 |
| 6 | BOOK-03 | OCR: `"Twas`/`-Twas` for `'Twas`; guillemet `«` for an opening quote; "with." for "with". | textclean: elision apostrophe restored (Twas, Tis, Twere, Twill, Twould, Twixt); `«`/`»` -> curly quotes unless the text is French; stop after with/the/an/and/or/my/your/their/its/his and before a word is dropped. | sentence_integrity 0.714 -> 0.857 together with 3-5 |
| 7 | NEWS-04 | The one ad match (a big boxed ad, IoU 0.73) was lost in round 2. Bisected on a cached OCR of the page: lost at commit e917c1d, because the ad cluster (32 pieces) joined one line of the neighbouring column, whose text block then overlapped the cluster box by 12.6% (> 12% limit). | `groupDisplayAds`: members that overlap a running-text block by 30% or more are dropped from the cluster before the "text inside the box" test. | ad F1 0.00 -> 0.20, block_f1 0.033 -> 0.067 |
| 8 | RES-03 | Born-digital equations kept superscripts as formatting; the GT has `ᵀ`, `⁻¹`, `²` as characters, and `y = [y1, ..., yN]ᵀ` is running text. | `runsFor(..., unicodeSup)`: superscripts with a Unicode form are written as that character in equation runs; in running text only after a bracket or when the run is `T`. | 18/50 -> 20/50 |

Tried and dropped: a "dateline strip under the title" header rule for NEWS-04 (header 0/5 either way: OCR splits and misses the pieces, and it typed lines of an ad as header); spacing around `ᵀ` (GT is inconsistent: `[PᵀP]` but `Pᵀ y`, same gap in the page).

## Evidence

### Harness bug 1: MAN-01 callout_preservation (offset taken in the wrong string)
`tc_man_01.py`: `loc = M.locate(c["text_start"], text, 80.0)`, then `text[max(0, loc[0] - 60):loc[0] + 5]`. `locate` returns an offset in `norm_text(text)` (NFKC, whitespace collapsed), but the slice is taken from the raw `text`, where every blank line between paragraphs is 1+ characters longer. The raw and normalised offsets drift apart by one per paragraph break (here 9181 raw vs 9009 normalised for the same sentence), so the 60-character look-behind lands on other text (`'ecution, the squad leader, assistant squad leader, and Nos. 1, 2,'`). Our output holds `> **NOTE:** If the machine gun is on mount M32, No. 5 must climb...` right before that sentence; sliced from the normalised text the window is `'(1) No. 5—Dismounts caliber.50 machine gun and ... > **NOTE:** —If th'`, which passes. With the offset fixed the goal would be (0.914 + 1.0) / 2 = 0.957, score 5. Not worked around.
Also: step_order 32/35. The 3 misses are `locate` ties and an OCR drop: "Assistant squad leader." (p8 step 2) matches a later, equal-score window (`Assistant squad leader.—Dismounts...`, another item) so its position is after step 3; p15 step (2) "Driver, seated in the driver's seat." is read "Driver, seated in the seat." by OCR (fuzzy < 80).

### NEWS-04 is capped by the OCR word boxes (one item end to end)
Page 1 of the Portsmouth Daily Times (1205 x 1402 pt, 5 pt type). GT has 42 headlines; for each GT headline I took the best IoU over all our blocks of any label: median 0.18, none >= 0.5, 8 >= 0.3; the best match is a `body` fragment for 34 of 42. OCR word height median is 5.3 pt against GT headline boxes of 10 pt, and the OCR boxes inside a GT headline cover a median 27% of its area (4.5 words). The masthead "THE DAILY TIMES" (hollow outline letters) is read as one word, "TIMES"; the dateline pieces are partly missing ("VOLUME I.", "NUMBER 71" not read). Layout cannot make boxes the OCR does not provide. A column-aware or higher-resolution OCR pass on 5 pt news type is a product decision (OCR group).

### BOOK-06
Same 4 of 6 hits. Misses: the ornamental "PROGRAMME." banner (not readable by OCR) and the two-line letterhead `United States Department of Agriculture, BUREAU OF ENTOMOLOGY.` which the GT treats as one heading: our entry is the second line only (ratio < 85) and "STATE PLANT BOARD" is a false positive. Both lines are 17 pt apart (line height 12 and 6), no general rule joins them; n = 6, one item moves the band.

### RES-03
The harness now compares raw text; text-layer pages reached 20/50. Remaining misses on the born-digital paper: stacked fractions (Ĵ/N, picture fallback), spacing GT inconsistencies, bars drawn as vector lines (ȳ, c̄), `ℓ` read as `l`. Scan equations (1994 paper, 22 tokens) stay capped by the OCR engine.

## Round questions
- Why was the fix needed? Round 2 fixed what the first outputs showed; the next layer of defects only shows by reading an output next to the page image: a page-top continued step typed as running head, a short-boxed word split from its line, a verse line cut by a dash, and an ad cluster that touched one stray line. Two of the five goals were also being measured wrongly (MAN-01 offset bug).
- Why could it not have been right the first time? These are interactions between stages (segmentation, typing, ordering, reflow, tts); each looks fine in isolation and the metric hides them. A bisect on cached OCR was needed to find which commit lost the ad match.
- What makes the next attempt a large step better? Keep the OCR cache + `layoutPage` re-run loop (2 s per try) and a per-item "output beside GT" listing as the first step. The remaining gaps are outside layout: OCR box quality on small news type (NEWS-04), OCR misreads in BOOK-03 verse (`8` for `s`, dropped dash glyphs), the MAN-01 harness offset, ties in `locate`, and the two-line letterhead heading in BOOK-06.
