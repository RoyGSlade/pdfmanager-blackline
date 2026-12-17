# NOTES-FIX-ocr: fix round 2, OCR quality group

Goals: NEWS-01, NEWS-02, MISC-04, MAN-03, RES-04, BOOK-05. All numbers are harness runs on this worktree
(`eval/run.py --goal <ID> --run-id fx-ocr-*`, results not committed).

## Before -> after (measured, harness)
| goal | before | after |
| --- | --- | --- |
| NEWS-01 | score 1, CER 0.712 | score 3, CER 0.0705 (Hawaiian 0.068, Portsmouth 0.073) |
| NEWS-02 | score 1, phrase_hit 0.197, IoU 0.22 | score 1, phrase_hit 0.279, IoU 0.40 |
| MISC-04 | score 1, query_recall 0.405 | score 1, query_recall 0.500 |
| MAN-03 | score 2, code_recall 0.569 | score 2, 0.569 (unchanged, see attempt 4) |
| RES-04 | score 3, term_recall 0.821 | score 3, 0.821 (unchanged) |
| BOOK-05 | score 2, SSIM 1.0, search_recall 0.0 | unchanged: HARNESS BUG, see below |

## NEWS-01 evidence, one snippet end to end (reviewer rule, done before any tuning)
Snippet NEWS-01-hawaiian-gaz-003 (page 1, crop [520,290,695,380] pt, 300 dpi).
- Crop image (not committed, corpus-derived): /home/donaven/Desktop/pdfmanager-data/_gt_renders/fix-ocr/news01-hawaiian-003-crop.png
- Ground truth: `Answers Received From Washington. Position of Affairs Satisfactory to the Republic—No Social Relations Between Willis and Government. The attitude of the Government in`
- How the harness scores it (`recipes.snippet_cer`): it runs `ocr <whole image-only file>` once, then for each snippet takes
  `rapidfuzz.partial_ratio_alignment` of the snippet against the WHOLE-page text and computes CER on that window. Crop boxes are not used for the match.
- OCR text before (window the harness aligned, CER 0.76): `ceed to Japan| the Republic— No Soclal Relations| poms object to Taxing LINCOLN BLOCK, KING ST. After Ten Days in This City. Between Willis and Government. The afterno`
- Reading of that output: lines of neighbouring newspaper columns are interleaved on the same text line (the page was read as full-width bands of about 1.5 in, never split into columns). The OCR text itself is in the wrong reading order. This is a PRODUCT bug (column finder), not a harness bug: the harness alignment is a fair, order-tolerant fuzzy match, and when the engine returns columns in order it scores 1.8% CER on this same snippet.
- OCR text after (window, CER 0.018): `Answers Received From Washington. Position of Affairs Satisfactory to the Republic— No Soclal Relations Between Willis and Government. The attitude of the Government i`
So no harness change is requested for NEWS-01. The previous WP1 own-check (2.7%) used a hand-cropped single column, which hid the page-level column failure.

## Causes found and fixes (all in src/engine/imaging/)
1. Gutters of a scanned page drift sideways (about 0.6 degrees, 40 px over a broadsheet) while text lines stay level, so rotation-based deskew sees nothing (skew 0, confidence 1.0) and no gutter is blank over the full page height. Fix: `estimateShear` (column-histogram sharpness, skew.ts) + `shearGray` (ops.ts); applied before column finding, word boxes mapped back in `toOriginal`. Corrected only when |slope| >= 0.002 and gain > 1.15.
2. `eraseRules` needed an unbroken, straight rule of 1.2 in; scanned gutter rules are broken and wobble. Vertical pass now tolerates gaps (dpi/60 px) and 1 px wobble.
3. Gutters crossed by headlines/ads are never blank; the 7% ink tolerance missed them. The column cut now also accepts a clear valley (ink <= 0.6 of the region's median column density), but only when it yields 4 or more columns, and strips narrower than 0.8 in are kept with their neighbour.
4. On tall multi-column regions the cut order is x first when the horizontal cut would leave mostly bands shorter than 1.2 in (aligned text lines slice a newspaper into line bands that can never be split into columns).
Unit tests: `src/engine/imaging/__tests__/columns.test.ts` (generated pages: broken rule, drift, headline crossing, straight page).

## Attempt log
1. Baseline NEWS-01 0.712 (reproduced exactly). Blocks were full-width 1.2 to 1.7 in bands, 14 per page.
2. Rule-erase tolerance + valley gutters (0.4): CER 0.614. Hawaiian columns 3+4 and 5+6 still merged: gutter dip 5 to 7 vs median 20 only 2 buckets wide. Valley ratio 0.6: Hawaiian 0.126 (own script).
3. Shear correction: Hawaiian 0.068, Portsmouth 0.073 (from 0.664). Harness NEWS-01 0.0705, score 3.
4. MAN-03 regressed to 0.483 (one manual page, 7 of 17 codes down to 2): the first valley version cut the typed margin numbers off as strips and cut order went x first. Fix: valleys only with 4+ columns, narrow strips merged. Back to 0.569.
5. Dot-leader eraser (rows of 5+ evenly spaced dots) for MISC-04 index pages: no gain (19 vs 20 of 42 on the two index pages), reverted.
6. DPI sweep on MISC-04 index pages (300/400/500): 20/15/19 of 42. Resolution is not the lever.

## BOOK-05: HARNESS BUG (evidence, not worked around)
`tc_book_05.py` takes its search probe words (8+ letters) from the ORIGINAL file's text layer of pages 1-5, then requires them in the text layer written by OCR of the image-only copy.
Page 1 of both files is the Google boilerplate page ("This is a digital copy of a book that was preserved for generations ...", 2943 chars). It is real vector text, not an image: after the harness strips the text layer the page shows only the Google logo (render: /home/donaven/Desktop/pdfmanager-data/_gt_renders/fix-ocr/gospelwoesle5f01-p1.png). Pages 2 to 5 have no text layer at all in the original. So all probe words come from text that no longer exists on any page image, and recall 0.0 is unreachable for any OCR. OCR of the real pages (title page etc.) works: pdftotext of our output shows "The Gospel Woes", "REV. GEO L. RICHARDSON", "PHILADELPHIA". The score is capped at 2 only by the recall rule. Suggested harness fix: probe words from a page that has image content (or the OCR of the unstripped render by an independent engine), not from the stripped layer.

## NEWS-02 / MISC-04 / RES-04 / MAN-03: what is left
- NEWS-02 (Oakland Tribune, 122 phrases): most misses are display headlines (large capitals across 3 to 4 columns) that come out empty or fragmented ('IN FAR MANILL' + 'Al' in a separate block). Headline blocks get scale 1 (median glyph height excludes glyphs taller than a sixth of the block) and the column cut slices wide-spaced capitals. Next step: headline-aware blocks (read full-width display lines as one block at reduced scale), not another global change.
- MISC-04: the remaining misses are one or two wrong characters in italic names on dotted-leader index pages (S read as 8, n as r), plus two NASA cover titles in display type. Looks like engine/glyph-size limits, not segmentation; not proven.
- RES-04: 23 of 28 hit; misses are NASA cover titles and report numbers (N74-31702, E-7524) in display type. Same headline-scale issue.
- MAN-03: 33 of 58; misses are typewriter codes with broken strokes; spot checks show substitutions (1/l, 0/O already handled) and codes split across lines. Not segmentation.
- Is anything capped by the bundled engine? Not demonstrated for NEWS-01 (3% is within reach: now 7.1% with columns right). For MISC-04/MAN-03 character-level errors on small italic and typewriter type suggest the engine ceiling, but I did not run an alternative engine, so there is no number to base a product decision on.

## Round questions
- Why was the fix needed? Page-level column detection failed on every real broadsheet, and the WP1 check only ever looked at one hand-cropped column, so a page-level 71% CER went unseen.
- Why could it not have been right the first time? The failure needs a real scan: gutters that drift sideways and are crossed by headlines do not appear in generated or hand-cropped pages, and deskew reported a clean page (skew 0, confidence 1). Only the end-to-end page run exposes it.
- What makes the next attempt a large step better? Always run the whole-page harness path and inspect the blocks (`ocr --format json` box list) before tuning anything; the new column tests include drift, broken rules and crossing headlines; the evidence scripts (per-snippet CER with worst windows) are the first thing to run. Next big lever is headline-aware segmentation, then an engine comparison on small italic and typewriter text.
