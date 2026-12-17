# WP1 notes: imaging, OCR quality, searchable PDF, clean, recover

Branch `wp/imaging`. All numbers are "measured (own check)" on this machine (16 cores, 2 OCR workers
unless noted), one run each, on a few pages only. They are NOT harness scores. Ground truth for CER
is my own reading of page crops (images read by the builder of this feature: weaker than the rule
"someone else reads them"; the harness ground truth should replace it).

## What exists
- `src/engine/imaging/`: gray toolkit (`gray.ts`), deskew by projection profile (`skew.ts`), paper/bleed-through
  normalisation, Sauvola, despeckle, rotate (`ops.ts`), column finder behind the `ColumnSplitter` interface
  (`columns.ts`: recursive XY-cut, plus `layoutColumnSplitter` adapter for WP2's `splitColumnsFromImage`),
  code-aware post-correction (`postcorrect.ts`), column-aware OCR (`ocr.ts`, `runOcr.ts`), clean output (`clean.ts`).
- `src/engine/searchable/`: content-stream scanner that cuts hidden (render mode 3) text objects, text-layer writer
  (`makeSearchable`), unreachable-object garbage collection.
- `src/engine/recover/`: `recoverPdf`.
- CLI: `ocr`, `searchable`, `clean`, `recover` (see `docs/rubric/CLI-WP1.md`, `cli/README.md`).
- Tests: `src/engine/imaging/__tests__`, `searchable/__tests__`, `recover/__tests__`, `cli/wp1.test.ts` (generated fixtures only).

## Measured
OCR text quality (CER vs my transcription of one ~300 character column crop, `ocr --format words`):
- Hawaiian Gazette 1896-04-14 p1, body column: 2.7% (7.2% at 208 dpi, 5.5% at an earlier setting: one crop is noisy; the auto dpi now snaps to 200).
- Oakland Tribune 1898-11-25 p1, body column: 10.2% (range 10 to 17% over settings). Missed small-cap words and some thin print.
- Honest read: NEWS-01 likely lands around anchor 3 to 4 (CER 3 to 10%), not 5. Not claimed as >= 4.
- WP2 splitter (`--splitter layout`): Hawaiian 2.5%, Oakland 34.6% (full-height columns swallow headline blocks). Kept as an option; XY-cut stays default.
- Tuning log (Oakland crop): PSM 4 beat PSM 6 (6% vs 9% on a tight crop; 10.6% vs 26.4% in the pipeline); upscale target 22 px glyph height beat 30 (30.6%); despeckle hurt on thin 1-bit print so it is off by default; chunk height 1.5 in beat 3.5 and 1.0.
Skew: `estimateSkew` within 0.05 to 0.1 deg on synthetic pages (test); residual after levelling < 0.5 deg (test).
Codes (MAN-03): one page (CAT11098984033 p3) checked by eye: 6 of 8 code-like tokens exact before the `=` to `-` rule, 7 of 8 after (miss: "AUX. 1" read "AUX, 2"). Tiny sample; the 95% target is not demonstrated.

Searchable PDF (`searchable`, size ratio is whole file, only some pages processed; SSIM is pdfium render of processed pages at scale 1, original vs output):
| file (pages) | size ratio | SSIM | time |
| --- | --- | --- | --- |
| oakland-tribune 1898-11-25 (1-2) | 0.976 | 1.0, 1.0 | about 30 s/page, peak RSS 1.5 GB |
| hawaiian-gazette 1896-04-14 (1-2) | 0.977 | 1.0 | about 22 s/page |
| portsmouth 1894-06-05 (1-2) | 0.977 | not run | about 26 s/page |
| gospelwoeslents (20-24) | 0.978 | 1.0 x5 | about 1.2 s/page |
| heandshe (20-24) | 0.973 | 1.0 x5 | about 1 s/page |
| nasa_19730022970 (1-5) | 0.997 | 1.0 x5 | about 5 s/page |
| sim_dial_1906 (all 7) | 0.995 | 1.0 x7 | about 5 s/page |
Size ratio is below 1.1 because the rewrite drops the old hidden layer, unused fonts and compresses. pdffonts shows `Helvetica` (not embedded) for the new layer; pypdf and pdftotext extract the text; page text comes out in block (column) order. Phrase recall against the file's own old IA layer is not a usable proxy (that layer is itself poor: 11 to 27% "agreement" on newspapers, 85% on NASA p1-5); not reported as a score. Visual check of sim_dial p3 shows our text matches the page.

Clean (`clean`, SSIM of rendered pages vs original, scale 0.8): manualinterior (94 pages) min/mean 1.0, ratio 0.984; nationalforest (25 pages) 1.0, 0.986; nasa_20030000845 (12 pages): with the first default (1 deg) one page was re-rastered at SSIM 0.72, so default min-skew is now 1.5. Level pages keep original image bytes; MRC/layered pages are untouched. Figures are never thresholded; `findFigureRegions` reports regions (tested on synthetic input; on the manual page 2 it finds 1).

Recover (28 of 30 files in `corpus-damaged/` yield a PDF that opens in pdfinfo and pypdf; 655 pages kept of 790 in the full files):
- 202 pages structurally complete, rebuilt page tree; for IA, sim_dial, Hawaiian, Oakland, Portsmouth, FM16-100, NASA files the rendered pages match `corpus-full` at SSIM 1.0 (pages after a dropped middle page shift index).
- 453 pages rebuilt from page images in the six Google Books style files (all page objects were after the cut). Page size is a guess (JBIG2 at 600 dpi, others 300) and text/hidden layer is lost: documented, reported as `pagesRebuilt`.
- No whole page in 2 files (FM17-71, nasa_20250000680): content streams sit after the cut. nasa_20250004156 keeps 1 page: pages whose fonts were cut off are dropped, since their text could not draw.
- Pages are ordered by the surviving page tree, else the Linearized dictionary (/O first page), else file order.

## Dead ends and gotchas
- Headline separation by large components (`separateHeadlines`) fragments mid-size headlines; left in, default off.
- Strict full-height vertical gutters never split newspaper pages (headlines cross gutters); fix: 7% blank tolerance plus "no column split in bands shorter than 1.2 in".
- `PDFPage.node.newFontDictionary` renames the tag; write the font entry into Resources/Font yourself.
- pdf-lib has no GC: `dropUnreachable` removes orphaned objects (old fonts) after edits.
- `PDFParser.parseDocument()` throws at a cut end but its context already holds every object read.
- The shared scratchpad dir is written by other agents (scripts overwritten, files deleted): use your own subfolder.

## Not done / limits
- Searchable font is non-embedded Helvetica (WinAnsi only; other characters are folded or dropped): not strict PDF/A.
- Text in the layer follows block order, not true article order; skew tilt is applied per page only.
- `clean` drops a hidden text layer on re-rastered pages and skips /Rotate pages; no JPEG for color pages (color single-image scans are rendered to gray if skewed).
- OCR speed on a broadsheet is 20 to 30 s/page with 2 to 3 workers.
- Round lesson: preprocessing helped less than choosing the PSM, chunk height and reading resolution; measure those first next time.

## Model change requests
None needed (model.ts untouched). `PageText.groups` is an additive option of `makeSearchable`.
## New dependencies
None.
