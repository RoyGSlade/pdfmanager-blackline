# Fix round 4: books, manuals, newspapers (BOOK-06, BOOK-03, BOOK-01, BOOK-02, MAN-01, MAN-04, NEWS-04)

Branch `wp/r4-books`. Measured with `eval/run.py --goal <ID>` (run ids `fx-books-*`, not committed). Before = official round 3 run.

## Final measured results (run ids fx-books-h-*, last code state)

| Goal | Round 3 | Now | Score |
|------|---------|-----|-------|
| BOOK-06 | bookmark_f1 0.545 (n=6) | 1.000 | 2 -> 5 (indicative, LOW-N) |
| BOOK-03 | tts_cleanliness 0.9008 | 0.9147 (noise_free 0.944 -> 0.972, sentence 0.857) | 3 -> 3 |
| BOOK-01 | clean_flow 0.9359 | 0.9567 (continuity 0.917 -> 0.958) | 4 -> 5 |
| BOOK-02 | clean_word_rate 0.9767, cap | 0.9820, unjoined_soft 0, no cap | 4 -> 5 |
| MAN-01 | step_accuracy 0.9714 | 1.000 | 4 -> 5 |
| MAN-04 | boundary_accuracy 0.8333 | 0.8333 | 4 -> 4 |
| NEWS-04 | block_f1 0.0667 | 0.0663 | 1 -> 1 |
Shared-function regression checks (layout/reflow/docx/split users): NEWS-03 0.7206 (4), RES-02 0.8074 (4), BOOK-04 0.9462 (5), RES-03 0.4 (2): all unchanged.
A first version of the confidence-0 rescue in `usableWords` (any dictionary word) cost NEWS-03 0.7206 -> 0.6784 (score 4 -> 3) and NEWS-04 slightly; it was caught by re-running the layout users and narrowed to words with an inner apostrophe (what Tesseract actually mis-scores).
Tests added are mostly regression tests; three of them (short misread box, footnote beside a footnote, run-in heading) do not fail when the fix is switched off in isolation because other code paths already cover the synthetic case; the real evidence for those fixes is the before/after of the harness items above.

## BOOK-06 bisect (regressed 3 -> 2, F1 0.667 -> 0.545)

`git bisect run` between 2843a0d (good) and f6a6f62 (bad), test = BOOK-06 harness run, good when F1 > 0.6:
first bad commit **4452eaa** ("clean: ... native-dpi render ..."). The part that matters is `src/engine/platform/render.ts`:
`ceilPx(v) = ceil(v - 0.01)` stops rendering a page one pixel wider than a 1:1 scan. That moved the OCR input of every scanned
page by one pixel row/column. Confirmed by putting `Math.ceil(v)` back for one run: the cover of the Henry Wilson programme is
read with its big title ("GRADUATION ... SCHOOL, NATICK,") again.
Cause in one line: `bookmarks` read scans with the plain column OCR (one tesseract pass, psm 3). On a cover with a wide ornamental
border that pass is a coin flip (11 words read, the 20 pt title missing), so a 1 px change flipped one of six items.
The fix is not to undo the imaging change (it is right for RES/clean goals) but to stop depending on one lucky pass.

## What was done (bookmarks)

| # | Change | Evidence | Effect |
|---|--------|----------|--------|
| 1 | `bookmarks` reads scans with the full pipeline (`ocrPageFull`: column pass + display/headline pass) via `readStructure({platform})`; opt-in (`loadStructure(..., {fullOcr})`) so split/docx/index keep the 1 s/page path (full pipeline is 3-5x slower: MAN-04 went 1.1 -> 6.2 s/page with no gain). | "PROGRAMME." read at 96 instead of "PROG RAMME." ; stamp false positive "STATE PLANT BOARD" gone | F1 0.545 -> 0.50 alone (the title line still missing) |
| 2 | Sparse sweep gated on *confident* words (`readScanPage`): the pipeline's own gate counts every word including ornament noise (125 words on a page with 13 real ones), so the sweep never ran on the cover. | page 2: 13 confident words, sweep adds GRADUATION (96) | title line readable |
| 3 | `buildLines`: the "typical" height used to reject oversize words was the median of *all* words, i.e. of the noise specks, so a 20 pt title counted as 4x too big and was dropped. Now median of words with conf >= 60. | GRADUATION line was in the words, not in the lines | title line survives |
| 4 | `stackHeadingLines`: junk lines (conf < 60, <= 3 words) between the lines of a stacked cover title neither join nor break it. | "Gu" / "Fue" sat between GRADUATION / HENRY WILSON SCHOOL, / NATICK, | one heading "GRADUATION HENRY WILSON SCHOOL, NATICK," |
| 5 | `reconcileRepeatedDisplay`: a low-confidence all-caps display line takes the text of a confidently read all-caps line elsewhere in the document when letter-bigram similarity >= 0.55, same size class (+-50%) and length (+-3). Applied after furniture detection (identical lines on several pages would otherwise be treated as a running head). `trimNoise` now recomputes size/height. | page 3 "PROGRATTIE." (ornate M) vs page 4 "PROGRAMME." | p3 PROGRAMME found |
| 6 | `finish`: a centred display line ending in a comma, directly above a scored heading and larger than it, continues it ("United States Department of Agriculture," / "BUREAU OF ENTOMOLOGY."). | GT has one two-line masthead heading | masthead matched |

BOOK-06: bookmark_f1 0.545 (score 2) -> **1.000 (score 5)**, precision 1.0, recall 1.0, n = 6 (INDICATIVE, LOW-N).
Look-too-good comb: n = 6 and two source files; rules 4-6 were found on exactly these two files. They are general mechanisms with unit
tests on generated fixtures, but the measured 5 is one item away from a 4; treat it as "4-5". The nesting levels in the output are
poor on the programme (levels 2,1,2,3 on pages 2-5) because levels come from size classes and OCR heights of ornate letters differ per
page; levels are not scored.

## MAN-04 (4, boundary_accuracy 0.833)

All 20 misses of 24 are accounted for: 4 GT sections are numbered run-in side headings ("5. The operations section.-- This branch ...")
sharing a page with another section. Added `runInHeading` (detected as level-2 headings, so they are in the TOC / bookmarks), but `split`
only starts a section at level 1 unless the split is "too coarse", and the staff manual is not coarse (13 level-1 sections in 32 pages), so no new
split boundary appears. Making `split` cut at level 2 by default would give a file per paragraph in other books; `--level 2` does it on request.
Product decision for Donaven: default split depth. Score unchanged: 4.

## BOOK-03 (3), BOOK-01 (4), BOOK-02 (4)

BOOK-03 tts_cleanliness 0.9008 -> see table at the end. `isStrayMarks` (tts): a paragraph/heading of at most four tokens with a stray number and no other real word ("J! 4 erst.", "Vrs 0.") is not read; "Chapter 4", "Oh, no!" stay.
noise_free 0.944 -> 0.972. Remaining sentence_integrity misses (4 of 28) are OCR: `s` read as `8` ("single 8;"), the printed long dashes after "forget"
are not read at all, a drop-cap "Mem'ries" read as "ove:" and "with" as "igh". The noise item "1" (stanza number) is a harness problem, see below.

BOOK-02: three layout bugs found by reading the output beside the page image of the one file that still had unjoined soft hyphens
(a two-page spread scan of 5 pt type, "dig-/nified", "un-/conscious", "dis-/proves", "con-/fusion", "dis-/honesty"):
1. rules: at 100 dpi a line of 5 pt type blurs into a long thin dark run and was reported as a "rule" (253 rules on one page); rules were used as block
   separators, so every line became its own block. `dropTextRules`: rules shorter than 5 type heights, or whose length is mostly covered by word centres, are dropped.
2. `sameRow` used the smaller box height: a misread word with a 1.9 pt box overlapped the line above by 1.5 pt and was joined to it ("most cordial feeling while toward indulging").
   `sameRowWords` also requires baselines (OCR words) to agree within 0.6 box heights.
3. two-page spreads (landscape page, empty band of >= 7 % of the width in the middle, text on both sides) are laid out as two pages, left first.
4. `dropMarkAfterHyphen`: OCR read "con-" as "con-~"; the speck stopped the de-hyphenation.
5. `usableWords`: Tesseract reports confidence 0 for some clean words ("driver's"); a dictionary word of real size is no longer dropped
   (this was the MAN-01 failure: "(2) Driver, seated in the driver's seat." came out "seated in the seat.").
6. footnote notes set side by side on one row: the right-hand note ("2 S. John iii. 20.") had no marker and no x-overlap with the left one and was read as the tail
   of the paragraph above ("... The Christian S. John iii. 20.") - this broke a BOOK-01 continuity item.

## BOOK-01 evidence of a ground-truth problem

header_removal 0.955: the two leftovers are `POISE, POSITION and GESTURE DEFINED` and `POSITION of the BODY`, GT pages 17-23 / 31-35. Both are
also the *printed chapter/section title* on the first page of the section (pages 16 and 29, which the harness reads because they are footer pages of the same item list),
and a real heading must stay in the text. The metric counts one occurrence too many (expected = number of GT header pages, found = 1 real title).
Continuity item on page 37 ("... be led to seek" + "the Scylla and Charybdis ...") skips "it by unhallowed means--by steering between"; our text has the full printed sentence.

## NEWS-04 (1): layout versus reading, measured

Input: the one newspaper page (GT 100 blocks: body 44, headline 42, ad 6, header 5, table 2, masthead 1); our output 221 blocks (body 158, headline 57, ad 4, masthead 1).
- class-agnostic box F1 at IoU 0.5: 22 of 100 GT blocks matched (F1 0.137); at IoU 0.3: 44 (F1 0.274). The label-aware macro F1 is 0.066.
- of the 22 geometric matches, 20 are body/body, 1 ad/ad, 1 header typed body: labels are right when the box is right.
- "oracle merge" (union of *any* of our pieces whose centre lies inside the GT box, i.e. perfect grouping): IoU >= 0.5 for ad 4/6, table 2/2, body 25/44, header 1/5, headline 7/42, masthead 0/1;
  23 of 100 GT blocks have no piece of ours with a centre inside at all (text not read).
- So: grouping (layout) could move body from 20 to about 25 and tables/ads a little; the headlines (42 of 100 blocks, one of six equally weighted labels) are limited by reading:
  headline text is 10 pt type that OCR returns as fragments of 4-5 words with boxes covering about a quarter of the headline.
  Best-case layout-only macro F1 with the same OCR boxes is about 0.3 (score 2), not 0.5+. Not improved this round.

## Harness / ground-truth observations (not worked around)

- BOOK-03 noise items `1`..`4` (stanza numbers): `contains_exact('1', text)` is a substring test over the whole normalised text, so any "1" (e.g. the poem's own dateline "1880") fails it; item `1` can never pass without deleting real text.
- BOOK-01: see above (title of the first page of a section counted as an unremoved header).
- BOOK-06 is n = 6; one item moves a band.

## Round questions

- Why was the fix needed? A one-pixel change in an unrelated imaging commit flipped BOOK-06 because the structure reader depended on a single OCR pass that is a coin flip on ornamental covers; and BOOK-02/01/MAN-01 each lost one item to a small layout defect (text-like "rules", a short misread box joining two lines, a confidence-0 word dropped, a spread read as one page, a footnote beside a footnote).
- Why could it not have been right the first time? The defects only show on 5-6 pt type, two-page scans and ornate covers, and the metric hides them; the round 2/3 tuning was done on the page images the then-current OCR happened to read. Bisecting needs the harness run per commit (25 s for BOOK-06) which was not done when the score dropped in round 3.
- What makes the next attempt a large step better? (1) Dump the words of the failing page and compare with the page image first (a 20-line tsx script reading `--cache` JSON, shown in this log) - every fix above took minutes once that was done. (2) Gate expensive OCR passes on confident-word counts, never on all words. (3) Treat any goal with n < 20 as +-1 band and look at the item list before tuning. (4) The remaining caps are OCR (`8` for `s`, dropped dashes, headline fragments on news type) and two harness items; the next real step is the OCR group's.


## Review round (Fable): fixes after the first report

1. `reconcileRepeatedDisplay` hardened. Similarity is now edit-distance based (1 - distance / longer length) with the named constant
   `REPEATED_DISPLAY_MIN_SIMILARITY = 0.7` (at most 30 % of letters differ); the old bigram floor 0.55 and the length-difference allowance are gone.
   How 0.7 was chosen: the only known positive (an ornate letter read as three, "PROGRATTIE" for "PROGRAMME") has distance 3 of 10 = exactly 0.70, so
   0.7 is the highest floor that keeps it; that is a single-case choice and is **fragile** (any lower-quality read of that heading drops it). The held-out
   check on other books should move this constant; do not lower it without that evidence. Guards: no swap when either text has a digit or a roman-numeral token
   (references with numerals are not even collected), so "CHAPTER VII" can never become "CHAPTER VIII" or the reverse. (Digit-only differences cannot be swapped by
   construction anyway: the comparison key is letters only, so "SECTION 17" and "SECTION 18" are identical keys; that digit test was deleted because it passed without the guard.)
2. The two-page-spread code in `layoutPage` was removed: re-running the spread page with and without it changes only a few words; the BOOK-02 gain came from the
   text-like-rules, row-join and hyphen fixes. Removing it takes away an untested heuristic.
3. Regression tests, each checked by switching its fix off (fails-without-fix):
   - headings: stacked title across specks: yes; centred comma continuation: yes; run-in numbered heading (new generic test): yes;
     repeated display swap (positive): yes; numbered series CHAPTER/APPENDIX roman (must not rewrite): yes (fails with the numeral guard off);
     different heading sharing a word (must not rewrite): yes (fails with the floor set to 0).
   - layout: short misread box (rewritten at segment level, generic words): yes; usableWords apostrophe word at confidence 0: yes; dropTextRules: yes.
   - reflow/tts: dropMarkAfterHyphen/merge: yes; stray marks (generic string): yes.
   - Deleted: spread test and single-wide-page control (feature removed), footnote-beside-footnote test (passed without the fix, because another path already typed the
     synthetic block a note; the fix is evidenced by the real BOOK-01 continuity item 0.917 -> 0.958), the digit-series test (see 1).
   - Fixtures now use generic strings; corpus names appear only in comments of this file.

Merged integration branch again; BOOK-06 on the full enlarged key (n=29, two held-out books included): F1 0.686, precision 0.585, score 3. Tuning files only (original two, n=6): 1.000. Held-out pages and outputs were not inspected.

## Round 4d: gates and precision (after the held-out review)

- `stackAcrossJunk` and `reconcileRepeated` are now options of `heuristicHeadingSource` and default to OFF (CLI: `bookmarks --stack-cover`, `--reconcile-repeated`). Gates when on: stacking skips junk only on sparse pages (<= 12 confident lines) and only joins capital/title-case lines that do not end in a hyphen or start in lower case; reconcile only touches display-size lines (>= 1.3 x body, target and reference) whose own text holds no dictionary word; floor stays 0.7. Each gate has a unit test that fails with the gate switched off (checked one by one: default-off, sparse, line-ok, display, dictionary, numeral, floor).
- Because the two rules are off, the BOOK-06 tuning-file matches that depended on them (cover title, PROGRAMME on page 3) are gone: BOOK-06 on n=29 is F1 0.647 (precision 0.564, recall 0.759) against 0.686 (0.585 / 0.828) before.
- Precision rules (default on, general): imprint/publisher/notice vocabulary (`NOT_HEADING`: copyright, printed by, publisher/press + city, Washington D.C., date due, university libraries, "historic, archive document", scanner-target phrases, N cents), caption lines (Figure/Plate/..., "-Number 27", short line ending in a dash), contents entries (leader dots; a text line with a number-only segment on its row when >= 3 rows of the page are like that), 1-2 word fragments of words <= 3 letters, a top-edge line with a page number on its row (running head), and a title that tops >= 3 pages at the same height (toc.ts; the old rule needed 4+ pages in short books and 6 in long ones). `fallbackTitle` skips notices and lower-case scan fragments.
- Held-out-file effect (21 files = the 19 of NOTES-WPH + the two tuning files; bookmarks written, same OCR cache for both runs; judgement = the checker's per-file list in NOTES-WPH, plus the page images of hawncourse pp. 53, 85, 91 which I looked at): 248 bookmarks on the 19 files before (my run; the checker had 243) -> 218 after. All 30 removed bookmarks are in the checker's wrong categories (Historic/archive notices x6, imprints and printer lines, copyright, DATE DUE, library stamps, scanner-target lines x3, running heads x7 in hawncourse, fragments AND/Her/BOSTON/OR, A/D FI, "Advance Copy"); 2 wrong ones appeared (a leftover "EXISTING" fragment, "Cans. Turban"). No bookmark the checker lists as right was removed. Assuming the checker's 135 right bookmarks stay: precision 135/248 = 0.54 -> 135/218 = 0.62; recall unchanged (no right bookmark lost; absolute recall is not known, the checker gave no count of missed headings).
- Files I looked at closely during development: the 19 files' bookmark titles (all), page images for hawncourse (3 pages). No page of the two answer-key books was opened.
- Not done: letterheads, one-word headings in non-keyword style (STORY, SERVICE, Fowl, REVISED), table rows, body-paragraph headings remain; they need a body-vs-heading model, not another list.
- LEADER_ENTRY (dots plus page number inside the text) has no test of its own: the OCR line builder drops dot-only tokens, so the contents-row rule is what fires in practice.

## Boilerplate cleanup (Fable)

All phrase matching now lives in `src/engine/outline/boilerplate.ts` (one list, each entry with where it appears beyond this corpus). Method: every entry, and every alternative inside an entry, was removed one at a time and the headings of the 19 held-out files plus the two tuning files re-built from the OCR cache (`useBoilerplate` hook, ablation script in the log of this round); an entry stays only if removal changes the result.
- Before (phrases in `NOT_HEADING`, about 24 alternatives): copyright, all rights reserved, printed in/by/at, published by, Government Printing Office, digitized/digitised, internet archive, archive.org, date due, university libraries, historic archive(d), archived document, advance copy, master negative, bibliographic irregularities, intentional second exposure, do not assume content, N cents, publisher/press/printer + city (both orders), city + D.C.; plus caption words (Fig, Plate, Illustration, Photo, View of), "-Number N", dash lead-in, leader dots.
- Deleted (removal changes nothing on the 19 files): all rights reserved, printed in/by/at, published by, digitized/digitised/internet archive/archive.org, city + D.C., archived document, master negative, the caption words, "-Number N", the leader-dot regex.
- Survive (removal changes the result): copyright (1 bookmark), printer + city (2), N cents (1), Government Printing Office (2), advance copy (1), date due (1), university libraries (1), historic archive (4), do not assume content (1), bibliographic irregularities (1), intentional second exposure (1). They stay as the backup signal because a notice has no size or position that separates it from a heading: they sit at body size on the first or last page.
- Structural attempt that failed: "on the first/last page a heading must be larger than body text" removed a real title (body-size title on a circular's first page) and was dropped. Structural signals that do carry decisions and stay: a number on the row at the top edge (running head), a title repeated at the same height on 3+ pages, rows ending in numbers (contents), a caption lead-in ending in a dash, short fragments of tiny words.
- Result on the 19 files: 218 bookmarks (same as before the cleanup), same removed set; precision stays about 0.62 on the checker's list (135 right of 218).
