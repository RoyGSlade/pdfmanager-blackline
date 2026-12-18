# Fix round 5: newspapers (NEWS-05, NEWS-04, NEWS-03/01/02 watch)

Branch `wp/r5-news`. Numbers are the harness's own (`eval/run.py --goal <ID>`), one run each; nothing in `eval/` was touched. Result folders were deleted afterwards.

## What was built

`src/engine/layout/newspaper.ts`: a newspaper column detector. It returns the x positions of the gutters of a broadsheet page and the column width.
- Gutter evidence from two places, merged: (a) narrow peaks in the vertical ink profile of the levelled page bitmap (printed column rules; they are broken by headlines and ads, so they are looked for as peaks, not as unbroken lines); (b) strips that no OCR word covers through a good share of the 80 pt text stretches of the page, standing out against covered strips on both sides (white gutters, faint rules). The layout path also feeds the detected vertical rules in as peaks.
- The peaks must form a lattice of equal-width columns (period 7 to 40 percent of the page, at least 4 columns, matched peaks may miss one rule in three). A lattice is the thing a stray word gap or a picture edge does not make. It is refitted by least squares and reaches past the measured gutters only where a weaker trace of a gutter sits on a lattice point (ads and pictures hide the rest).
- Only pages at least 800 x 1000 pt are considered (letter and A4 never are). On the corpus pages of that size the detector fires only on newspapers (checked on the first two pages of all 87 files; the three small IRS forms and every book/manual/paper page are skipped by size, and before the size gate it fired falsely on IRS forms, which is why the gate exists).
- Measured on two different newspapers (not tuned separately): Hawaiian Gazette 1898 page 8: 5 interior gutters at 179, 347, 516, 684, 852 pt (period 168); Portsmouth 1894 page 1: gutters at 302, 446, 589, 733, 877, 1020 (period 143.6), where a ground-truth column grid gives 302, 446, 586, 732, 880, 1016.

Wiring, all opt-in (default OFF, see "Why off"):
- `tables --newspaper-columns`: `getPageWords` detects the lattice on scans (`PageWords.newspaper`), `findTables` takes `gutters` and runs the table search inside each printed column instead of `splitColumns` (which finds no gutter on a broadsheet and returned one junk table).
- `layout --column-grid` (`LayoutOptions.columnGrid`): after classification, the body pieces inside one printed column that follow each other with no headline, ad, table or ruling line between them are one block; a short centred one- or two-line piece is read as a sub-head and breaks the chain.
- Unit tests: `layout/__tests__/newspaper.test.ts` (7), `tables/__tests__/round4.test.ts` (1 added). Fixtures are generated.

## Measured effects (own scripts on cached words, same OCR as the harness)

NEWS-04 (Portsmouth page, 100 ground-truth blocks), macro F1 by label, IoU 0.5:

| | ad | body | headline | header | table | masthead | macro |
| --- | --- | --- | --- | --- | --- | --- | --- |
| default (shipped) | 0.20 | 0.20 | 0 | 0 | 0 | 0 | 0.066 |
| `--column-grid` | 0.33 | 0.33 | 0 | 0 | 0 | 0 | 0.110 |

Body predictions drop from 158 to 42 (ground truth 44), matches go from 20 to 14 of 44 (the merge also joins stretches that the ground truth cuts at small bold sub-heads that the OCR sizes like body text). Score band: 0.1 is the line for 1 and 0.3 for 2, so this is **score 1 either way**; it is a real gain in body and ad F1, not a band change.

NEWS-05 (Hawaiian Gazette 1898 page 8, 5 ground-truth tables, 79 rows): with `--newspaper-columns` the table search runs in the 6 printed columns, but `row_recovery` stays 0.0 (cell_match 0.012). Reasons, measured on the page words:
1. Three of the five ground-truth "tables" (vessels in port, arrivals, departures; 53 of 79 rows) are not tables on the page: they are wrapped comma lists ("Am. ship Tillie E. Starbuck, Curtis, / Newcastle, October 23."). The ground truth reads them as 5-, 4- and 4-column tables. No column finder can see columns that are not printed; it would need a record parser for hanging-indent comma lists (corpus-shaped, not built).
2. The other two (Pacific Mail steamers, ARRIVE/LEAVE mail dates; 26 rows) are leader lists with two panels side by side. The OCR reads them as "Australia | Feb. | 1Mariposs | Feb. 8", "Aorangl... Mar. | 18 Belgie | Mar. | 15". The existing pair reader gets 11 rows of the right shape but the cells are wrong ("Mariposs", "Feb. 8" for "Feb. 3"), and the harness needs every cell of a row right (row = at least 90 percent of cells).
3. Round 4 measured that even a perfect structure has only 72 percent of cells present in the OCR words, 39 percent of rows with 90 percent of cells. Score 2 needs 0.30 of all 79 rows exactly; the two panel tables are 26 rows, so even a perfect reader of them (impossible at this OCR) is 0.33.
So NEWS-05 is **capped by the OCR engine** (and by a ground truth that tabulates prose lists), not by structure: this is a product decision for Donaven (bigger or optional local engine; the OCR trial's numbers decide). The group labels (ARRIVE / LEAVE) cannot apply until a table with the right shape exists; the round 4 `groupLabelAbove` code is untouched and waits for that.

## Why off

The detector, the table wiring and the grid merge were built and checked on two newspaper pages (one drives each goal). The round 5 rule says a heuristic fitted on few files ships off until an independent checker runs it on files I never opened. Neither goal changes band with it on, so nothing is lost: the official score is the same with the default. To switch on after an independent check: `tables --newspaper-columns`, `layout --column-grid` (or flip the two defaults in `cli/commands/tables.ts` and `src/engine/layout/document.ts`). The check to run: NEWS-03 and NEWS-04 with the grid on, on the other 10 newspaper pages in `corpus-full/newspapers` with ground truth made by someone who did not build this.

## What did not work or was not done (dead ends)

- Image-only detection by an ink-free window score (fraction of 80 pt windows in which a 3 px strip is clear): gutters on the Portsmouth page are 4 pt wide and the scan has faint rules, so the clear share peaked at 0.1 to 0.2; replaced by the word-gap score (which sees 0.5 to 0.7 at the gutters).
- Rule peaks alone: fine on the Hawaiian page (rules 0.15 to 0.34 of the text band), but the Portsmouth page has only faint rules (0.10 to 0.17), and a tie-break that preferred the larger period locked onto every second rule (period 286 instead of 143). Fixed by merging the two evidence sources and by letting weak traces extend the lattice.
- Snapping body boxes to the lattice column width (oracle test with ground-truth column edges): 20 -> 21 body matches, so the box width is not what limits NEWS-04; fragmentation and sub-heads are.
- Not done, deliberately: retyping the date strip under the masthead as `header`, snapping sub-head boxes to the column width, typing the standings table as `table`. Each would lift one more label from 0 (header 2 of 5, table 1 of 2 are within IoU range) and bring the macro to about 0.26, but each is a convention fitted to this one ground-truth page. Not built without an independent page to check against.
- NEWS-04 headline F1 is 0 because sub-heads are read as 4 to 6 pt tall boxes of half the heading width (bold 10 pt type, partial OCR boxes): IoU stays under 0.5 whatever the grouping. OCR-limited, same finding as round 4 (best layout-only F1 about 0.3, not reachable at these boxes).

## Goal table (before = official round 4 run; after = this branch, default flags)

| goal | before (round 4) | after (default flags) |
| --- | --- | --- |
| NEWS-05 row_recovery | 0.0, score 1 | 0.0, score 1 (opt-in on: 0.0, cell_match 0.012) |
| NEWS-04 block_f1 | 0.0663, score 1 | 0.0663, score 1 (opt-in grid on: 0.110, own script) |
| NEWS-03 kendall_tau | 0.7206, score 4 | 0.7206, score 4 |
| NEWS-01 cer | 0.0704, score 3 | 0.0704, score 3 |
| NEWS-02 phrase_hit_rate | 0.3525, score 2 | 0.3525, score 2 |
| RES-01 cell_exact_match | 0.9694, score 5 | 0.9694, score 5 |
| MAN-02 cell_exact_match | 0.8611, score 4 | 0.8611, score 4 |
| MISC-02 numeric_cell_rate | 0.9091, score 4 | 0.9091, score 4 |

## Rounds: what they taught

- **Why was the round needed?** NEWS-05 and NEWS-04 both sat at score 1 with a diagnosis (no gutter found on a broadsheet) that pointed at a missing capability: a column detector that survives full-width headlines, ads, faint rules and skew.
- **Why could it not have been right the first time?** The first pass assumed word-based whitespace was enough; it is not on a scan with 4 pt gutters and broken rules. Two different pages (one with strong rules, one with faint ones) were needed before the two evidence sources and the lattice fit were both justified. And the second half of the diagnosis was only visible after looking at the page words: three of the five "tables" are prose lists, which no column work can recover.
- **What makes the next attempt a large step better?** (1) The detector exists and is tested; the next step for NEWS-04 is an independent ground truth page to decide the opt-in flags and the sub-head/header conventions, not more tuning on this page. (2) NEWS-05 needs the OCR decision first (stronger engine on 6 to 7 pt broadsheet type), then a record parser for hanging-indent comma lists if the owner wants those ground-truth tables to count. (3) Always list per ground-truth item whether the print is tabular before building a finder for it.
