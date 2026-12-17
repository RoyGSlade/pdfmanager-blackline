# Fix round 4b: table group headers and header glyphs (branch `wp/r4-tables2`)

Goals: RES-01 (earn a 5 that survives the "spanning header label" cap), then MAN-02, MISC-02, NEWS-05, RES-05 as regressions. Harness numbers, one run each (`fx-t2-*`, not committed). Nothing in `eval/` touched.

| goal | before (round 4 main) | after |
| --- | --- | --- |
| RES-01 cell_exact_match | 5 (0.965, 221/229) | 5 (0.969, 222/229) |
| MAN-02 cell_exact_match | 4 (0.861) | 4 (0.861) |
| MISC-02 numeric_cell_rate | 4 (0.909) | 4 (0.909) |
| NEWS-05 row_recovery | 1 (0.0) | 1 (0.0) |
| RES-05 metadata_f1 | 5 (0.912) | 5 (0.912) |

## Header rows now emitted for the multi-level tables (RES-01)

Hover table (PDF page 12), expected (ground truth, 2 rows) vs got:

- expected row 0: `r/R | Twist | c | Sweep | 0.25c Position ΔX | 0.25c Position ΔY | 0.25c Position ΔZ | Airfoil`; row 1: `- | (deg) | (in) | (deg) | (in) | (in) | (in) | -`
- got `headerRows` (4 lines as printed): `'' '' '' '' | 0.25c Position x3 | ''` ; `r/R Twist c Sweep AX AY AZ Airfoil` ; `'' (deg) (in) (deg) (in) (in) (in) ''` ; `- ... -`
- got `header` (joined per column): `r/R -`, `Twist (deg)`, `c (in)`, `Sweep (deg)`, `0.25c Position AX (in)`, `0.25c Position AY (in)`, `0.25c Position AZ (in)`, `Airfoil -`

So the group label is present on all three columns it spans; before it was missing from both `header` and `headerRows`. Left: delta read as `A` (below). Airfoil table (3 header lines, no group): unchanged, correct.

## Attempts

1. **Diagnosis.** The Hover table is a picture on a born-digital page (13 text-layer words), read by the image-table OCR path (450 dpi, psm 6). Dumped the OCR words: the label "0.25¢ Position" is read fine (conf 82/95) as its own line directly above the header line. It was dropped because that line has one segment, so `findInRegion` does not count it as tabular and the run starts one line lower. `buildTable` had a `spans` structure for spanning header segments that was computed and never used (dead code, left alone).
2. **Group label detection (`groupLabelAbove` in `finder.ts`).** After the column edges are known, the line directly above the table is a group label when: gap to the first header line <= 0.9 text height; one segment, <= 6 words, not a "Table N / Figure N" caption, not the wrapped second line of a caption (checked up to 2 lines above), no sentence end punctuation, not starting lowercase; its x extent lies inside the table; it overlaps >= 2 column bands (>= 1.5 pt); and among the runs of overlapped columns the one whose centre is closest to the label's centre (<= 20% of the run width, label >= 35% of run width) is chosen. A centred label over three columns overlaps the outer two only partly, so overlap alone would give two columns; the centre test gives three. A label over all columns (a title) and a label over one column are not groups. The label becomes the first `headerRows` row (cell text in every spanned column, empty elsewhere) and is part of the joined `header` per column; the table box grows to include it. First version took the second line of the Airfoil table caption ("Radial Stations") as a group label over three columns (RES-01 0.965 -> 0.956, a new miss caught by looking at the output); fixed by the caption-wrap guard and the tighter gap. Unit tests: `src/engine/tables/__tests__/groupHeader.test.ts` (three-column, two-column, one-column, sentence, long title, wrapped caption, far-away label).
3. **Cent sign for c (product, fixed generally).** Tesseract read the italic "c" as `¢` (conf 0 for the lone one, and "0.25¢"). In a header, a lone `¢` or `<decimal>¢` is turned into `c` unless the table has money in it (`$ £ €`, cent/price/cost/dollar words); `(¢)` and `25¢` are untouched. Unit tests included. Header cells only; data cells are not changed.
4. **Delta read as A/X (reader, not fixed).** The bundled OCR language data is English only (`@tesseract.js-data/eng` 4.0.0_best_int), which has no Greek letters. The OCR output for the three delta columns is `AX`, `AY`, `AZ` at confidence 93-95: the engine is sure of a wrong letter, so no confidence rule can find it. A post-correction "A + axis letter = delta" would be a guess tied to this one table, so I did not add it. Fixing it needs Greek in the OCR language data (a download plus bundle size) or a stronger engine (Donaven's decision, related to the OCR trial). Same cause for `α Range` in the Airfoil table (not in my scope).
5. **NEWS-05.** No header problem is reachable: the finder still returns one 128-row junk table (headlines and column rules, see NOTES-FIX-data4 attempt 4); the ground truth's "header rows" are group lines such as `FOR JAPAN AND CHINA: | | FOR SAN FRANCISCO: |` and `ARRIVE | | LEAVE |`. Those are spanning labels like the Hover one, but the page needs a newspaper column detector first. Score unchanged (0.0, score 1). The new group rule does not fire on that page.

## Not done

- A spanning label that sits on the same text line as other header segments (a tabular line) is not kept as a group row: those words are still split per column by their centres (the old, unused `spans` data). No corpus table needs it; a fixture for it would be the next step.

## Rounds: what they taught

- **Why was the round needed?** The reviewer's ruling: a 5 on RES-01 needs multi-level headers kept, and the group label was dropped before the table was even built, by a line-run rule that only counts lines with two or more segments.
- **Why could it not have been right the first time?** The header looked "right" in the joined output; only a cell-by-cell comparison against the page picture showed the missing label. My first detector also passed a unit fixture but took a caption's second line on the real page (0.965 -> 0.956): fixtures made from my own idea of the page missed it.
- **What makes the next attempt a large step better?** Check each new header rule against every table's header rows on the real pages (print `headerRows` before/after for all tables in the goal, not only the score). The reader's character set is now documented as the cap for Greek letters; the next step there is a decision on language data or a stronger engine, not more table code.
