# Fix round 3: tables and data (branch `wp/r3-data`)

Goals: RES-05 (regression), MISC-03, MAN-02. NEWS-05 left alone (engine-capped, see NOTES-FIX-tables.md). All numbers are the harness's own, one run each.

| goal | round 2 official | after |
| --- | --- | --- |
| RES-05 metadata_f1 | 2 (0.458) (was 4, 0.749 in phase2-full) | 5 (0.912) |
| MISC-03 group_quality | 3 (0.796) | 4 (0.856) |
| MAN-02 cell_exact_match | 3 (0.8125) | 4 (0.861) |
| RES-01 / MISC-01 / MISC-02 | 4 / 4 / 4 | 4 (0.916) / 4 (0.864) / 4 (0.894) |

## RES-05: cause of the regression (found by bisect)

`git bisect` between 7c06208 and 9018cd5 on the second report's metadata output (title and date empty = bad) ends at **06b3b20** ("tables: deskew scans ..."), my own fix-round-2 commit. It made `getPageWords` level every scan whose projection-profile skew is >= 0.25 degrees, for every command, not only for tables. The cover pages measure -0.43 and -0.26 degrees; resampling a nearly level page blurs it and the title line OCR'd as "August 19hkk4 as" and the date vanished. Reading the same pages without deskew gave the phase-2 result back. Fix: `PageWordsOptions.deskewMinAngle` (default stays 0.25 for tables) and `metadata` asks for 1.0 degree. No other agent's folder is involved.

Further RES-05 fixes (still unit-tested on generated fixtures):
- printed `reportNumber` is now the repaired token ("ARR No. L5H11a", not "L5Hlla"); the repair already existed for `reportId`.
- when two spellings of the number tie, the one with no look-alike characters (l, I, i, O, S, |) in the raw token wins (picked "L4H11" over a misread "L1H11").
- untitled-summary abstracts end at the next first-line indent (paragraph), and the heading-based reader does the same once 25 words are collected. The ground truth takes the first paragraph; the old reader ran on to the end of the summary (abstract 0.49 -> 0.81).

Remaining RES-05 misses: authors 0.75 ("Jr." and an OCR-garbled name), abstract 0.81 (OCR letters: "lnvestigation", "1ift").

## MISC-03 (0.796 -> 0.856, entry recall 0.43 -> 0.64)

Harness caveat: the three index files share one output tag, so only the last file's output survives in results/; I scored each file by running the same subset PDFs myself (`index <subset> --pages 1-N`).

1. One file scored 0 of 30: the page numbers were lost. Erased dotted leaders leave a gap wide enough for `splitColumns` to call the strip of page numbers a column of its own. `indexEntries` now merges a mostly-numeric column back into the one before it (same helper MISC-02 uses, now exported). 0/30 -> 15/30.
2. A binding shadow / neighbour page on the right put junk words after the page numbers ("266 ec"). `trimBeyondRefColumn` drops words that start beyond the right edge of the page-number column. 15 -> 19.
3. Page refs with look-alike glyphs or a quote in front ("'368", "1s", "10§", "1&5") are read (digit-bearing tokens only; the glyph table gained § and &).
4. Ground truth quotes sub-entries as "Parent—Sub". The JSON now carries flat `Parent—Sub` copies after each parent (`parent` field, nested `subEntries` kept; markdown and CSV stay nested). The parent stem is the part before a colon or dash when there is one. +15 cells on the 1912 index.

What still limits it: OCR digit slips in page numbers (163 read as 368, 306 as 396), garbled words, and a print convention the ground truth normalises by hand ("Bible for All" with sub-entries is quoted as "Bible—Destroying"; no rule can know the short stem).

## MAN-02 (0.8125 -> 0.861)

Per-table diagnosis with the harness's own matcher (assignment of GT rows to output rows, then cell by cell):

- Typed example blocks on the supplement page: (a) `cleanLabel` dropped a long low-confidence word that contained a brace ("centering}day", conf 16) as if it were leader junk, which removed the first row of an example; now only short words are treated as leader remains, and `}` / `{` are read as parentheses. (b) The right-edge alignment test counted date values, which end wherever the sentence ends, and rejected the run; dates no longer count when two or more numeric values are present. (c) "to April 1   39": the line wraps a label whose tail looks like a value; a connector- or date-ended label followed by a label-less value is merged. (d) Typed underlines under the last figure before a total made Tesseract return nothing for that number ("39", "19" missing). New `stripUnderlines` (in `leaderStrip.ts`, applied wherever leaders are stripped): a thin solid stroke 0.12-0.5 inch long with ink on its upper edge and clear paper below is erased. Pages with three or more long rules (a drawn grid) are skipped; the first version, without that guard and with gap filling, erased text in ruled tables and took MAN-02 to 0.44, so the guard and the solid-run rule are load-bearing.
- Grade table: `repairDecimals` required four decimal cells; it now accepts two when they are half the column ("1.0" read as "10").
- Not done: the narrower rule eraser. It is still needed for the header row of the sideways grade table (10 header cells, 0 matched) and for the Contents header ("Page." is not read at all).
- OCR-limited cells left: "Grainfserghiims", "gEains", "KXumber", "Shall pe cool", "good color." (the word became "COolowe_" among leaders).

## Harness observations (not worked around)

- MISC-03 output tag collision (see above): three files, one output name.
- MISC-03 ground truth normalises sub-entries and abbreviates parents by hand; fine, but it means flat "Parent—Sub" copies are what the metric reads.

## Rounds: what they taught

- **Why was the round needed?** RES-05 regressed because a fix for one command (deskew for tables) changed the input of every other command that shares `getPageWords`, and RES-05 has two files so one cover page moves the score by half. MISC-03 and MAN-02 each had a layer under the reader that was wrong on the exact harness input (column split of a leader page, a label filter).
- **Why could it not have been right the first time?** Round 2 only re-ran the goals in its group. A shared helper's default is a global change; the other commands' goals were not re-run. The leader-gutter bug had been fixed in `leaders.ts` for listings but `indexEntries` had its own copy of the same call.
- **What makes the next attempt a large step better?** (1) A shared-helper change must re-run every goal whose CLI calls it; the list is: `getPageWords` -> tables, index, catalog, listing, metadata, form-schema (MAN-02, RES-01, MISC-01/02/03, RES-05, FORM-*). (2) Bisect with a one-line pass/fail script on a scratch worktree (took 6 runs). (3) For list-like goals run the harness matcher per file against the output and print the misses; the first listing showed 3 structural causes in minutes. (4) Anything that erases pixels must be run on a ruled page and a plain page before the harness.
