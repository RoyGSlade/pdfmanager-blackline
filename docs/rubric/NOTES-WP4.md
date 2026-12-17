# WP4 Structure and rebuild notes

Goals: BOOK-04 (editable DOCX), BOOK-06 (bookmarks), MAN-04 (section split), RES-03 (technical paper rebuild), MISC-06 (index viewer).
Commands and flags: `docs/rubric/CLI-WP4.md`. Code: `src/engine/outline/`, `src/engine/split/`, `src/engine/docx/`, `src/engine/viewer/`, `cli/commands/{bookmarks,split,docx,index-viewer}.ts` (plus the non-command helper `cli/commands/wp4-common.ts`).

## What exists

- **Page source** (`outline/pageSource.ts`): per page decides `digital` (the PDF's own text layer), `scan` (OCR) or `blank`. A page where one picture covers 60% or more of it is a scan, found by walking the pdf.js operator list with a transform stack. For scans the old hidden text layer (Internet Archive, Google Books) is never read: text comes from OCR only (`maxWorkers` 2). OCR resolution is automatic per page (render about 1700 px wide, 150 to 300 dpi), so a small book page gets more dpi than a letter page.
- **Lines** (`outline/lines.ts`): words to lines with height, bold/italic (born-digital, from font names), column-aware splitting at wide gaps, sub/superscripts kept on their line for born-digital math.
- **Furniture** (`outline/furniture.ts`): running headers/footers (fuzzy repeat across pages) and printed page numbers, smoothed to follow `physical + offset` (longest increasing run, OCR slips dropped, gaps filled).
- **Headings** (`outline/headings.ts`): scored heuristic behind the `HeadingSource` interface (see "WP2 hand-over" below). Signals: CHAPTER/PART/SECTION + number, structural words (Preface, Index...), roman and decimal numbering, capitals, relative size, bold, white space above and below, centring, isolated title-case line before body text. Penalties: sentence-like, commas, low OCR confidence, digits. Garbage pages (OCR confidence under 60 or under 12 words), contents pages, and (in a scanned book) the scanner's own born-digital cover pages are not heading sources.
- **Bookmarks** (`outline/bookmarks.ts`): nested outline with pdf-lib, input never mutated, destination `/XYZ` at the heading on unrotated pages and `/Fit` otherwise. TOC JSON beside it. With no headings found, one entry (the title line of the first page) stands in and `fallbackTitleOnly` is true.
- **Split** (`split/`): `planSections` makes contiguous, non-overlapping ranges that add up to the page count (front matter section for pages before the first heading; one section per page start); `checkCoverage` is the harness check. PDFs via pdf-lib `copyPages`, Markdown from the flow blocks with a metadata header.
- **Flow builder** (`docx/flowBuilder.ts`): reading order (two columns left then right, full-width lines split the bands), paragraph breaks by typical line pitch / indent / short last line, de-hyphenation, block quotes (indented both sides, not hanging indents), footnotes (small marked lines in the bottom third, linked to the marker in the text or to the end of the page's last paragraph), tables (3+ aligned columns over 3+ rows), figure captions, pictures (born-digital pictures from the operator list; on scans, ink found in text-free bands), cross-page paragraph joins.
- **Math** (`docx/math.ts` + flow builder): born-digital equations stay Unicode (Greek, operators, real sub/superscript runs in DOCX, `_{}`/`^{}` in LaTeX in the Markdown). An equation made of stacked parts (fractions, sums with limits), or on a scan, is cropped as a PNG with the placeholder `[Equation N]` (N = the printed number when read, else next free number). For born-digital stacked equations the linearised text is kept beside the picture so the symbols are not lost.
- **DOCX writer** (`docx/writer.ts`): OOXML written directly, zipped with fflate with fixed times (byte-identical across runs). Styles Title, Heading 1-3, Quote, Caption, Equation, Footnote Text, Table Grid. Real footnotes, inline images, tables, `vertAlign` for sub/superscripts.
- **Viewer** (`viewer/`): one HTML file, JSON data inline, filter on input (all words must match, no debounce), first 400 matches rendered with the true count shown, `#pN` anchors for every page, index lines like "Smith, John, 34, 56" parsed into references (linked only when the printed number maps to a page of this file).

## Measured (own check) on this machine, 16 cores, OCR with 2 workers

All numbers are from one run unless said; "measured (own check)".

- **Cold read, scans:** 32-page staff manual, `split --format pdf`: wall 54 s, peak RSS 865 MB. OCR read alone of the 118-page air service manual 221 s, of the 109-page catalogue 268 s (sequential runs, automatic dpi). A cached re-run of any command on those files takes 1 to 40 s (the 40 s is the 118-page `split --format both`: PDF copying plus picture crops).
- **Born-digital:** 7-page NASA paper `docx` 1.9 to 3.0 s, peak RSS about 610 MB.
- **"Done when" runs, all exit 0:** `docx` on the 4 BOOK-04 / RES-03 sample files; `bookmarks` on the 2 BOOK-06 files; `split` on the 2 MAN-04 files; `index-viewer` on the 2 MISC-06 files.
- **DOCX open checks:** 4 of 4 open in python-docx (headings/paragraph/table/image counts read) and convert with `soffice --headless --convert-to pdf`. NASA 1998 paper: 8 Heading 1, 252 italic runs, 70 subscript and 29 superscript runs, 12 equation pictures; looked at the LibreOffice render of page 3: headings, italic/bold maths letters, sub/superscripts and numbered equation (1) read correctly.
- **Math symbol preservation (NASA 1998 paper, born-digital):** Greek and operator characters found in the source text layer vs in the DOCX text: 93% kept (222 of 237 counted symbols incl. alpha 103/116, beta 52/52, delta 45/47). Before the "keep the linear text beside the picture" change it was 19% (the rest only in pictures). 23 equation blocks found for about 16 numbered equations: 11 as text/LaTeX, 12 as pictures; some are false positives (nomenclature table rows and plot axis labels).
- **Bookmark targets, independent source:** for the 3 sample files whose input already carries a text layer (the 1994 and 1998 NASA papers, the 1922 electrical book) the bookmark title appears (rapidfuzz partial ratio at least 80) on the target page of the input's own text layer for 27 of 27 bookmarks in the two NASA papers and 7 of 8 in the book. The other scans have no text layer, so there is no independent text; by eye on page renders of the staff manual (6 bookmarked pages) 6 of 6 headings were on the bookmarked page; one chapter heading on page 22 was missed at that time ("XIV", comma penalty on an all-caps heading; fixed, now found).
- **Split coverage:** 118 of 118 and 32 of 32 pages, no orphans, no overlaps, PDF page counts from the written files add up (checked by reading the output PDFs with pypdf). 8 sections for the air service manual (front matter, title, contents, preface, Part I intro, Chapters II to IV), 13 for the staff manual.
- **Viewer smoke (Playwright, Chromium):** 2 of 2 files: 0 console errors, 0 failed or external requests, filter changes the row count ("the": 552 of 2208, 181 of 472; nonsense: 0), 809 of 809 page links point at an existing `section#pN`, clicking a page link sets the hash.

These are not harness scores. The corpus has no ground truth for headings yet; precision and recall of the headings are unmeasured.

## What does not work (said plainly)

- **Italics and bold on scans:** not detected. Tesseract's italic flag is dropped by the platform layer and there is no font on an image. DOCX from a scan has no emphasis runs; born-digital text does.
- **Handwriting:** the 1882 letter (BOOK-04 sample) reads as noise; the DOCX has a few garbage words. That is OCR, not structure.
- **Recall of headings in OCR'd books** is partial: the staff manual finds 13 of its 14 chapters plus appendices; the air service manual finds Part I and Chapters II to IV but not the sub-headings. Several chapter headings on one page produce one section in `split` (bookmarks keep all of them).
- **Precision on picture-heavy scans** is weaker: photo captions in capitals sometimes show up as level 2 or 3 headings in the violin catalogue (29 bookmarks, most are catalogue entry names).
- **Printed page numbers** jump where plates are interleaved; smoothing can fill a gap with a wrong number across such a jump. They are metadata only; physical page targets do not depend on them.
- **Rotated pages** (a landscape map on a portrait page) are read as noise by OCR; no orientation detection.
- **Tables:** only text tables with 3+ columns; no ruled-line detection and no merged cells. Two-column tables are not found (they look like two text columns). Cell text with sub/superscripts can land in the wrong cell.
- **Figures on scans:** a figure is any text-free band with 3% ink and at least 6 body lines of height; maps and plates are found, small inline figures are not.
- **Equations on scans:** always a picture (OCR cannot read maths); the placeholder number comes from OCR of the "(n)" tag.
- **Cut-off files** (`corpus-damaged`) are refused with the platform's plain error (exit 1); no salvage here (WP1).
- The contents page is excluded as a heading source but not yet used to add missed chapters (see below).

## Dead ends and lessons (rounds that taught something)

1. **Running-header matcher ate chapter headings.** Fuzzy matching "CHAPTER I" and "CHAPTER II" across pages flagged them as a running header. Why it was needed: I added "first two rows of a page" as header candidates because scans have wide margins. Why not right the first time: the unit fixture was written after the matcher. Fix: chapter/part/section lines are never furniture, and a repeat needs 3 or more pages (2 for docs of 4 pages or fewer). Next time: write the generated-book test first.
2. **Numeric table cells looked like page numbers.** The same rank rule marked the last two rows of a table ("4", "9", "12") as page numbers and dropped the table. Fix: rank-based candidates must stand apart from the body; only the fixed 13% / 88% zone accepts bare numbers without that.
3. **Columns merged into one line** because the split gap was 2.4 line heights; two-column papers interleaved. Gap is now about 1.25 line heights.
4. **Symbols dropped** by a filter meant for OCR noise (`=`, `+`, brackets). Born-digital text now keeps every word; OCR drops marks that carry no letter, digit or math sign.
5. **Sub/superscripts became their own lines** until rows were grouped by baseline for full-size words first, then small words attached to the nearest row (`groupDigitalWords`).
6. **Paragraph per line on double-spaced pages**: breaks now compare top-to-top distance with the page's typical pitch, not the line height.
7. **Heading level by size jitter**: OCR heights differ by a pixel or two; levels now use coarse classes (larger, slightly larger, same) plus caps and bold.
8. Matching `Math.min(a, b)` type slips and a few template-literal bugs in the HTML viewer (a `${` inside a regex character class) were caught by `tsc` and the jsdom viewer test.

What would make the next attempt much better: a ground-truth set of heading pages (from the harness) to tune the thresholds against instead of by eye; use the contents page to add missed chapters (parse "title ...... page" rows, map printed to physical page with the page-number model, add where the body detector found nothing within one page); orientation detection per scan page.

## WP2 hand-over

`HeadingSource` (`outline/types.ts`) is the seam: `detect(pages): HeadingCandidate[]`. `blocksHeadingSource()` (`outline/headings.ts`) already reads `Block.type === 'headline'` when any page has layout blocks and falls back to the heuristic otherwise, so once WP2 fills `PageAnalysis.blocks` for the pages passed to `buildToc`/`buildFlow`, headings switch automatically. `buildFlow` does not yet use block types for body, table, figure and footnote regions (it derives them from lines); wiring those is a follow-up once WP2's output shape is final.

## Change requests to the shared model

None. `StructurePage` extends `PageAnalysis` in `outline/types.ts` (kind, style runs, picture boxes) without changing `model.ts`.

## New dependencies

None added. `fflate` ^0.8.3 (MIT) is already in `package.json` but under `devDependencies`; the DOCX writer imports it at run time in the CLI and the browser app, so **move it to `dependencies`** in the main checkout. `pdf-lib` and `pdfjs-dist` were already dependencies. Tests use `jsdom` (already a dev dependency).

## Not done

- Bookmarks from the contents page (recall boost, above); orientation detection; italic detection on scans; wiring into the React app (the engine is browser-safe except `cli/commands/wp4-common.ts`; `images.ts` needs a `Platform`, which `browserPlatform` supplies).
