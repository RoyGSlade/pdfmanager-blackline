# Fix round 4: imaging group (MAN-05, NEWS-06, FORM-01, FORM-06, MAN-06)

Branch wp/r4-imaging. Owned: src/engine/imaging, platform, fielddetect, forms, formDoctor, redact, cli/batch and their commands.
All runs below are the real harness (`eval/run.py --goal X --run-id fx-img4-*`, never committed) unless it says "own check".
The machine was shared (load average 12 to 58 while these ran), so every seconds figure is noisy; scores and CER are not.

## Before -> after (harness)

See the table at the end of this file ("Final numbers"), written from the last run of the final code.

## 1. MAN-05 (scan cleaner): residual tilt fixed, figure SSIM stays 0.82 because of the harness reference

Dump for the exact harness input (`eval/.cache/degraded/*skew3-speckle*`, 200 dpi gray JPEG, +-3 deg plus 0.5 % speckle):
| page | harness own skew of the clean original | of the degraded input | what `clean` estimated (round 3) | harness skew of the output (round 3) |
| --- | --- | --- | --- | --- |
| National Forest Manual p1 (cover) | -1.49 | 1.51 | 3.017 | -1.49 (not levelled) |
| Manual of Interior Guard Duty p1 (cover) | -1.53 | 1.39 | 1.51 | -0.01 |
| the other three pages | 0.0 | +-3 | +-3.0 | 0.0 |
- The cover really is tilted about 1.5 deg in the original (title baseline, measured over the width of the line, not an artefact of the harness estimator). The round 3 estimator gave 3.017 on the degraded copy: the injected 3.0 and nothing for the cover's own 1.5.
- Angle candidates for that page (rotate the ink points, score = sharpness of the row profile, relative to the best): with the global Otsu ink mask the winner is 3.00 (1.000) then 3.25 (0.525), 2.75 (0.520), 1.50 is not among the top five. The Otsu threshold of a dark cloth cover is 171, so 562 k ink points (the whole board) and the strongest straight line on the page is the outline of the rotated page itself. With a local-contrast mask (pixel darker than its own neighbourhood by 12 levels) the candidates are 3.00 (1.000, still the page outline), 1.50 (0.913), 1.00 (0.815); after dropping blobs larger than 1.2 % of the page and ignoring a 4 % margin the winner is 1.50 (1.000), which is the harness reading (1.51).
- Fix (general, `skew.ts`): `estimateSkew` / `refineSkew` take `{ ink: 'local' }` (used by `clean` only; the OCR preparation keeps the global mask, so no OCR number moves because of it), and in that mode the row profile splits each point between its two nearest rows (the score is smooth in the angle; a 0.01 deg step is a fraction of a pixel). The splat is NOT used for the OCR preparation: applied everywhere it moved RES-04 and MAN-03 (see the regression note at the end).
- Result: residual skew 1.49 -> 0.01 deg, input 3.14. figure SSIM 0.814 -> 0.821 (score 2, unchanged). Estimates on the five pages now 1.33 / -3.14 / 3.01 / 1.54 / -2.94 against harness readings of the degraded pages 1.39 / -3.14 / 2.99 / 1.51 / -2.95.
- Benchmark of my own (13 scanned corpus books and manuals, 4 pages each degraded with the harness recipe, cleaned, registered back to the original page with the harness registration; 36 pages that carry text): mean |residual| 0.0349 deg with the old mask, 0.0470 local mask alone, 0.0348 local mask + split rows (SSIM 0.941 / 0.9385 / 0.946). Column strips (2 or 3 strips scored separately) gave 0.031 / 0.044: noise, not kept. 16 of the 52 pages are blank or nearly so (plates, endpapers); nothing to measure there, they are left level as before.
- Why the score stays at 2 (evidence, not a work-around): three of the five figure crops score 0.95 to 0.97 (the angle is right). The two seal/small-print pages score 0.68 and 0.55 because their ORIGINAL pages are tilted by 0.13 to 0.17 deg: the long rules of the Manual page 2, measured in the original at 200 dpi, run 0.166 deg and 0.133 deg off horizontal (fit of the rule centre over 600 px), and my estimator reads the original at -0.14 deg (rotating the original by exactly the injected angle gives the injected angle plus -0.14, so the estimator is covariant; checked at 1, 2, 3 deg). The harness registers the output onto the original and then needs whole pixels to match fine hatching at 150 dpi, so levelling the tilt that is really there costs about 0.3 SSIM per page (the registration angle of the output against the original is exactly the estimator error: 0.135 and 0.059 deg). An estimator cannot know which part of the tilt was injected, so only a coarser one (the harness's own `page_skew` works at 100 dpi and reads the same original as -0.01) would "hit" the injected angle, and that would be tuning to the test. JPEG quality 86 -> 95 changes nothing (0.8209 -> 0.8210).
- Harness note (secondary metric): `passthrough_ssim` fell from 1.0 to 0.85 in the MAN-05 notes because the two "unchanged" originals are the two tilted covers (1.5 deg); `clean` now levels them (correctly: minimum skew 1.0 deg) where round 3 did not see their tilt. It is not part of the score.

## 2. NEWS-06 (batch speed): measured, one real gain, the floor is the reader

Round 3 official: 6.8 s/page (cap: under 5 for a 5). What I measured (Hawaiian Gazette p1, one page, 1 reader thread, so CPU = time):
- 102 reads, 39.2 megapixels handed to Tesseract, 29.8 to 37.8 CPU seconds in total; page preparation (render, deskew, background clean-up, bleed, columns, blocks, PNG) is about 3 to 7 s of that (JS on the page thread: 6.6 s per page thread in a `--cpu-prof` of a 4-page file). In the same profile the Tesseract wasm workers are 93 % of all busy time; one function (the LSTM int8 dot product) is 132 s of 414 busy CPU seconds, the next 44 s. Reading is the floor, not imaging.
- Knobs, CPU seconds per page at 1 reader: glyph target 22 (default) 37.8, 16: 24.3, 12: 21.0 (time falls with the pixels handed to the reader). Accuracy on the batch path (`pipeline` text, own check on the NEWS-01 snippet pages, 35 snippets): CER 0.1072 at 22, 0.094 at 20, 0.0746 at 18, 0.1285 at 16; NEWS-02 phrases on the batch path (122 phrases): 0.279 at 22, 0.246 at 20, 0.254 at 18. On the `ocr` command path glyph 16 gave NEWS-02 0.303 (score 1, was 2), RES-04 0.821 (3, was 4), MAN-03 0.655 (up from 0.621), MISC-04 0.571 (up from 0.548), NEWS-01 0.0900. That is not a free speed-up: no default changed. (Noisy, small samples; the pattern is that headlines and the two OCR goals want opposite sizes, a decision for the OCR owner.)
- `tessedit_do_invert=0`: -5 to -9 % CPU, NEWS-01 CER 0.0885 -> 0.0892: not worth a behaviour change. `textord_tabfind_find_tables=0`: slower or equal. A line-by-line read (psm 7 on lines cut by row projection instead of psm 4 on blocks): same total time (5.9 s vs 5.8 s for 25 blocks) and the text differs by 55 %, so segmentation is not what costs time. The only other bundled model (`@tesseract.js-data/eng/4.0.0`, float) is 3.7x larger and not faster than `4.0.0_best_int`.
- Scheduling (kept): the `pipeline` command read one file at a time; a 4-page file uses 4 page threads x 3 readers and during the single-threaded preparation of its pages the readers idle, and the last page of each file leaves cores idle. It now reads two files at once (when twice the readers' memory budget is free), results keep the order of the names, and the outputs are byte-identical to the one-at-a-time run (tree hash compared on the 5 harness files). Measured back to back on the same 5 files, 24 pages, machine load 45 to 58: 359 s -> 275 s (14.96 -> 11.46 s/page) at the same CPU (1616 s vs 1658 s user). Peak memory goes from 6.8 to 11.4 GB for 12 readers per file. The summary's seconds per page is now the whole run's wall time over its pages (files overlap, so a per-file sum would be wrong).
- Honest status: under the official conditions (round 3: 6.8 s/page) the overlap is expected to give about 5.5 to 6; I cannot show under 5 on a loaded machine and I do not claim it. Reaching under 5 needs about 30 % less reading work: a smaller bundled model or another engine (the trial), or an accuracy trade that the numbers above do not support.

## 3. FORM-06 (flatten): 0.989 -> 1.0
One value of 95 was missing: a field of the IRS 4868 with 2 comb cells; the harness fills it with `ZQX007` (pypdf warns "exceeds maximum length (2), input truncated" but keeps the full string in /V). `fillForm` redrew it as a comb of two cells ("Z" "Q") and the flattened page lost "X007" for good, while the values JSON kept it. Now a comb box whose stored answer is longer than its cell count is drawn as one plain line (answer never cut); unit test `flattenBatch.test.ts` "does not cut a long answer off in a short comb box". Harness: 95/95. Not a harness bug: a tool must not silently drop a value.

## 4. MAN-06 (redaction): 0.947 -> 1.0, misses were reading errors the redactor can fix
The 2 of 38 misses were both in the TEXT variant of the ST 31-179 contents page ("WEAPONS", "COMMUNICATIONS"); the scanned variant hit all 38. Leak-free was 1.000 in both variants. Cause: the page image is an old 90 ppi scan; `readPixels` read it at 300 dpi only (3.3x enlargement), where Tesseract gives WEAPRHE / WEAPURNE (3 of 7 letters wrong, beyond the fuzzy budget) and COMNIRTCATINS. The scanned variant is a re-render with different pixels and reads "WEAPONS/80". At 150 dpi the same page reads WEAPONE./WEAPONS and at 200 dpi COMMUATCATIONS (2 edits). Different sizes read the same ink differently, so `readPixels` now takes extra sizes (redaction reads 300, 200 and 150 dpi, three layouts each, all kept) and the existing fuzzy matcher sees all of them. `verify.ts` still reads at one size (unchanged on purpose: more passes there could only add refusals). The extra sizes run only when the page's images are under 240 ppi (the lowest image resolution on the page, read from the image's /Width), because a 300 ppi scan gains nothing from them.
- 0.947 -> 0.974 with 300 + 150 (WEAPONS found), -> 1.000 with 300 + 200 + 150. Leak counts all 0 in both variants, every output still verified. Cost: 6 instead of 3 reads per scan-like page (redaction time on these 3 files 3m40 -> 3m34 under different load; not slower in practice).
- FORM-04 (PII redaction, same code) re-run: see final numbers.

## 5. FORM-01 (field detection): no gain, attempt reverted
F1 0.828 (precision 0.815, recall 0.842; text fields 145/189, checkboxes 89/89). Dump of the misses and extras against the 3 forms:
- 44 missed truth boxes: about 36 on the 1040. They are slots that the flat page does not draw at all (the harness removes the form's widgets; the entry boxes were the widgets): inline blanks inside a printed line ("tax year beginning [   ], 2026, ending [   ]"), cells right of a label, boxes whose only outline was the widget border.
- 53 extras: 25 are boxes drawn on instruction pages (fw9 p3 "Corporation [ ]" table: an illustration of the form's own check boxes; worksheet cells on W-4 p5), the rest are shaded cells on the 1040 (a cell next to a shaded block, no label).
- Attempt: "inline blanks": a wide gap (30 pt or more) between two words of one printed line becomes a slot, split at vertical rules, not leader dots, not a column gutter (same start or end on neighbouring lines, or 4+ lines starting at that x), not in the head/foot band. Measured: first version F1 0.691 (precision 0.58: ragged two-column text), with the gutter filter 0.783, with the column-start filter 0.818, with the split at rules 0.820 (text 148/189, +3 true, +10 false). Below the 0.828 baseline, so reverted; the lesson is below. No harness bug: the truth is the original widget rectangles, an independent source; the flat page simply does not show many of them.

## What the numbers above come from (commands)
- `~/Desktop/pdfmanager-eval-venv/bin/python eval/run.py --goal <ID> --run-id fx-img4-<n>` for every harness figure.
- Own checks: per-page diagnosis scripts (scratchpad, not committed): skew candidates per mask, 52-page registration benchmark, pipeline-path CER/phrase checks, `node --cpu-prof` of a 4-page `pipeline` run.

## Not done / limits
- NEWS-06 stays at 4 (6.8 s/page official; see above). FORM-01 stays at 4. MAN-05 stays at 2.
- The local-contrast mask and the row splat are used by `clean` only: OCR preparation, shear and columns are bit-for-bit the round 3 code (NEWS-01, NEWS-02, MAN-03, MISC-04, RES-04, BOOK-05 re-run identical).

## Round questions
Why was the fix needed? Covers photographed on a dark board defeated the single global ink threshold (the rotated page outline became the strongest line), a long answer in a short comb box was cut off in the flattened copy and lost, and redaction read an old low-resolution scan only at one size.
Why could it not have been right the first time? The cover's own 1.5 deg tilt was invisible until the harness began measuring the output page's own skew (round 3) and the estimator was dumped on exactly that page; the comb case needs a form filler that writes over-long strings (the harness's pypdf does, the unit fixtures never did); the redaction misses only exist on a 90 ppi page that Tesseract reads differently at each size.
What makes the next attempt a large step better? A reference check for tilt-correcting goals: any "clean original" must itself be level (the two seal pages cap MAN-05 at about 0.82 whatever the tool does: either the reference is levelled by the harness or the metric ignores sub-0.2 deg), a per-size read for every OCR-dependent safety step (the sizes are one argument now), and for NEWS-06 a reader that costs less per line: reading is 93 % of the time, imaging 7 %, so only the engine decision (trial) can reach under 5 s/page without losing accuracy. For FORM-01 the next lever is a slot for the inline blank that does not depend on a gap alone (for example a label that ends in a colon, or a row of text above a rule), tested against the instruction-page false positives before it ships.

## Final numbers
Round 3 official -> this branch (harness, final code, run ids fx-img4-fin2-*; machine load 6 to 32 during the runs):
| goal | round 3 | round 4 |
| --- | --- | --- |
| MAN-05 figure_ssim | 0.814 (2), residual skew 1.49 deg | 0.821 (2), residual skew 0.01 deg |
| NEWS-06 sec/page | 6.81 (4) | 8.34 under load 15-32 (4); completion 1.0, deterministic. Not shown under 5 |
| FORM-01 field_f1 | 0.828 (4) | 0.828 (4) |
| FORM-06 flatten_match | 0.989 (4) | 1.000 (5) |
| MAN-06 redaction_score | 0.947 (3) | 1.000 (5), leak-free 1.000 in both variants |
Shared-code re-runs (must not move): NEWS-01 CER 0.0885 (3) -> 0.0885 (3); NEWS-02 0.3525 (2) -> 0.3525 (2); MAN-03 0.6207 (2) -> 0.6207 (2); MISC-04 0.5476 (2) -> 0.5476 (2); RES-04 0.8571 (4) -> 0.8571 (4); BOOK-05 1.0 (5) -> 1.0 (5); RES-06 0.9741 (5) -> 0.9741 (5); FORM-05 0.9999 (5) -> 0.9999 (5); FORM-02 1.0 (5) -> 1.0 (5); FORM-04 1.0 (5) -> 1.0 (5).
A regression caught on the way: the row-splat in the skew profile, first applied to every estimate, moved RES-04 0.857 -> 0.821 and MAN-03 0.6207 -> 0.603 (the OCR preparation uses the same function). It is now only used with the local-ink option (clean), the OCR preparation is bit-for-bit the old estimator, and both goals are back to the round 3 numbers (checked against a clean checkout of the integration commit, run side by side).
Cost notes: redaction of a scan under 240 ppi reads each page at three sizes instead of one (FORM-04 under load 175 s -> 378 s for 6 pages, MAN-06 unchanged at about 180 s); scans of 240 ppi or more are read as before.

## NEWS-06 stage breakdown

Run: `node --cpu-prof cli/bin.mjs pipeline <5 harness files> --out ...` in `systemd-run --user --scope -p MemoryMax=12G`, after merging claude/project-thread-9qje7m (6eea9ef). 24 pages, 5 files. Wall 206.7 s = 8.58 s/page; user CPU 1622.6 s, sys 72.5 s; peak RSS 6.8 GB; machine load average 13.6 at start, 17.9 to 18.8 during and after (other agents running). Workers: default 12 (all cores but one, capped at 12), page threads min(pages,6,6) = 4 to 6 per file, 2 to 3 readers per page thread. Lanes: 1 (the cgroup cap of 12 GB is below the 2 x 12 x 900 MB the check wants, so the two-file overlap was off in this run). Mean page latency 31.7 s (max 38.8 s).
CPU seconds are Node profiler busy samples summed over all threads (SMT inflates them under load); per page = / 24. Wall per stage is not separable: stages run on different threads at the same time; the wall is 206.7 s in total.

| stage | CPU s total | CPU s / page | share |
| --- | --- | --- | --- |
| Tesseract reads (LSTM + layout, wasm workers; the batch path runs only the column pass: no headline, sweep or re-read passes) | 1557.3 | 64.89 | 87.2 % |
| PNG encode and hand-off of blocks (node.ts recognize, canvas toBuffer, createImageData) | 58.3 | 2.43 | 3.3 % |
| Page prep: pixel conversion and resize (gray.ts) | 26.6 | 1.11 | 1.5 % |
| Page prep: background / bleed (ops.ts) | 9.4 | 0.39 | 0.5 % |
| Page prep: skew estimate and rotate (skew.ts) | 10.0 | 0.42 | 0.6 % |
| Page prep: column finder + chunking + glyph size (columns.ts, ocr.ts) | 8.6 | 0.36 | 0.5 % |
| Load / render (pdf.js main + worker) | 12.6 | 0.53 | 0.7 % |
| Layout (geometry, segment, rules, page, model) | 17.7 | 0.74 | 1.0 % |
| Searchable PDF / text / manifest writing, startup (index-*.mjs, main.js, zlib) | 16.0 | 0.67 | 0.9 % |
| Messaging between threads (postMessage) and GC | 30.9 | 1.29 | 1.7 % |
| total busy (idle threads excluded: 1331 s) | 1784.9 | 74.4 | 100 % |

Reading: Tesseract is 87 % of busy CPU (one LSTM kernel alone is 558 s, the next 191 s). All imaging preparation together (conversion, background, skew, columns) is about 50 s, 2.1 s per page, 2.8 %; render about 0.5 s per page; PDF/text writing under 1 s per page. Block encoding and hand-off is 3.3 %. The wall per page (8.6 s) is therefore about one third reading CPU spread over the readers that were actually scheduled (about 9 cores busy on average, 1785 busy s / 206 s) and the rest waiting for cores under the other jobs.
Method limits: profiler self-time by source file; pdf.js wasm/native render time sits in the 'program' and native buckets (7.8 s) and is not split from the canvas conversions; no code was changed to take the numbers.

## NEWS-06 fewer reads

Method: a temporary counter in `OcrService.recognizeCanvas` (kind taken from the calling file; removed again, not in the branch) run under each harness goal; pages counted from the column pass. "calls" are Tesseract recognitions.

### Calls per path, before (integration df23c61) -> after (this branch)
| goal (command) | pages | column chunks | headline (display) | sweep | other | total calls/page |
| --- | --- | --- | --- | --- | --- | --- |
| NEWS-01 (ocr) | 38 | 322 -> 235 | 448 -> 274 | 72 -> 72 | | 22.2 -> 15.3 |
| NEWS-02 (searchable) | 3 | 235 -> 187 | 2564 -> 1625 | 0 | | 933 -> 604 |
| MAN-03 (ocr) | 5 | 69 | 416 -> 326 | 0 | | 97 -> 79 |
| MISC-04 (searchable) | 2 | 55 -> 44 | 264 -> 199 | 0 | | 160 -> 122 |
| RES-04 (searchable) | 4 | 112 -> 94 | 236 -> 227 | 0 | | 87 -> 80 |
| BOOK-05 (searchable) | 10 | 18 -> 17 | 132 -> 129 | 20 | | 17 -> 17 |
| NEWS-06 (batch pipeline, 24 pages) | 24 | 4470 -> 3717 | not run on this path | not run | | 186 -> 155 |
| MISC-01 (catalog) | | | | | 330 number re-reads, 5 page reads | unchanged (tables code, not touched) |
| MISC-03 (index) | | | | | 1764 number re-reads, 3 page reads | unchanged |
| MISC-02, NEWS-05 | | | | | 4 and 1 page reads | unchanged |
| MAN-06 (redact, 6 pages x 2 variants) | 12 | | | | 153 pixel re-reads, 14 image, 13 verify | unchanged (15 per page) |
| FORM-04 (redact, 6 pages x 2 variants) | 12 | | | | 72 pixel re-reads, 9 image, 6 verify, 3 field detection | unchanged (7.5 per page) |
Findings: the headline pass is 82 to 92 % of all reads on the `ocr` and `searchable` paths (NEWS-02: 2564 of 2799 calls, 4 sizes per candidate line, about 130 candidate lines a page). The batch path runs only the column pass (186 chunk reads a page on these 5 files; it never runs headline, sweep or re-reads). Number re-reads (tables) are 99 % of MISC-01/03 and belong to the data agent; redaction re-reads are the sizes added in this round (3 reads per size per scanned page, only for images under 240 ppi).

### Cuts (both general, both with unit tests)
1. Staged headline reads (`display.ts`, option `staged`, default true): a line's sizes are read one at a time and the rest are skipped when the column pass's own reading leads the vote by more than the reads still to come (its 3.5 votes against 1 vote per size). Nothing else changes: same vote, same selection. Calls: NEWS-02 2564 -> 1625 (-37 %), NEWS-01 448 -> 274, MAN-03 416 -> 326, MISC-04 264 -> 199. A first version that also stopped when a display reading led took 2564 -> 1568 but moved NEWS-01 CER 0.0885 -> 0.0888 (punctuation of the kept spelling), so it was narrowed to the column-leads case; this one still gave 0.0888 on its own, see the note below.
2. Column chunks of 3 inches instead of 1.5 (`maxChunkIn` default 3, same cut rule at the emptiest row): NEWS-01 CER 0.0885 (staged, 1.5 in: 0.0888) -> 0.0704, every other OCR goal identical, column reads -27 % on NEWS-01 and -20 % on NEWS-02/RES-04. Measured with everything else held, each goal run separately: NEWS-02 0.3525 (2), MAN-03 0.6207 (2), MISC-04 0.5476 (2), RES-04 0.8571 (4), BOOK-05 1.0 (5) are the same to the last digit.
Tried and rejected: skipping empty column chunks. 19 of 107 chunks on a broadsheet come back empty but 12 of those have a few glyph-like marks and real short lines (page numbers, datelines) sit in blocks that look just as empty (0 glyph-sized marks, 3 to 39 components, 1 to 5 words read), so there is no safe trigger.

### Accuracy (harness, final code, no goal lower than before; scores identical)
| goal | before | after |
| --- | --- | --- |
| NEWS-01 CER | 0.0885 (3) | 0.0704 (3) |
| NEWS-02 | 0.3525 (2) | 0.3525 (2) |
| MAN-03 | 0.6207 (2) | 0.6207 (2) |
| MISC-04 | 0.5476 (2) | 0.5476 (2) |
| RES-04 | 0.8571 (4) | 0.8571 (4) |
| BOOK-05 | 1.0 (5) | 1.0 (5) |
| MISC-01 / MISC-03 / MISC-02 / NEWS-05 | 0.9545 (5) / 0.9201 (4) / 0.9091 (4) / 0.0 (1) | same |
| MAN-06 / FORM-04 | 1.0 (5) / 1.0 (5) | 1.0 (5) / 1.0 (5) |
(NEWS-05 is 1 both before and after; not this group's.)
Staged reads alone (chunks still 1.5 in) moved NEWS-01 by +0.0003 CER (two punctuation marks, "BUGS:" kept instead of "BUGS": a later size would have out-scored the column reading's spelling). With the 3-inch chunks the same goal is 0.0704, so the net is a gain; `staged: false` restores the exact old vote if that one mark matters.

### Seconds per page (noisy: the machine was shared; load average beside each figure)
- NEWS-06 batch, 5 files, 24 pages, MemoryMax 12G, one lane: before 8.58 s/page (load 13.6 to 18.8, 1622 user CPU s); after 7.97 s/page (load 9.4 at start, 14.6 at end, 1530 user CPU s). Calls 4470 -> 3717 (-17 %) but CPU only -6 %: batch cost follows the pixels read, not the call count.
- Harness latency per page, before (load 11 to 25) -> after (load 5 to 9): NEWS-01 30.9 -> 15.9, NEWS-02 19.4 -> 14.3, MAN-03 5.8 -> 3.3, MISC-04 7.6 -> 4.6, RES-04 4.4 -> 3.1, BOOK-05 3.4 -> 3.1. The load difference accounts for part of that; the call counts above are the load-independent number.
- NEWS-06 harness run on the final code: see the last line of this section.
- The recogniser interface (`OcrService.recognizeCanvas` and its word/box/confidence output, `OcrWorker`) is unchanged, so wp/ocr-trial can merge beside this.
- NEWS-06 harness run on the final code: 8.34 s/page (score 4, completion 1.0, deterministic), load average 4.5 at the start of the run and 14.0 at its end; round 3 official was 6.81 (quiet machine), so only the official quiet-machine run can say whether the cap of 5 is met.
