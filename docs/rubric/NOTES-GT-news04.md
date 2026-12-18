# NOTES-GT-news04: extra NEWS-04 block ground truth (6 pages, 5 files)

Made by the ground-truth agent `gt-news04` (not a builder; never touched `src/` or `cli/`). Branch `wp/gt-news04`, from `ce376fd`. Date 2026-12-17.

## Why
`TC-NEWS-04.json` held 100 blocks on one page (Portsmouth 1894-06-16 p1), the same page a builder tuned its segmenter on, so the score proved nothing. The reviewer ruled that block ground truth for about 6 newspaper pages the builder never tuned on joins the official key. The original file entry is untouched (the diff is additions only; re-serialising the old file reproduces it byte for byte). The five new entries are appended to `files[]`, each with its own `made_by`, `date` and `method` (the top-level fields still describe the first entry).

## Pages chosen
Excluded as asked: Portsmouth 1894-06-16 p2 and Portsmouth 1895-05-15 p1 (the builder looked at them by eye), plus p1 of 1894-06-16 (already in the key).

| # | File | Page | Kind | Size (pt) | Blocks | Labels |
| --- | --- | --- | --- | --- | --- | --- |
| A | portsmouth-daily-times-1894-06-16 | 3 | inner: 8 text columns, one table, ads on 2/3 of the page | 1225 x 1419 | 36 | ad 21, body 9, headline 5, table 1 |
| B | portsmouth-daily-times-1895-06-12 | 1 | front: masthead, 5 headers, huge 3-column clothing ad, short wire items | 1493 x 2039 | 82 | headline 34, body 34, ad 7, header 5, masthead 1, callout 1 |
| C | oakland-tribune-1898-11-25 | 1 | front: 5 columns, 2-column wide headline, sub-column splits | 1087 x 1441 | 44 | body 18, headline 17, ad 4, header 3, masthead 1, callout 1 |
| D | oakland-tribune-1898-11-25 | 4 | inner: one full-width sale ad (price lists) beside a news block, ad strip below | 1087 x 1441 | 26 | body 12, ad 5, headline 5, header 3, pageNumber 1 |
| E | oakland-tribune-1900-11-30 | 2 | inner: 27 ads, lodge news, town columns, hotel list | 1075 x 1505 | 58 | ad 27, body 15, headline 12, header 3, pageNumber 1 |
| F | hawaiian-gazette-1896-04-14 | 1 | front: business-card ads, picture + caption, long Senate debate | 1034 x 1535 | 64 | ad 30, body 15, headline 11, header 4, masthead/other/figure/caption 1 each |

Total 310 new blocks (original 100). Spread: 2 Portsmouth, 3 Oakland (two different issues), 1 Hawaiian Gazette; 3 front pages and 3 inner pages with ads/tables. Pages with big black scan damage (Oakland 1900 p5 and p7, and parts of p3/p4) were avoided; p2 only has a small mark at the edge.

## Schema (matches the first entry)
Per item: `id` (`NEWS-04-<slug>-NNN`, unique across the file), `page` (1-based page of that PDF), `box` `[x0, y0, x1, y1]` in PDF points of that page, origin top-left, y down (a 72 DPI render is 1 px = 1 pt; page sizes differ per page and every box is inside its page), `label` from the schema enum, optional `note`. Labels used: masthead, headline, body, ad, table, figure, caption, header, pageNumber, callout, other. The case folds `pagenumber`/`headline` aliases itself. "page" in the file entry is a page of the PDF; the case renders the first 2 distinct ground-truth pages of each entry as an image-only copy, so one entry per file with up to 2 pages is scored in full (Oakland 1898 carries pages 1 and 4, which is exactly 2).

## Method
1. Rendered each page at 72 DPI (pdfium) with a labelled point grid; read zoomed crops (1.1 to 3x) to decide what each region is. The text layer, OCR and PDFManager output were never used (the answer key must not come from the thing it scores).
2. Labels and block boundaries decided by reading, one article/ad at a time. Decks and sub-decks belong to the headline box of their story (as in the first key); a datelined body is one `body` box per column stretch; ads are boxed whole including their illustration and signature; business cards and small ads are one `ad` each.
3. Accuracy of vertical edges: eyeballed grid reads drifted by up to 30 pt on dense columns, so text-block tops and bottoms were snapped to a horizontal ink projection of each column strip (white gaps of 4.5 pt or more separate lines/blocks; rules and ornaments were told apart by eye). Ads, tables and figures were placed by eye and checked on overlays. Stated accuracy about 5 to 10 pt; not second-read.
4. Overlay pictures (one per page, boxes coloured by label) were checked and corrected: `/dev/shm/gt-news04-shots/news04-{A..F}.png` (A = Portsmouth 1894 p3, B = Portsmouth 1895-06-12 p1, C = Oakland 1898 p1, D = Oakland 1898 p4, E = Oakland 1900 p2, F = Hawaiian 1896 p1). They are in `/dev/shm` only and are not committed; they vanish on reboot.

## Rules used for ambiguous cases (so the next reader can match them)
- A column is boxed per printed column, not per story, when a story only wraps from one column into the next (each column stretch is one `body`).
- Inline bold sub-heads inside a long body (small-caps item titles, "Calanthe Temple.", subheads of the Cuba article, military-ball items, town names in Oakland 1900) are NOT cut out: the body is one box. Where a sub-head is a separate story with its own datelined paragraph and a clear gap above (wire items on Portsmouth 1895 p1, Hawaiian 1896 p1 "President Harrison's Marriage.") it is a `headline` plus its own `body`.
- Headline = main line(s) + decks + kicker lines under one box, as the first key did.
- Running header lines ("FRIDAY EVENING," / paper name / date) are `header`, the folio is `pageNumber`; the printed price/date strip of a masthead is `header` too.
- Boxed weather forecast (Oakland 1898 p1, Portsmouth 1895 p1 "Weather Prophet") = `callout`; the Gazette publication-info block (editor, rates, manager) = `other`.
- Railway timetables and railway promotional notices (Portsmouth 1894 p3, C&O, B&O, P&V, N&W; "Home-seekers' excursions") are `ad`. The B&O Mountain Lake Park write-up and the excursions notice sit between news and are labelled `ad` (uncertain, see below).
- Small professional cards (Hawaiian 1896 col 1, Oakland 1898 p4 Dr. Walker) are one `ad` each.

## Uncertain calls (a different reader could split or label them differently)
- Portsmouth 1894 p3: col 4 "Mountain Lake Park" and "Home-seekers' Excursions South" read as `ad` (railway promotion that looks like news); "EXPORT NOTES." and "PERSONALS." boxed as headline + body. Col 2 Chamberlain "Cough Remedy" testimonial boxed as one `ad` between two news stretches. The "Don't Like It, Eh?" Coverston ad includes the Ed. White coupon box.
- Portsmouth 1895 p1: the big Heer Bros "Forced to Sell!" ad is ONE box (like the first key's Heer Bros box), though it has three printed sub-columns. The Fair ad column is one box. The Weather Prophet box is `callout`.
- Oakland 1898 p1: the wide body under "More Money" (about 300 pt wide, 450 pt tall) has six inline small-caps sub-heads and is boxed as one body. "Brandes Breaks Down" headline stack spans column 4 and the left half of column 5 as one box (the deck is split across the two). Col 5 has two sub-columns below y=700 which the key follows.
- Oakland 1898 p4: the Postum coffee piece (cartoon "A Galloping Angel" plus advertorial text) is one `ad`; the Abrahamson page is one `ad` (it holds several price panels). The "Points on Scientific Cooking" body is two boxes (two printed sub-columns).
- Oakland 1900 p2: the lodge-news columns hold many small centred sub-heads; they are kept inside three big `body` boxes. Small centre-column items between y=560 and y=800 (Winslow syrup, Fontaine, extension tables, Cutter's Place, liver pills, carpets and liquors) are tiny `ad` boxes with 5 to 15 pt edge error; take them as the least reliable boxes of the key. The Borden ad overlaps column 3 by about 30 pt (it really does). The M. Bock ad is boxed together with the "The Set of it" panel above it.
- Hawaiian 1896 p1: the card column is separated into 22 `ad` boxes at the ruled gaps; two adjacent cards whose rule is faint (Hyman Bros twice, Lewers & Cooke with its name line) could be merged by another reader. Business-card heading "BUSINESS CARDS." is `header`. The three short local items under the cards at the foot of column 1 are `body`.

## Does the case need a change?
No for scoring all new entries. `tc_news_04.run` loops `for f in R.gt_files(ctx, "blocks")` over every entry of `files[]`, so the five new entries are picked up with no code change; the first entry and the new Portsmouth 1894 p3 entry use the same filename, which the case handles (output tag is filename[:20] plus a hash of the name, and `unique_stem` appends a counter on the second use; read from the code, the full harness was not run end to end here because the CLI under test is not part of this task). Pooling: true/false positive counts per label are summed over all entries and pages and one F1 per label is averaged (macro). Label totals now (all 410 blocks): body 147, headline 126, ad 100, header 23, masthead 4, table 3, callout 2, pageNumber 2, figure 1, caption 1, other 1. `ad`, `body`, `headline` rest on 100+ boxes each.
Two things the harness agent may want (not made here):
1. Macro over labels: labels with 1 to 4 ground-truth boxes (`table` 3, `masthead` 4, `callout` 2, `pageNumber` 2, `figure` 1, `caption` 1, `other` 1) swing the macro F1 as much as `body` does. If the macro should weight real content, consider a minimum support (for example only labels with at least 5 boxes) or a weighted mean. Reviewer decision.
2. The case reads only the first two pages of each entry, which is fine here.

## Checks run
- JSON parses; `validate_file` (schema + corpus sha256) returns no problems for `TC-NEWS-04.json`; all 410 ids unique; every box lies inside its page.
- `~/Desktop/pdfmanager-eval-venv/bin/python -m pytest -q eval`: 194 pass, 5 fail. The 5 failures are all `eval/tests/test_redact_images.py` and also fail on the unchanged base commit `ce376fd` (the OCR probe cannot load its node module in this fresh worktree: no `node_modules` symlink). Not caused by this change.
- Note: `python eval/harness/validate_gt.py` (all files) crashes on another file's shape (`'str' object has no attribute 'get'`, a `files` list of strings); untouched, unrelated to NEWS-04.

## What this taught (for the next ground-truth round)
- Hand-read grid coordinates drift on dense newspaper pages (up to 30 pt over a 1400 pt page). A projection profile of each column strip, with the labels still assigned by eye, gives exact edges and cost less than the first attempt's re-reads. Start with that.
- Dense classified pages with black scan damage (Oakland 1900 p5 and p7) are poor key material; pick pages with clean columns first.

## Second read

Done 2026-12-17 by `gt2-news04` (Claude Sonnet 5.5, an independent reader: not the builder of the product, not the first ground-truth agent). Scope: the 310 blocks on the 6 new pages. The original Portsmouth 1894-06-16 page 1 entry (100 blocks) was not touched (checked: entry 0 is identical to the previous commit).

### Method
1. Re-rendered each page (pypdfium2, 72 DPI, 1 px = 1 pt) and drew every block with id and label colour. Read zoomed crops (3x to 6x) of each headline-to-body junction, every small-ad stack and every card column. Text layer, OCR and PDFManager output were not used.
2. Mechanical aids to find suspects, always confirmed by eye before changing anything: ink margin inside each box (box too big), ink outside all boxes (box too small or missing block), first-line shape of each body box (headline left inside a body), column ink profiles (column edges), and a montage of every single-line headline with its neighbours.
3. Per block: AGREE, or FLAG (wrong label, edge off by more than about 15 pt or cutting through text, two blocks that should be one or one that should be two, missing block). Flagged blocks were fixed; nothing was dropped. Where a call is a matter of taste (see "Kept as the first reader had them") I left it.
4. Honest limit: every box was looked at in an overlay, but the long body columns and big display headlines were judged at overlay size (about 1.4x), not zoomed line by line. Stated accuracy after this pass is still about 5 to 10 pt. Pictures after the fixes: `/dev/shm/gt2-news04-shots/news04-2nd-{A..F}.png` (A = Portsmouth 1894 p3, B = Portsmouth 1895-06-12 p1, C = Oakland 1898 p1, D = Oakland 1898 p4, E = Oakland 1900 p2, F = Hawaiian 1896 p1); `/dev/shm` only, not committed.

### Counts per page (blocks the first reader made: agreed / fixed / dropped / added)
| Page | Blocks before | Agreed | Fixed | Dropped | Added | Blocks after |
| --- | --- | --- | --- | --- | --- | --- |
| A Portsmouth 1894-06-16 p3 | 36 | 25 | 11 | 0 | 0 | 36 |
| B Portsmouth 1895-06-12 p1 | 82 | 59 | 23 | 0 | 0 | 82 |
| C Oakland 1898-11-25 p1 | 44 | 38 | 6 | 0 | 0 | 44 |
| D Oakland 1898-11-25 p4 | 26 | 23 | 3 | 0 | 0 | 26 |
| E Oakland 1900-11-30 p2 | 58 | 28 | 30 | 0 | 1 | 59 |
| F Hawaiian Gazette 1896-04-14 p1 | 64 | 41 | 23 | 0 | 0 | 64 |
| Total | 310 | 214 | 96 | 0 | 1 | 311 |

No label was changed (every disagreement was about a box edge or a split, not about what a region is). Of the 96 fixes, 53 are substantive (box on the wrong text, cut through text, or two things in one box) and 43 only tighten the width of a centred single-line headline, an ad or a masthead whose box was more than 15 pt wider or narrower than its ink.

### Changes, one line per change (old box to new box, in pt)
Page A (11 fixed)
- 008 headline, 009 body, 011 body: x0 342 to 328. Column 3 text starts at x 327 to 333; the old edge cut about 15 pt off every line. 009 also y1 386 to 378.
- 010 table: 342,390 to 328,380 (first table row is at y 383 and the rows hang left of the column text).
- 031 ad (C&O railroad): y1 215 to 257; its signature lines run to y 257 (box was 40 pt short).
- 016 body: y1 790 to 811 (it also holds the last Export Notes lines).
- 017 headline: was on the last Export Notes lines; now the PERSONALS head, 517,819 to 572,831.
- 018 body: y0 808 to 834 (starts below the PERSONALS head).
- 015, 006 headlines and 030 ad: tightened width or bottom (ink 32/34, 22 and 16 pt inside the box).

Page B (23 fixed)
- 076 body: y1 1648 to 1659 (lost its last line, "visit.").
- 077 headline "Had Two Finger Mashed.": box sat on the body tail; moved to 769,1663 to 874,1673. 078 body y0 1662 to 1676.
- 066 body: y1 1777 to 1787 (lost "when he returns home."). 067 headline "A New Store.": moved to 1339,1793 to 1391,1801. 068 body y0 1792 to 1804.
- 002 masthead and 16 single-line centred headlines (021, 023, 029, 033, 039, 041, 043, 045, 047, 055, 061, 063, 065, 071, 075, 081): width tightened to the ink (the old boxes were full column width, 20 to 56 pt of white on each side).

Page C (6 fixed)
- 025 body y1 1306 to 1284, 026 headline 477,1312 to 480,1288 (box 20 pt low; "New Judge for Pennsylvania." was inside the body), 027 body y0 1330 to 1301 (it had lost its dateline lines).
- 029 body y1 826 to 802 and 030 headline y0 834 to 806: the first line of the headline FRENCH LAWS was inside the body box.
- 040 headline "Jury Disagreed.": tightened width.

Page D (3 fixed)
- 025 ad (Girard's Tamales) y1 1342 to 1354 and 026 ad (Pioneer Bakery) y0 1345 to 1358: the line "Twelfth street; telephone" was cut by both.
- 023 headline "Red Cross Meeting.": tightened width.

Page E (30 fixed, 1 added)
- Town headings were one body line too low, so each box held body text and the heading sat in the body box: Haywards 016/017/018 (017 now 453,568 to 592,584) and Elmhurst 020/021/022 (021 now y 980 to 996, 022 y0 1004).
- 010 Hotel Arrivals headline y1 950 to 958 (cut through the letters), 011 body y0 955 to 960.
- Centre column news squibs: 034 headline y1 426 to 415 (held the first body line), 035 body 427,480 to 417,460, 036 headline "Ellis Case Continued." 480,490 to 464,478, 037 body 491,520 to 479,521.
- Centre column small ads: 042 y1 684 to 676, 043 678 to 709 (Cutter's Place heading was cut), 044 y0 713 to 711, 047 y1 1428 to 1463 (address line and border were outside the box).
- 045 split into two ads: 045 Carpets and Oilcloths 597,742 to 735,766 and new 059 Holiday Liquors 597,768 to 735,806 (two printed ads with a rule between; one box could not match either).
- Width tightened (ads end about 30 pt before the old right edge, thin italic and scan noise beyond): ads 028, 029, 030, 031, 032, 048, 049, 053, 055, 058; headers/headlines 001, 023, 038.

Page F (23 fixed)
- 001 masthead: x0 112 to 86 (the big H starts at x 87), x1 930 to 948.
- Business-card column, boxes shifted against the printed rules: 009 Kinney 437 to 472, 010 Dickey 475 to 507 (its name line was in 009), 011 Little 509 to 567 (its name was in 010), 020 Waterhouse y1 917 to 925, 021 Lewers & Cooke 928 to 977 (includes the Importers lines), 022 Iron Works 980 to 1014, 023 Hoffschlaeger 1016 to 1055. Edges now sit on the ruled gaps.
- Ad column: 034 Allen & Robinson y1 479 to 463, 035 Consolidated Soda Works 466 to 541, 036 Derby dentist 544 to 620 (the "A. J. DERBY" line was in 035), 037 saddlery y0 610 to 623 (it held the "Hours, 9 to 4." line).
- 042 headline y1 723 to 712 and 043 body y0 726 to 713 (the first body line "NEW YORK, April 3" was inside the headline box).
- 054 body y1 1339 to 1360, 055 headline "SITUATION STILL SERIOUS" 1343,1382 to 1371,1403, 056 body y0 1385 to 1405 (the headline sat on the tail of the Harrison story).
- 004, 044, 051, 058, 060, 063: width tightened.

### What the first reader got right
Labels held up: not one label changed. Whole-region calls (which part is an ad, a table, a figure, a masthead, a callout) matched my reading everywhere. Column structure and ad outlines were good to within a few points on pages A to D except where listed. 214 of 310 blocks (69 percent) needed no change at all.

### Main kinds of disagreement
1. Headline and body boxes off by one line (about half of the substantive fixes): the headline box sat on the last or first body line and the true headline text was inside the neighbouring body box (B 077 and 067, C 026 and 030, E Haywards, Elmhurst, Ellis, F 042 and 055). The first reader's white-gap snapping split in the wrong gap where heads sit close to body text.
2. Small ads and cards stacked in a column were shifted by one line against their rules (F cards 009 to 011 and 020 to 023, F 034 to 037, E 042 to 045, D 025 and 026).
3. Wrong column edge: Portsmouth 1894 p3 column 3 began 14 pt too far right.
4. Display items too small or too large: F masthead 25 pt too narrow on the left, A 031 and E 047 ads 40 pt too short, wide boxes round centred one-line headlines.

### Kept as the first reader had them (taste calls I saw and did not change)
- Portsmouth 1895 p1 Heer Bros "Forced to Sell!" is one ad box although it has three printed sub-columns (same call as the original key's Heer Bros box). A reader who cuts it per sub-column would add about two blocks.
- Oakland 1898 p1 "Brandes Breaks Down" headline spanning column 4 and half of column 5 as one box; the wide "More Money" body as one box with inline sub-heads.
- Oakland 1900 p2 small centre-column ads and the three lodge-news bodies (many inline sub-heads); Hawaiian 1896 business-card boundaries where the printed rule is faint (Hyman Bros pair, Lewers & Cooke).
- Portsmouth 1894 p3 railway promotion items labelled `ad`; Oakland 1898 p4 Postum cartoon plus advertorial as one `ad`.
- Oakland 1900 p2 ad 005 (J. T. Moran) box ends at the frame (y 582); two rules below it (y 593 to 609) are read as column separators, not part of the ad.

### Checks run after the fixes
- JSON parses; 411 ids unique; every box inside its page; entry 0 (original Portsmouth page 1 key) and the top-level fields byte-identical to the previous commit.
- `validate_file(eval/ground_truth/TC-NEWS-04.json, corpus)` returns no problems.
- Label totals in the five new entries are unchanged except `ad` +1.
