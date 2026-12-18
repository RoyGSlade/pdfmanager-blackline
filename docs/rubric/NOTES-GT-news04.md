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
