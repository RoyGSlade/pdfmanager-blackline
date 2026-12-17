# WP2 notes: layout, reading order, reflow, text clean-up

Branch `wp/layout`. Code: `src/engine/layout/`, `src/engine/reflow/`, `src/engine/textclean/`, `cli/commands/{layout,reflow,tts}.ts`. CLI contract: `docs/rubric/CLI-WP2.md`.

## What works
- Segmentation from word boxes: rows split at whitespace "rivers" (tall empty strips with text both sides, tolerant of OCR specks), vertical ruled lines (from a 100 dpi render) and word-space statistics; segments stack into blocks. Typed blocks (masthead, headline, body, ad, table, figure, caption, footnote, header, footer, pageNumber, classified, callout). `layoutPages` fills `PageAnalysis.blocks` and `readingIndex`.
- Skew: estimated from column edges (OCR baselines are too coarse); words are rotated upright for analysis and blocks mapped back to page coordinates.
- Reading order: partial order (above in same span; left of on same rows) + leftmost-ready topological walk = column by column, headline before its text, full-width items between.
- Scans, including those with a hidden text layer (image + invisible text, render mode 3, detected from the operator list), are read by OCR from the page image; the hidden layer is ignored. Born-digital pages use the text layer.
- Reflow: running heads/feet (fuzzy repetition across pages, wide band for slide footers) and page numbers dropped; paragraphs by indent/gap; joined across columns and pages; dictionary de-hyphenation; ligature/long-s/dash/quote repair; dictionary-checked OCR look-alike repair; numbered steps with nesting, letter-slip repair, sequence report; WARNING/CAUTION/NOTE callouts. Outputs md/html/txt and block manifest JSON.
- TTS: no numbers/symbol noise/captions/figures/tables/ads, notes to chapter end, roman numerals spoken, sentence-safe chunks, SSML, built-in lint.
- Exports for others: `splitColumns(words, w, h)` and `splitColumnsFromImage(image)` (WP1); typed `headline` blocks via `layoutPage` (WP4).
- Word list: SCOWL American + British (Debian wamerican/wbritish), about 74.7k lowercase words, bundled as `src/engine/textclean/wordlist.ts`; licence (permissive, Kevin Atkinson) in `LICENSE-wordlist.txt`. 1-2 letter entries limited to real words.

## Measured (own check), this machine, one run each, scans OCRed at 300 dpi with 2 workers
"Done when": every subcommand ran on a corpus-full sample for each goal, exit 0 (13 runs: haw 86 s/2 pages, oak 65 s/2 pages, portsmouth layout 57 s/1 page, books 7-44 s, manuals 33-106 s, NASA 3 s).
- BOOK-02 OOV (alphabetic tokens not in the word list; "excl. caps" ignores capitalised words), raw laid-out text vs clean stream: hawn (20 p) 4.06% -> 0.57% excl. caps (4.49% -> 0.93% all); george (16 p) 3.89% -> 2.33%; head (36 p) 2.11% -> 1.02%; clews (9 p, microfilm target sheets, bad OCR) 25.5% -> 23.7%. Line-end hyphens before: 60/56/24/24; stray "x- y" joins after: 0/1/1/1. Note: OOV is a proxy; it also drops when a repair swaps a correct rare word for another word.
- BOOK-01: hawn p20-39: running head "HAWN COURSE IN PUBLIC SPEAKING" found on 10 pages, "POSITION of the BODY" on 3, 35 lines dropped (heads + numbers), none left in output; 3 pages checked by eye on page images (24, 25, 31): head and number gone. No independent header ground truth exists for the scan (it has no hidden layer), so the 95% rate is not measured.
- BOOK-03 (tts json): hannah p8-40 112 chunks, 2 lint issues; mother 15 chunks, 0 lint issues (lint = own rules, see CLI doc; not the harness lint).
- MAN-01: fm17 p5-30 133 steps, 9 sequence issues, 1 callout; fm16 p5-30 159 steps, 24 issues (OCR drops or misreads markers; the report lists each). 100% intact order is not reached on these scans.
- Reading order vs the file's own text order (Kendall tau over unique 4-gram anchors, reference = PDF content-stream order, itself unverified): NASA 20190029042 0.999 (61 anchors), NASA 20250004156 0.957 (105), Hawaiian Gazette 1897-12-07 p1-2 0.945 (544; reference = the scan's hidden layer order, from the IA OCR), Portsmouth 1894-06-16 p1 0.505 (140). Anchor coverage is low on OCR text. The NASA files are slide decks, not two-column papers.
- Speed: layout of a 4000-word newspaper page about 0.2 s after OCR.

## Not good enough / known problems
- Newspapers: OCR at 300 dpi on 5 pt type is poor, so text is noisy and lines can still straddle narrow gutters (Hawaiian Gazette business-card column). Many stray "headline" fragments remain (Portsmouth p1: 62 headlines, most real ones plus fragments). Ads are found by clustering display type (no frames were detected; ornate borders defeat the frame finder). Portsmouth order differs from the IA order in the ad/left-bottom region; which is right is unknown. Column-aware OCR (WP1) should help most.
- Drop caps and side headings in old books come out as odd fragments ("Conversational Gestures In").
- Footnote detection is weak (small type + marker at page foot only). Tables are only labelled (WP3 owns content). Figures only when the image shows large chunky ink areas.
- Run-in numbered paragraph titles in manuals ("8. MOUNTED ACTION.-At all times...") lose the words after the title when OCR splits the line; a numbered headline becomes a step.
- Argument parser (WP0) lets a value-less flag swallow the next word: put the PDF path first.

## Dead ends
- Fixed-threshold word-gap splitting: gutters (4-7 pt) are narrower than word spaces in justified type; rivers needed.
- Rivers without a "text on both sides" test: margins and lone line gaps became rivers. Counting both sides per row failed when columns' lines sit at different heights; a one-line band fixed it.
- Skew from Tesseract baselines: quantised, median 0 on tilted pages (and wrong sign on one page); column-edge regression agreed with detected rules.
- Single-letter OCR swap repair (e<->c, o<->e...) was removed: too many real rare words would change.

## Rounds that taught something
Why needed: first pass merged columns on every scan. Why not right first time: tested only on clean synthetic gutters. Next time: use real scans with narrow gutters, tilt and OCR rule marks from the start; the unit fixtures now include false-river and lone-line cases.

## For the orchestrator
- No new dependencies. No change to `model.ts` (extra `PageLayout.skewDegrees` lives in layout code only).
- Harness wiring suggestions in CLI-WP2.md.
