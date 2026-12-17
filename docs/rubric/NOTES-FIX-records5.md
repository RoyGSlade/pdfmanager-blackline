# Fix round 5: record parser for list-style blocks (NEWS-05)

Branch `wp/r5-records`. Numbers are the harness's own (`eval/run.py --goal <ID>`), one run each. Nothing in `eval/` was touched. `eval/ground_truth/TC-NEWS-05.json` was not opened to design or tune anything (an independent agent is re-checking that key); the harness only scored the output afterwards.

## Why

Round 5 news work (NOTES-FIX-news5.md) showed that three of the five NEWS-05 "tables" (vessels in port, arrivals, departures; 53 of 79 rows) are wrapped comma lists, not printed columns ("Am. ship Tillie E. Starbuck, Curtis, / Newcastle, October 23."). The rubric asks for "compact tabular/structured blocks ... into CSV / JSON records". The reviewer's ruling: the missing tool is a record parser, not a column finder.

## What was built

`src/engine/records/` (`index.ts`, `fields.ts`) and `tables --records` (default OFF; `ExtractTablesOptions.records`).

1. Lines per printed column. With `--records` the printed column lattice is found for reading (same detector as `--newspaper-columns`) but it is not given to the ordinary table search unless `--newspaper-columns` is also on, so the other tables on the page are exactly what they were. Without a lattice, `splitColumns` is used.
2. Blocks. A block is the run of lines between all-capitals headings (or a big vertical gap). A date-only heading ("Friday, January 28.") does not break the block: it becomes the `Date` column of the entries under it.
3. Entries. An entry ends at a line that ends with `. ; !`, or at a short line (right edge well inside the block's text width) unless the line ends with a hyphen. A line that starts with a word that starts at least a fifth of the block's lines (a rig or flag abbreviation, "WANTED") also starts a new entry, unless the line above ends with `-` or `,`. Hyphenated line breaks are mended.
4. Fields. Split at commas, with two OCR repairs: an abbreviation tail ("Wash.", "N. Z.", "B. C.") belongs to the field before it; a bare initial or short word followed by a comma ("W, F. Babcock", "Am, bktn,") belongs to the field after it. Opening words that recur across the lists on the page (up to three, short, not stop words) are a `Kind` column ("Am. ship", "Stmr."). A role word that opens most fields in a column ("from", "for") becomes the header (`From`, `For`) and is removed from the cells; otherwise columns are typed `Date`, `Number`, `Name`, or `Field n`.
5. Detector (all must hold; otherwise the block is not touched): at least 5 entries; modal field count >= 3 and average >= 2.7; >= 70 percent of entries within one field of the mode; no entry longer than 6 lines; a repeated entry pattern (>= 50 percent of entries start with a recurring opener word, or have a from/for field, or share one field-type signature in >= 60 percent); typed fields (dates inline or from date headings, or amounts) in >= 50 percent; >= 50 percent of fields start like names. Prose has commas and dates but no repeated opener, no repeated field-type signature and no typed fields in each entry, so it fails several gates at once.
6. Output: ordinary entries in the tables JSON (`records: true`, schema property added, additive) and one CSV per block. Cells keep the printed text (OCR errors included); nothing is dropped except entries with fewer than three letters.

## Measured

NEWS-05 (`row_recovery`, harness run on the same stripped-text input; the harness cannot pass flags, so `docs/rubric/run_flag.py` patches the command table in-process and appends `--records` to the NEWS-05 `tables` command, nothing else changes):

| | row_recovery | cell_match | column_consistency | score |
| --- | --- | --- | --- | --- |
| default (flag off) | 0.0 | 0.006 | 0.051 | 1 |
| `--records` | 0.038 | 0.210 | 0.266 | 1 |

Cell match went from 0.6 percent to 21 percent, rows with 90 percent of cells right from 0 to 3 of 79. Score is still 1 (band for 2 is 0.30). The rest is the OCR (round 4: only 72 percent of the cells are in the OCR words at all, "Curiis" for "Curtis", "ahip" for "ship", "Lahains", "Francieco") and the exact-match rule per cell; plus the column convention (my split of a vessel into Kind | Name, the date column carried from the heading) that I could not and did not fit to the answer key. The two mail-steamer tables (ARRIVE / LEAVE) are leader lists, not comma records; their group labels remain missing.

Regression, default flags, one run each (same as round 4): RES-01 0.9694 (5), MAN-02 0.8611 (4), MISC-02 0.9091 (4), RES-05 0.9125 (5).

Quiet on prose (`records` module run on OCR words of pages never used to build it): 22 inner newspaper pages (pages 2 and 3 of the 11 other Hawaiian Gazette, Oakland Tribune and Portsmouth issues in `corpus-full/newspapers`; 5 of them without a detected lattice, read through `splitColumns`): 0 record tables on every page. Plus the unit test with a comma- and date-heavy prose paragraph. Recall on other pages is not known: none of those pages carries a shipping list. The vessel/arrival/departure lists of the one tuned page parse to 3 tables, 26 + 17 + 13 rows.

## Why it ships OFF

Everything above was fitted on one page (the NEWS-05 page) and one print convention. The independent check that decides the default: run `tables --records` on newspaper pages with shipping, market or classified blocks that were never opened here (there are none in this corpus beyond the tuned page), and have an agent who did not build it read the page images and judge both the blocks found and the field columns. The false-positive check on 22 pages is a quiet-on-prose check only.

## Dead ends and limits

- Splitting entries only at full stops fails on OCR: "ports," "Yark, December 13," lose their period; the short-line rule recovers most, a long first line that ends without punctuation still merges two entries (departures "Stmr Kaena, Mosher for Oahu ports Stor James Makee...").
- A fixed `Am. ship` kind needs the opener vocabulary of the whole page; reading it per block lost "Haw." and "ship" in the smaller arrivals list. Fixed by pooling the accepted blocks of a page.
- Classified notices ("WANTED—A girl, ... Apply at ...") are not supported beyond what the detector accepts: those usually have no repeated field count. Market quotes pass only with a repeated type signature (tested on a generated price list).
- No new dependencies.

## Rounds: what they taught

- **Why was the round needed?** NEWS-05 scored 1 with row recovery 0.0 because the table finder looks for columns and the lists have none; the reviewer asked for a record parser.
- **Why could it not have been right the first time?** The first diagnosis (round 5 news) treated it as a column-finding problem. Dumping the page words per column showed the structure is in punctuation; the detail (OCR commas inside "Am, bktn,", initials split by commas, abbreviations with periods) only showed in the parsed rows.
- **What makes the next attempt a large step better?** (1) The parser and detector exist, with generated-fixture tests; the open item is an independent page-image check of the blocks and column names, then a default-on decision. (2) The ceiling is OCR: a stronger engine on 6 to 7 pt type would lift row recovery with no further parser work. (3) Look for a second newspaper with shipping or market blocks to get a recall number; this corpus has only one.
