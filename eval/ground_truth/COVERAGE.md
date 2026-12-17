# Ground-truth coverage (groundtruth-agent, vision transcription, 2026-12-16)

All files made by reading 300 DPI renders (pypdfium2) of corpus-full pages with the image viewer. No hidden text layer, OCR or PDFManager output was used. Boxes/crops are in PDF points, top-left origin, dpi 300. Files validate against eval/harness/ground_truth.schema.json and sha256 of corpus-full (checked with validate_gt.py logic).

## Done (items per file; many are THIN against the SCHEMA.md targets)
| test case | kind | file | items | gap vs target |
|---|---|---|---|---|
| TC-BOOK-01 | running_headers | hawncourseinpub01hawngoog_1921-01-01.pdf | 18 | only hawncourse (PDF pages 14-49, 9 continuations vs 10+ target). henryclews is a microfilm pamphlet with no running heads, not covered |
| TC-BOOK-02 | hyphenation | henrygeorgeecono00fill_0_1914-01-01.pdf | 6 | THIN: 6 soft + 0 true (george), 1 soft + 4 true (headgear) vs 30/10 target; hyphen density is low |
| TC-BOOK-02 | hyphenation | headgearantique00hgoog_1879-01-01.pdf | 5 | THIN: 6 soft + 0 true (george), 1 soft + 4 true (headgear) vs 30/10 target; hyphen density is low |
| TC-BOOK-04 | headings | nationalelectric00ayle_1922-01-01.pdf | 12 | nationalelectric 12 headings (full pamphlet); helper... is a handwritten letter, only letterhead |
| TC-BOOK-04 | headings | helperforfurnacerepairs18820426_1882-04-26.pdf | 1 | nationalelectric 12 headings (full pamphlet); helper... is a handwritten letter, only letterhead |
| TC-FORM-03 | form_lines | irs_f1040s3.pdf | 36 | one form only (irs_f1040s3, both parts, 36 lines) of 5 |
| TC-MAN-03 | codes | CAT11098984033_1956-01-01.pdf | 8 | files are USDA admin instructions with 1-2 text pages, 4-17 codes/file vs 25 target; handwritten ones medium confidence |
| TC-MAN-03 | codes | CAT11098984045_1955-01-01.pdf | 13 | files are USDA admin instructions with 1-2 text pages, 4-17 codes/file vs 25 target; handwritten ones medium confidence |
| TC-MAN-03 | codes | CAT11099675064_1948-01-01.pdf | 17 | files are USDA admin instructions with 1-2 text pages, 4-17 codes/file vs 25 target; handwritten ones medium confidence |
| TC-MAN-03 | codes | CAT11099675082_1950-01-01.pdf | 16 | files are USDA admin instructions with 1-2 text pages, 4-17 codes/file vs 25 target; handwritten ones medium confidence |
| TC-MAN-03 | codes | CAT31368063012_1956-01-01.pdf | 4 | files are USDA admin instructions with 1-2 text pages, 4-17 codes/file vs 25 target; handwritten ones medium confidence |
| TC-MISC-01 | index_entries | catalograreoldv05healgoog_1916-01-01.pdf | 22 | 22 entries (target 25) in violin catalogue only; somenotesoncata00graygoog is an essay (no catalogue entries) so not covered |
| TC-MISC-02 | tables | censusstatistic00maingoog_1883-01-01.pdf | 2 | 2 tables / 30 rows of the Maine 1880 census, page 27 only; one row between crops omitted |
| TC-MISC-03 | index_groups | sim_christian-heritage_1905_22_index_1905-01-01.pdf | 4 | 1905 and 1884 files only (1905: A,B,C,D; 1884: K-W on its one index page); 1912 file not done |
| TC-MISC-03 | index_groups | sim_christian-heritage_1884-1885_2_index_1884-01-01.pdf | 10 | 1905 and 1884 files only (1905: A,B,C,D; 1884: K-W on its one index page); 1912 file not done |
| TC-MISC-04 | phrases | sim_dial_1906_41_index_1906-01-01.pdf | 22 | one page per file, 20-ish names each; no boxes |
| TC-MISC-04 | phrases | sim_dial_1910_48_index_1910-01-01.pdf | 20 | one page per file, 20-ish names each; no boxes |
| TC-NEWS-01 | snippets | hawaiian-gazette-1896-04-14_1896-04-14.pdf | 7 | target 6+/file x 300-500 chars: 7 and 6 snippets, several shorter than 300 chars (decks/headlines) |
| TC-NEWS-01 | snippets | portsmouth-daily-times-1894-06-05_1894-06-05.pdf | 6 | target 6+/file x 300-500 chars: 7 and 6 snippets, several shorter than 300 chars (decks/headlines) |
| TC-NEWS-02 | phrases | oakland-tribune-1898-11-25_1898-11-25.pdf | 26 | 20+ boxed phrases but only one page of one file (oakland 1898-11-25 p1); boxes +-4 pt by eye, overlay-checked |
| TC-RES-04 | phrases | nasa_19730022970_Analysis_of_a_water_table_simulatio.pdf | 15 | 28 phrases over 2 files; boxes only on cover/report-documentation pages |
| TC-RES-04 | phrases | nasa_19750006642_Investigation_of_the_Kline-Fogleman.pdf | 13 | 28 phrases over 2 files; boxes only on cover/report-documentation pages |
| TC-RES-05 | metadata | nasa_19930092590_Comparison_of_Wind-Tunnel_and_Fligh.pdf | 1 | both files; abstract = first summary paragraph only; report date is the NACA issue date, NTRS date 1993 |
| TC-RES-05 | metadata | nasa_19930092795_Scale_and_Turbulence_Effects_on_the.pdf | 1 | both files; abstract = first summary paragraph only; report date is the NACA issue date, NTRS date 1993 |

## Not done (no file written)
NEWS-03, NEWS-04, NEWS-05 (reading order, blocks, shipping table), BOOK-03 (tts_lint), BOOK-06 and MAN-04 (headings), MAN-01 (steps), MAN-02 (tables), MAN-05 (figures), MAN-06 (redaction targets), RES-01 (tables), RES-02 (reading order), RES-03 (math tokens), RES-06 (figures), FORM-03 for 4 of 5 forms. Reason: time budget; each needs many page reads. Do these next in that priority order.
BOOK-05, NEWS-06, MISC-05, MISC-06, FORM-01/02/04/05/06 need no ground-truth file per SCHEMA.md (an early BOOK-05 transcription made before SCHEMA.md existed was discarded).

## Notes on judgement calls
- Hyphenated line ends are written joined; a few snippets keep a source quirk in `note` (print damage, broken letters).
- Spots read with less than full confidence are flagged "medium" in the item note (handwritten accession numbers, dot-matrix NTIS line, stamped dates).
- The corpus 'cut-off' flag in the manifest was ignored when the corpus-full copy opened; page counts come from corpus-full.

## Thickening (2C) — groundtruth-agent-2c, 2026-12-16
Method as above (300 DPI renders read by eye; no text layer, OCR or PDFManager output). Every new item carries made_by, sha256, page, crop (points), dpi, date and confidence. Existing items were not changed (one noted discrepancy below).

| test case | file | items before -> after | added |
|---|---|---|---|
| TC-NEWS-01 | hawaiian-gazette-1896-04-14 | 7 -> 18 | 11 body snippets of 300-520 chars (page 1, columns 3 and 4) |
| TC-NEWS-01 | portsmouth-daily-times-1894-06-05 | 6 -> 17 | 11 body snippets of 311-524 chars (page 1, columns 1 and 2); total 12 incl. one older body snippet |
| TC-NEWS-02 | oakland-tribune-1898-11-25 | 26 -> 122 | 96 boxed phrases on PDF pages 2 and 3 (headlines, ad display lines, mastheads); boxes by eye, overlay-checked, about +-6 pt, not +-4 |
| TC-BOOK-01 | gospelwoeslents01hallgoog_1891 (second book) | - -> 19 | 3 header patterns, page numbers, 15 continuations over 22 consecutive PDF pages (28-49). NOT in the test case sample_files; the harness reads files from the GT file so this works, but rubric.json still lists henryclews |
| TC-BOOK-02 | henrygeorgeecono00fill | 6 -> 29 | passages 1,762 words (printed pp. 8-13, PDF 9-11), 25 soft + 4 true sites |
| TC-BOOK-02 | headgearantique00hgoog | 5 -> 40 | passages 1,853 words (13 pages), 18 soft + 22 true sites |
| TC-MISC-02 | censusstatistic00maingoog | 2 -> 8 | 6 more tables (PDF pages 36, 37, 38; printed 31-33), 132 rows total |
| TC-MISC-03 | sim_christian-heritage_1912_29 | - -> 6 groups | letters A-F, 75 entries from the first index page |

### Gaps and uncertainties
- BOOK-02 soft-hyphen count is 25 (george) and 18 (headgear) against the target of 30 soft per file; the 1914 text has few line-end hyphens in the pages chosen and headgear has wide lines. True hyphens: 4 (george, target 10) and 22 (headgear). Passages are per PDF page (george pages hold two printed pages); the page-break word controversy is kept whole on page 9.
- BOOK-02 existing george item "Eco-/nomy" is printed "Econ-/omy"; left unchanged (joined word is right, but the split-check regex will not catch an unjoined "Econ- omy").
- BOOK-02 "straight-/forwardly" read as a soft split (closed compound) with medium confidence.
- BOOK-01: continuations were only taken where both the last body line and the next page's first line fit the read strips; PDF 38 to 39, 35 to 36 and 48 to 49 are not listed (footnote overflow, new paragraphs).
- MISC-03: the 1912 index pages 1 and 2 are the same page imaged twice; only letters A-F (first page) done, the 3 further index pages (G to Z) not transcribed. One page number under a library stamp read as 426 (medium).
- MISC-02: "Staves" value read 62,376,000 (separator faint); "Looms" printed 15.971.
- NEWS-01: Hawaiian Gazette scan is skewed so crops shift left by about 12 pt lower in a column; one snippet contains the printed damage "It I sestimated". NEWS-01 snippets are column slices that start and end on line boundaries.
- NEWS-02 phrases are display text only (no body-text phrases) because body type is too small to box reliably by eye.
