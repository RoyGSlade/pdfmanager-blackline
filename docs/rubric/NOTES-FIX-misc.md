# Fix round 2: misc group (MAN-06 redaction, NEWS-06 batch speed, CLI parser)

## 3. CLI boolean flags
Cause: `parseArgs` knew four value-less flags (json, help, quiet, force); every other `--flag` took the next word, so a bare `--resume` or `--merge` before the folder swallowed it.
Fix: `CliCommand.booleanFlags` (declared per command, 25 commands), `parseArgs(argv, booleanFlags)`, and `batch` also adds its inner command's flags. `--no-x` and `--x=value` still work. Tests: `cli/lib/args.test.ts` (parser + every documented bare flag is declared) and a batch run with `--resume` before the folder in `cli/cli.test.ts`.

## 1. MAN-06 (redaction)
Measured before (fx-misc-0, official wiring): score 2, redaction_score 0.579. Text variant of the 140-page handbook: CLI refused (exit 1). Scanned variant: leaks of 2 terms (`SPECIAL WARFARE`, `FIELD ENGINEERING AND DEMOLITIONS` by OCR; `TROPICAL...` in an image).

Diagnosis (by looking at the pages, not by tuning):
- The "text" handbook pages are MRC scans (a JPX picture plus a JPX picture with SMask, 765x1260 px) with no text layer, and the content is a small area in the middle of a big page. The refusal was a TRUE positive of the proof: the redaction found 0 matches (its page-wide OCR read at 200 dpi returned 3 words for the cover), so nothing was removed, and the image check then read the full-resolution pictures and found the terms. Fail-closed worked; the finder was the weak part.
- Scanned variant: the finder found most words but missed some (OCR misreads on a blurry 125 dpi scan), and the harness's OCR read them in the output.
- The proof's own page OCR was weaker than the harness's, so some misses only showed later.

Fixes (src/engine/redact/):
1. `pixelocr.ts`: render the page once, crop to where the ink is, read in three layouts (psm 6, 11, 3); every pass is kept. Page 1 of the handbook: 0 -> 6 of 14 terms found by one read.
2. `matching.ts`: keywords read from pixels are also matched approximately (`approxFind`, budget floor(0.3 * length), keywords of 5+ letters only; numbers and regexes stay exact), and the misread words are covered. It can cover a similar neighbour word: the safe direction. Near-miss text is not added to the leak literals.
3. `verify.ts`: the proof's OCR also reads the content area in the same three layouts. The proof is stronger, not weaker; nothing was relaxed and fail-closed is unchanged.
4. `redact.ts`: `redactPdf` runs the redaction again (max 3 rounds) on the rejected output when the only leaks are page-OCR leaks: round 2 reads round 1's render, so what the proof saw is now found and covered. The final proof is the same proof; a result that still fails is not written. (Found on the second variant file: "Militia Affairs" was read by the proof on the render but not by the finder on the source.)
Tests: `src/engine/redact/__tests__/fixround2.test.ts` (approximate matching, ink box, small text on a big scan page gets removed and verified).

Measured after (fx-misc-2): score 3, redaction_score 0.947 (leak_free 1.0 both variants; scanned hit_recall 1.0; text hit_recall 0.947 = 2 of 38 terms, `COMMUNICATIONS` and `WEAPONS` in the table of contents of the blurry handbook scan, not covered). Band 4 needs 0.95, 5 needs 1.0.
Why the last two remain: the bundled OCR cannot read them at all in any pass (reads "WEAPRHE", and the COMMUNICATIONS line is garbled beyond the fuzzy budget; the enhanced OCR path and 100-400 dpi were tried, no better). This is the bundled OCR engine's limit on that scan (about 125 dpi source, JPX MRC), not preprocessing of the redaction. A bigger bundled model (or an optional local engine) would be the product decision; it is Donaven's call. The page is not left readable: the original pixels are replaced, the proof reads the output; a term the OCR cannot read in the source and cannot read in the output is not provable either way, which is what the harness's hit check shows.

## 2. NEWS-06 (batch speed)
Measured same input (24 pages: the 5 NEWS-06 newspapers), `pipeline`, default steps, outputs compared with `diff -r` (excluding timing.csv/run-log.json): byte-identical in all three runs.
The machine was heavily shared during every run (load average 6 to 35 on 16 cores, other agents running), so absolute seconds are inflated; the three runs were back to back under similar load.

| run | workers / threads | s/page | CPU % |
|---|---|---|---|
| before (HEAD) | 2 workers, pages one by one | 39.1 | 165 |
| pages in a pool, 8 workers | 8 | 20.05 | 359 |
| pages in 6 threads, default (12 workers) | 12 | 12.6 | 617 |

Profile of one broadsheet page (150 dpi, 149 blocks): page preparation on the main thread is about 8 s (of which PNG encoding of blocks 3.5 s); OCR of the blocks is the rest, about 35 CPU-seconds. With one thread the preparation is a serial floor, which is why 4 to 15 OCR workers alone scaled only 17 -> 13 s. Hence:
- `cli/batch/ocr-pool.ts`, `ocr-thread*.{mjs,ts}`: pages are read in up to 6 threads, each with its own PDF handle and OCR readers (2 per thread at the default); results come back in page order. A custom column finder (`--splitter layout`) and single-page runs stay on the old in-thread path. Time budget per page is per thread: a page over budget stops its thread and a new one starts.
- Default `--workers` is now from the machine: all cores but one, at most 12, and no more than free memory / 600 MB (floor 2). It was 2, max 4. `pipeline` and `archive` take 1-16.
- The harness does not cap workers (it passes none); tc_news_06 measures the whole CLI wall time over total pages.
- Not done: render caching and skipping blank regions: the 100 dpi evidence render is 0.3 s/page and blank blocks are already skipped by the column finder / ink-share check; neither moves the number.

Honest verdict: total CPU is about 75 CPU-seconds per page under this load (1840 s user for 24 pages), so even perfect use of 15 cores is about 5 s/page; getting under 5 s/page needs less CPU per page, not more parallelism. On an idle 16-core machine I expect roughly 6 to 8 s/page (not measured idle: the machine was never idle). A score of 5 is not shown by these runs.
Requests for the OCR owner (src/engine/ocr, src/engine/imaging, src/engine/platform): (a) the node platform encodes every block as PNG synchronously (`toBuffer('image/png')`, 3.5 s of 8 s page preparation); pass raw pixels or a low compression level to tesseract.js; (b) 149 blocks per broadsheet page (1.5 inch chunks) each pay a tesseract call: bigger chunks measured worse for accuracy, so per-call overhead is the thing to cut (reuse one worker image per column); (c) normalizeBackground / suppressBleed / deskew are JS loops over the whole page: typed-array tight loops or skipping deskew when the first estimate is under threshold.

## Attempt log
- parser: declared flags per command; 5 + 1 tests.
- MAN-06 round A: ink-crop + 3 passes + fuzzy: scanned leaks gone, text variant no longer refuses on the handbook; a new refusal appeared on the second file (proof saw "Militia Affairs", finder did not): score 2 (0.632).
- MAN-06 round B: re-run when only page-OCR leaks remain: 0.947, score 3.
- NEWS-06: pool of pages (20.05 s/page), then threads (12.6 s/page), outputs identical.

## Round questions
Why was the fix needed: the redaction finder read scans the way the proof's old page-wide OCR read them (one size, whole page), and the proof's image check, which reads pictures at their own size, saw what the finder never did; separately the pipeline used 2 OCR workers on a 16-core machine with one JavaScript thread preparing pages.
Why it could not have been right the first time: the old fixtures were clean, text-layer or full-page scans; the corpus pages are small low-resolution content on large pages, and no unit fixture measured how much of a page's words the finder reads versus the proof. Speed was measured per page at 2 workers only, so the serial preparation floor never showed.
What makes the next attempt a large step better: `fixround2.test.ts` now has a small-text-on-big-page scan; the finder and the proof share `readPixels`, so they cannot drift apart again; the re-run loop closes any remaining gap between them. For speed, the profile (8 s prep + 35 CPU-s OCR per page) says the next step is CPU per page in the OCR path, listed above as requests, not more threads.
