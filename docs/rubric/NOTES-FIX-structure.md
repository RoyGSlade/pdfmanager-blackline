# Fix round 2: structure (BOOK-04, BOOK-06, RES-03)

Measured with the official harness (`eval/run.py --goal <ID>`), before = phase2-full.

| goal | before | after |
| --- | --- | --- |
| BOOK-04 docx_fidelity | 1 (0.177; heading 0.04) | 5 (0.946; heading 0.92, structure 1.0) |
| BOOK-06 bookmark_f1 | 1 (0.0) | 3 (0.667: P 0.667, R 0.667, n=6) |
| RES-03 symbol_fidelity | 1 (0.22) | 2 (0.36) |
| MAN-04 (regression guard) | 4 (0.833) | 4 (0.833) |
| MISC-06 (regression guard) | 5 | 5 (link_validity 1.0) |

## Attempt log

1. Diagnosis BOOK-06 / BOOK-04. Looked at OCR lines (`outline` cache JSON) for the 4 BOOK files. Causes, all general:
   - Two-page spreads and two-column pages: heading white-space and centring were measured against the next line in y order, which belongs to the other column. Fix: columns from `findGutter` (moved to `outline/lines.ts`), neighbours and margins per column.
   - Line height from the OCR box is inflated by one tall letter (13.5 vs 6.6 for a normal heading). New `StructLine.size` = median word height; used for relative size and size classes.
   - Titles set on several lines ("National Electrical Development / and / Its Effect ...", cover pages in spaced capitals) never scored as one unit. New `stackHeadingLines`: tight stacks of same-style lines, wrapped headings ("Cor-" + "rective"), and on sparse cover pages capitals set well apart. A trailing "By"/"and" line is not part of the title; a line under "By ..." is a byline (penalty).
   - Ornament noise next to a heading ("Cl LIST OF GRADUATES. OY,") dragged line confidence under the 78 gate: `trimNoise` drops weak short words at the ends of a scan line.
   - A noisy cover page was thrown out as a "garbage page" (mean confidence 46): `isGarbagePage` now accepts a page with 6+ confident words.
   - White space in small type with tight leading: a gap of 1.5x the column's line pitch counts as space above/below.
   - Levels: sizes within 20% are one class (OCR jitter), "Introduction"-type words only force level 1 when they are not in the style most headings share.
   - "L. O. HOWARD" read as roman numeral L plus heading: initials excluded.
   BOOK-04 0.177 -> 0.742 -> 0.946 after attempt 2.
2. DOCX/TOC now share `collectHeadings` (running-title and repeat filters, fallback title). Fallback title = the stacked top block of the first page (a letterhead), so a handwritten letter still gets a Heading instead of a flat blob. BOOK-04 0.742 -> 0.946.
3. RES-03. Diagnosed which of the 50 tokens could match at all. Text-layer maths already survived; what failed was typesetting: `[ p1 , p2 ,..., pn ]` vs the expected `[p1, p2, ..., pn]`, hat glyphs left as a separate `ˆ` (`J ˆ` instead of `Ĵ`), `∑` (U+2211) vs `Σ`, symbol and description of a nomenclature row split into two paragraphs, OCR "3 x10" for "3 ×10". Fixed by: tight-join rule for brackets and punctuation, ", ...," repair, accent glyph joined to the nearest letter (NFC), ∑->Σ and ∏->Π and micro sign -> mu, `mergeDefinitionRows` (3+ aligned two-part rows in one column become one paragraph each), scan-only "x10" -> "×10". 0.22 -> 0.34 -> 0.36.
4. Tried and dropped: re-reading equation crops with Tesseract at 300-500 dpi, psm 4/6/11. Subscripts still come out as "T," / "Ty": no gain. Re-OCR of the PROGRAMME ornament heading on a cover page gives conf 1-8: not trustworthy, not used.

## What is still wrong (said plainly)

- BOOK-06: one GT heading (an ornamental PROGRAMME banner) is not read by OCR (conf under 10 at any dpi/psm). A circular's stamp ("STATE PLANT BOARD") and the masthead are returned as headings; the stamp is a false positive that a layout model might reject. F1 0.667 on n=6 is LOW-N: one item moves the score by a whole band.
- RES-03 1994 scan (22 tokens, 2 hit): equations on a scan are pictures plus Tesseract text that cannot read sub/superscripts or the dotted m. This is capped by the bundled OCR engine, not by segmentation: 18 reachable tokens need a maths-capable recogniser (pix2tex-class model or an optional local engine). Product decision for Donaven.
- RES-03 harness problem (evidence, not worked around): `tc_res_03.py` compares `it["text"] in norm_text(docx_text)`; norm_text applies NFKC to the output but the GT text is raw. 14 of 50 GT tokens contain characters NFKC rewrites (ᵀ -> T, ⁻¹ -> -1, ² -> 2, ³ -> 3, ℓ -> l, ⁵ ⁶) so they can never match, whatever the DOCX holds (`y = [y1, y2, ..., yN]ᵀ`, `PSE = Ĵ/N + σo² n/N`, `0.008 m³/s` ...). With perfect output the ceiling is 36/50 = 0.72. Fix is to NFKC the GT text too (or compare both sides raw). Also bars drawn as vector lines (ȳ, c̄) are not in the text layer, so are lost.
- Stacked fractions are still linearised without the bar ("n J" for Ĵ/N); no gain on this GT (those tokens carry ²), so not built.

## Round questions

- Why was the fix needed? BOOK-04/06 scored on small scanned booklets and OCR'd magazine spreads; the heading detector had only been tuned by eye on large single-column manuals. RES-03 text was kept but not typeset.
- Why could it not have been right the first time? The corpus pages are small (280 pt wide), two pages per image, ornamented, with OCR heights that one tall letter distorts. None of that was in the WP4 sample files; there was no ground truth to tune against until the harness landed.
- What makes the next attempt a large step better? A dump tool per page (line text, size, confidence, signals) is now the first thing to run: every miss here was visible in one listing. Next: contents-page chaining to add missed chapters, a layout-model headline source (WP2 blocks) behind `blocksHeadingSource`, a maths recogniser for scan equations, and an NFKC-consistent RES-03 comparison.
