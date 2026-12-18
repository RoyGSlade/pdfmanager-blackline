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

## Curator 2b (gt-b branch): MAN-04, MAN-05, MAN-06, RES-01, RES-02, RES-03, RES-06, FORM-03 (4 more forms)
Made by groundtruth-agent-2b, 2026-12-16, from rendered page crops read by eye. This section supersedes the "Not done" line above for these cases (the other curator's text is untouched).

| TC | kind | file | items | gap against target |
|---|---|---|---|---|
| TC-MAN-04 | headings | airservicemedic00deptgoog_1918-01-01.pdf | 8 | only Part I contents (4 chapters), front matter; the PDF is 118 pages, mostly photo plates; no Part II found in first 93 pages |
| TC-MAN-04 | headings | staffmanualunit00corpgoog_1917-01-01.pdf | 24 | 14 roman sections + 5 numbered sub-headings + 2 appendices; law/supply/sanitary/engineer/ordnance/signal run-in headings and Appendix A not included |
| TC-MAN-05 | figures | manualinteriorg01stafgoog_1914-01-01.pdf | 3 | bookplate, title seal, one diagram (the book has no other figures) |
| TC-MAN-05 | figures | nationalforestm01servgoog_1911-01-01.pdf | 2 | two USDA seals; book has no diagrams (1 under the 3 target) |
| TC-MAN-06 | redaction_targets | provisionalinst00deptgoog_1918-01-01.pdf | 12 | title/preface pages only; no `occurrences` counts |
| TC-MAN-06 | redaction_targets | handbookforunite00unit_1942-01-01.pdf | 12 | cover and microfilm target only |
| TC-MAN-06 | redaction_targets | st-31-179-mata-handbook-for-vietnam-1966_1966-01-01.pdf | 14 | cover and contents; contents words medium confidence (blurry scan) |
| TC-RES-01 | tables | nasa_20250000680_Airfoil_Table_Generation_Comparison.pdf | 4 tables, 66 cells | all four tables of the paper |
| TC-RES-01 | tables | nasa_20250006213_Hover_Validation_and_Acoustic_Basel.pdf | 7 tables, 171 cells | Table 8 (long angle lists) and appendix tables skipped |
| TC-RES-02 | reading_order | nasa_20190029042_Experimental_Design_and_Preliminary.pdf | 2 pages, 18 anchors | both sample files are slide decks, not two-column papers; 9 anchors per page (slides have few blocks) |
| TC-RES-02 | reading_order | nasa_20250004156_A_Computational_Study_of_the_Effect.pdf | 2 pages, 32 anchors | slides 3 and 7; figure text excluded |
| TC-RES-03 | math_tokens | nasa_19940012018_Fluid_flow_and_heat_convection_stud.pdf | 22 | Word equations 1-5 plus unit exponents; few Greek symbols in this report |
| TC-RES-03 | math_tokens | nasa_19990008037_Global_Nonlinear_Parametric_Modelin.pdf | 28 | equations 1-11 and the nomenclature; equations 12-18 and the model tables not done |
| TC-RES-06 | figures | nasa_20030000845_Uncertainty_of_Videogrammetric_Tech.pdf | 7 | 7 of ~42 figures; box top edges +-6-10 pt on stacked plots |
| TC-FORM-03 | form_lines | irs_f1040s1.pdf / s2 / sd / se | 64 / 54 / 24 / 50 | both pages of each form; Sch E page 3 not covered; multi-column header lines (Sch E 28, 33, 38) are summaries |

Judgement calls (2b):
- Items from born-digital NASA/IRS PDFs were transcribed from images, not the text layer. The only use of the text layer was to find where a caption sits so a crop box could be placed (RES-01 table captions, RES-03 equation numbers, RES-06 figure captions).
- DPI: tables, math and the corpus scans were read at 250-300; slides (RES-02) at 130-150, IRS forms at 170 and some figure pages at 90-130. The `dpi` on each item records the render actually read.
- Crop boxes are in PDF points estimated from the pixel positions in the crop (about +-3-4 pt unless noted).
- RES-01: the NASA wind-tunnel table prints its viscosity as "1.83 * 10^5 Pa * s" (positive exponent, as printed). Kept as printed.
- MAN-04 airservicemedic: the scan has its pages out of order near printed pages 25/26 (PDF pages 61/62). PDF page (not printed page) is what `page` records.
# Second curator (groundtruth-agent-2a, vision transcription, 2026-12-16)

Same method as above: 300 DPI renders of corpus-full pages (pypdfium2) read with the image viewer; no text layer, OCR or PDFManager output. Layout-only items (NEWS-04 blocks, reading-order boxes) were located with labelled point grids and overlay checks; their boxes are good to about 5-15 pt and not second-read.

| test case | kind | file | items | gap vs target / uncertainty |
|---|---|---|---|---|
| TC-NEWS-03 | reading_order | hawaiian-gazette-1897-12-07_1897-12-07.pdf | 2 pages: 66 + 34 anchors | pages 1 and 2 of 8. Ad columns not anchored. Order = column by column, article continuations follow the column flow; some column-2/3 boxes on page 1 omitted (not measured). Boxes on page 2 are about 10-15 pt off |
| TC-NEWS-03 | reading_order | oakland-tribune-1900-11-30_1900-11-30.pdf | 1 page: 33 anchors | only PDF page 4 (printed 5); the file's page 1 is mostly scan-black and the other news pages are dense or damaged, so a second page was not done. One dateline digit illegible |
| TC-NEWS-04 | blocks | portsmouth-daily-times-1894-06-16_1894-06-16.pdf | 100 blocks | page 1 only, all ads/header/headline/body/table regions; short wire items boxed per item (heading + body); no text_start given. Boxes about 5-10 pt |
| TC-NEWS-05 | tables | hawaiian-gazette-1898-02-01_1898-02-01.pdf | 5 tables, about 100 rows | page 8: Pacific Mail sailings, Foreign Mail Service, Vessels in Port, Arrivals, Departures. Weather and tide tables and the land/legal notices not transcribed. Medium confidence on a few wrapped destination names (Kapaa, Honomu, Hanamaulu, Puuiki) |
| TC-MAN-01 | steps | FM17-71_1943-09-27.pdf | 5 procedures, 26 steps, 1 NOTE | pages 8, 9, 15, 19, 27, 28 only. No WARNING/CAUTION seen on the pages read |
| TC-MAN-01 | steps | FM16-100_1968-06-26.pdf | 7 numbered sequences, 21 steps | doctrinal prose, not procedures: numbered sub-paragraphs (1), (2)... pages 6-8 only; no callouts exist on those pages |
| TC-MAN-02 | tables | handbookgrain00unit_1924-01-01.pdf | 2 tables | grade table (page 10, printed sideways on the scan, multi-level header flattened) and the contents list. The only real data table in the file |
| TC-MAN-02 | tables | supplementtocowt359kend_1942-01-01.pdf | 4 tables | typewritten month/day list and three small calculation blocks; not ruled tables |
| TC-BOOK-03 | tts_lint | hannahjane00lockgoog_1882-01-01.pdf | 25 noise, 0 footnote, 21 sentence | a verse book with no running heads, page numbers or footnotes, so noise = library/handwritten marks, list of illustrations, plate caption, copyright lines. Sentences are verse sentences wrapping over printed lines; none cross a page break |
| TC-BOOK-03 | tts_lint | motherhomeheaven00daws_1880-01-01.pdf | 11 noise, 0 footnote, 7 sentence | one 4-stanza poem on PDF page 3; stanza numbers listed as arguable noise |
| TC-BOOK-06 | headings | henrywilsonschoo00unse_0_1896-01-01.pdf | 4 | 6-page programme, no TOC, level 1 only |
| TC-BOOK-06 | headings | movementofmexica00unit_1912-01-01.pdf | 2 | 4-page circular with one title; the masthead item is optional |

## Still thin or not done in this pass
- NEWS-03 Oakland second page; NEWS-04 second page; NEWS-05 weather/tide tables and the "notice" blocks (public lands notices) as rows.
- MAN-01 callouts: the two sample files contain almost none, so the "callouts preserved" check has one NOTE to test.
- BOOK-03 footnotes: none exist in either sample file, so the footnote check has no ground truth (consider a different sample file).
- BOOK-06: both sample books have no real outline to compare; the check will be near trivial.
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

## BOOK-06 extension (agent gt-book06, 2026-12-17)
Made from 150/220 DPI page renders read by eye (no OCR, no PDFManager output). TC-BOOK-06 grew from 2 files / 6 items (n=6) to 4 files / 29 items (n=29). The original 2 tiny files are untouched. File selection is driven only by the ground-truth file (R.gt_files), so no sample list needed changing.

| TC | kind | file | items | gap against target |
|---|---|---|---|---|
| TC-BOOK-06 | headings | gospelwoeslents01hallgoog_1891-01-01.pdf | 9 | title, preface, printed contents (PDF p10) and all 6 sermon starts (printed page + 5); no sub-headings inside sermons |
| TC-BOOK-06 | headings | nationalelectric00ayle_1922-01-01.pdf | 14 | cover title, article title, 12 bold section headings (level 2) on two-page spreads; no printed contents; same file is also used for BOOK-04 |
