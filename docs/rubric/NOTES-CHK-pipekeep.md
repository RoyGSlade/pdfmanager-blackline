# NOTES-CHK-pipekeep (independent check of the "usable text" rule, branch wp/r6-pipekeep @ 1270999)

Checker: not the builder. No product code, eval/ or thresholds touched. Nothing tuned. Disk kept above 1 GB free; all outputs were in scratch and deleted at the end.

## Verdict
SHIP WITH NAMED EXCEPTIONS (keep default on, flag the known limits in the run report / docs).
- The rule does what the builder claimed on real archive scans: 403 pages kept on files it never saw, roughly 4 in 5 of them readable text, and it never keeps an empty layer, a tiny layer, symbol soup or a U+FFFD layer.
- It cannot see "text-shaped nonsense": random letters, nonsense syllables, random digit strings, a layer from another page or a shifted one are all KEPT (6 of 6 such fixtures). In the real corpus this is the Vietnam handbook (about 65 pages of gibberish layer kept).
- It wrongly REJECTS some real layers: dot-leader indexes and tables of contents (alnum floor), equations and single-digit tables (word floor), and a one-token-per-line CJK layer (10-word floor).
- Against our OCR on the NEWS-01 ground truth the archive layer is about as good on body text, worse on headlines and leads, worse on one of the two papers (see part C). Default "keep" is supported for body text; headlines/leads would favour OCR.

## Files used
Excluded as tuning/held-out: all five hawaiian-gazette-* files (the builder's one 8-page paper is a Hawaiian Gazette; the notes do not say which, so all excluded), gospelwoeslents01hallgoog, nationalelectric00ayle, parquet files, forms (born-digital). Scanned: 57 files (books, index_cards_and_misc, manuals_and_instructions, newspapers: oakland x2 and portsmouth x5, research_papers_and_tables), 1495 pages. The two Oakland and five Portsmouth papers are inputs of the builder's NEWS-06 scored run (portsmouth-1894-06-27, 1895-05-15, 1895-06-12) but the notes say only the Hawaiian paper's layers were opened; Portsmouth/Oakland results are reported separately below so the reader can drop them.
Method: `extractTextLayerWords` + `assessExistingText` (the shipped code) per page via a tsx script; `pagesWithVisibleText` to drop born-digital pages (85 pages, always kept anyway). Page images by eye: 12 pages (mata 8/35/46, CAT31368063012 p4, handbookgrain p10, nasa_1973 p24 and p26, dial_1906 p7, FM17-71 p49, nasa_1993 p9/p15, kline p3, oakland p6). The rest of the "is the layer real" judgement is an external proxy: share of 3+ letter tokens found in /usr/share/dict/american-english (good >= 0.6, noisy 0.4 to 0.6, bad < 0.4). That proxy is itself fallible (names, hyphenation, old spelling); treat counts as +/- 10.

## A. Real archive layers (the rule's own outputs)
1495 pages: 938 have no text at all (rejected, correctly, never reach the rule as a question), 85 show visible text (always kept), 472 are scans with a hidden layer; 403 kept, 69 rejected (28 under 10 words, 41 at 10+ words).
Real-corpus confusion (472 hidden-layer pages; truth = dictionary share, corrected by eye where I looked):

| | KEPT | REJECTED |
|---|---|---|
| should keep: real readable layer | 309 (+18 of the 27 noisy ones, real but messy: oakland p3/p6, NASA 1993 figure pages) = about 327 | 4 (FM17-71 index p49/p50, NASA 2025 contents p5/p7: dot leaders) |
| should reject: garbage layer | about 76 (mata handbook 65, NASA 1973/1993 figure pages 8, CAT31368063012 p4, handbookgrain p10) | about 15 (figure noise, the dark dial_1906 p7 page, NASA 1994 p8/p9) |
| real text but letter-spaced ("l i f t"), judged better reread | 1 to 5 (pages just above the 0.25 floor, e.g. NASA 1993 p15 at 0.254) | about 22 (NASA 1975 Kline-Fogleman, NASA 1993 L5H11a) |
| short (under 10 words), real or noise | 0 | 28 (mostly mata figure pages, Library of Congress stamps; 3 real captions) |
Precision of "kept = real": about 327 / 403 = 81%. Recall of garbage rejection: about 15 / 91 = 16% (garbage = 76 kept + 15 rejected).
By file group, kept pages that look real: newspapers (oakland, portsmouth) 31/31; sim_* indexes 40 of 43 at 10+ words; FM16-100/FM17-71 76 of 78 (index pages lost); mata handbook 66 kept of 80 and almost all of those are gibberish; NASA mixed.
Per-newspaper word-like share (min / median): oakland 0.67/0.83 and 0.74/0.85; portsmouth 0.83 to 0.89 min, 0.89 to 0.94 median. The tuning paper's 0.41 to 0.77 are the lowest newspapers seen; none of the seven unseen papers is below 0.67.
The mata handbook check: our OCR of three of its kept pages scores no better by dictionary share (layer 0.35/0.33/0.45, OCR 0.50/0.45/0.43): the scan itself is bad, so keeping it is not clearly a loss. The letter-spaced NASA 1993 pages are a real loss avoided: layer 0.71/0.65, OCR 0.93/0.89, so rejecting them is right (by the floor, not by design).

## B. Fixtures (generated, pdf-lib hidden text, render mode Tr 3, plus a few direct word arrays where WinAnsi cannot draw the text)
| fixture | should | rule | words | word share | alnum | junk |
|---|---|---|---|---|---|---|
| real English prose (control) | keep | KEPT | 120 | 0.99 | 1.00 | 0 |
| real French / German / Spanish | keep | KEPT x3 | 38 to 54 | 0.96 to 1.0 | 0.99 to 1 | 0 |
| real Polish / Vietnamese / Russian (direct) | keep | KEPT x3 | 25 to 46 | 0.92 to 1.0 | 1 | 0 |
| real Japanese in 3-char runs (direct) | keep | KEPT | 22 | 1.0 | 1 | 0 |
| real Japanese as 2 long tokens (direct) | keep | REJECTED (only 2 words) | 2 | 1.0 | 1 | 0 |
| spaced headline + 90 prose words | keep | KEPT | 125 | 0.71 | 1 | 0 |
| table of multi-digit numbers | keep | KEPT | 150 | 1.0 | 0.91 | 0 |
| dot-leader contents list | keep | REJECTED (symbols) | 120 | 0.93 | 0.23 | 0 |
| equations with symbols (direct) | keep | REJECTED (single chars) | 156 | 0.02 | 0.45 | 0 |
| table of single digits and % | keep | REJECTED (single chars) | 150 | 0.0 | 0.76 | 0 |
| real page split to one letter per word | reject | REJECTED | 670 | 0 | 1 | 0 |
| random letter salad | reject | KEPT | 150 | 1.0 | 1 | 0 |
| pronounceable nonsense syllables | reject | KEPT | 150 | 1.0 | 1 | 0 |
| OCR garbage with symbols | reject | REJECTED | 150 | 0.55 | 0.42 | 0 |
| random single letters | reject | REJECTED | 150 | 0 | 1 | 0 |
| random digit strings | reject | KEPT | 150 | 1.0 | 1 | 0 |
| U+FFFD / private-use junk (direct) | reject | REJECTED (junk 50%) | 120 | 1.0 | 0.5 | 0.5 |
| empty layer (spaces only) | reject | REJECTED | 0 | 0 | 0 | 0 |
| tiny layer, 6 words | reject | REJECTED | 6 | 1.0 | 1 | 0 |
| real prose from a different page | reject | KEPT | 120 | 0.98 | 1 | 0 |
| real prose, layer offset | reject | KEPT | 120 | 0.99 | 1 | 0 |
Fixture confusion (24 fixtures; "reject" includes the letter-split one): keep-class 13 fixtures: 9 kept, 4 rejected (Japanese-long, dot leaders, equations, single-digit table). Reject-class 11: 6 rejected, 5 kept? Exactly: rejected 6 (letter-split, symbols, single letters, FFFD, empty, tiny), kept 5 plus the 2 wrong-page/offset fixtures that the rule cannot see = 6 kept (salad, nonsense, digits, wrong page, offset) ... count: salad, nonsense, digits, wrong-page, offset = 5 kept.
Combined: should keep 13: KEPT 9, REJECTED 4. Should reject 11: REJECTED 6, KEPT 5 (letter salad, nonsense syllables, random digits, wrong page, shifted).
Known limit (stated as asked): wrong-page and offset layers cannot be detected from the words alone; any real prose passes.

## C. Margins (real 403 kept pages and 41 rejected at 10+ words)
- Word floor 0.25: lowest kept 0.254 (NASA 1993 p15), next 0.273, 0.319, 0.333, 0.335; 6 kept pages are within 0.10 of the floor, 2 within 0.05. Highest rejected 0.239. The distribution is continuous around the floor in the letter-spaced NASA reports, so the fit would flip with a 0.02 move (one page kept at 0.254 reads exactly as the neighbouring rejected 0.224 pages). For newspapers the margin is wide: lowest unseen newspaper page 0.67.
- Alnum floor 0.5: lowest kept 0.507 (CAT31368063012 p4, which is noise) and 0.542; rejected nearest 0.537 and 0.556 are not near. Real dot-leader indexes sit at 0.40 to 0.45 and are rejected: the 50% floor is wrong for them; garbage lies in the same band, so no floor separates both.
- Junk 10%: kept max 0; no real page is near it. Margin is untestable on this corpus (all U+FFFD fixtures are far above).
- 10 words: smallest kept 11 words; 26 kept pages have under 25 words. 28 pages with under 10 words were rejected, almost all noise.
- Which floors do the work: of 41 rejections at 10+ words: 39 by the word floor, 2 by alnum; none by junk.

## D. NEWS-01 ground truth: archive layer vs our OCR (the reviewer's extra check)
Data: eval/ground_truth/TC-NEWS-01.json, 35 snippets, page 1 of hawaiian-gazette-1896-04-14 (18) and portsmouth-daily-times-1894-06-05 (17). NOTE hawaiian-gazette-1896-04-14 is in my tuning-file exclusion list for part A; here it is the ground-truth page, so it is used for this comparison only.
Normalisation and matching: the harness's own metrics.py (NFKC, quote folding, whitespace collapse, `window_for` fuzzy window with min score 40, CER and WER capped at 1 per snippet, mean over snippets).
Our reading: page 1 with every text operator stripped (harness strip_text_layer), then `npm run cli -- ocr --format text --workers 2` (same engine the pipeline uses with --read-again).
Archive layer reading: the original page text in content-stream order (pypdf `extract_text`). pdftotext default mode (layout) was also tried and is NOT used: it interleaves columns and scores CER 0.70, which would be unfair. pdftotext -raw agrees with pypdf (0.087).

| class | n | CER ocr | CER layer | WER ocr | WER layer | snippets where OCR / layer / tie is better (CER) |
|---|---|---|---|---|---|---|
| all | 35 | 0.070 | 0.086 | 0.201 | 0.211 | 11 / 22 / 2 |
| body | 27 | 0.057 | 0.060 | 0.178 | 0.167 | 6 / 19 / 2 |
| lead | 4 | 0.081 | 0.120 | 0.292 | 0.364 | 2 / 2 / 0 |
| headline | 4 | 0.147 | 0.226 | 0.263 | 0.361 | 3 / 1 / 0 |
| Hawaiian Gazette (all) | 18 | 0.065 | 0.106 | 0.180 | 0.219 | 7 / 9 / 2 |
| Portsmouth (all) | 17 | 0.076 | 0.065 | 0.224 | 0.204 | 4 / 13 / 0 |
Medians (CER, ocr / layer): all 0.052 / 0.045; body 0.052 / 0.038; Portsmouth body 0.080 / 0.049 (layer clearly better); Hawaiian body 0.030 / 0.030 (equal).
Reading: on dense body text the layer is as good as ours (median layer better, mean tied); on headlines and leads our OCR is better (CER 0.147 vs 0.226 and 0.081 vs 0.120, WER 0.263 vs 0.361 and 0.292 vs 0.364), but n is 4 each, so only the Hawaiian headline gap (0.53 vs 0.82 CER) is large. Portsmouth favours the layer; Hawaiian favours OCR. Ads and tables are not in NEWS-01 (page 1 text snippets only), so there are no numbers for that class. Not measured: NEWS-02 phrase recall, NEWS-05 tables.
Caution (too-good check): this measures text content only, not boxes or reading order; the OCR is the pipeline's tuned version; the layer's loss on headlines is the spaced-letter problem the builder met. 35 snippets, 2 pages.

## Recommendations (not applied)
1. Keep the default, but say in the run report that "kept" means the rule judged the words word-shaped, not correct: the sentence already names kept pages; add the word-like share (0.67 to 0.94 on the newspapers) so a reader can see low-share pages.
2. Name the exceptions in docs: shape-valid garbage, wrong-page or shifted layers (undetectable), dot-leader indexes and contents (wrongly re-read), equations and single-digit tables (wrongly re-read), CJK layers with no spaces (rejected).
3. A cheap extra check that would catch the mata and salad cases is a dictionary or character-bigram share, but that is a new rule needing its own held-out test; I did not try it.
4. Consider keeping headlines/leads re-read only if the page's word-like share is below about 0.8; this is a suggestion from n=8 snippets, not a measured threshold.

## What I did not do
Did not open gospelwoeslents01hallgoog or nationalelectric00ayle. Did not run the full pipeline CLI (the rule and the same OCR engine were called directly). By-eye on 12 page images only; the rest by dictionary proxy.
