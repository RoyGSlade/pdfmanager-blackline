# CLI commands from WP1 (imaging, OCR quality, searchable PDF, recover)

All commands: `npm run -s cli -- <command> ...` (or `npx pdfmanager`). Exit code 0 only on full
success, 1 for failures, 2 for usage errors. Output files are byte-identical across runs
(no timestamps). Inputs are never modified. All four work under `batch` (`--out <dir>`).
OCR uses at most `--workers` Tesseract workers (default min(cores-1, 4)).

## ocr

```
pdfmanager ocr <pdf> [--format text|markdown|words|json] [--pages 1-3] [--out file]
               [--dpi 300] [--psm N] [--splitter xycut|layout] [--workers N] [--no-deskew] [--no-columns] [--no-correct]
               [--min-confidence 25]
```
- Reads page IMAGES only (an existing text layer is ignored): deskew, paper clean-up, upscale of
  small print, column blocks, code-aware correction.
- `--format text` (default): blocks in reading order, blank line between blocks, form feed between pages.
  `markdown`: `## Page N` headings. `words`: JSON `{file, units:"pt-top-left", pages:[{page, words:[{text,x,y,w,h,conf,baseline}]}]}`.
  `json`: words plus blocks (box, psm, scale, text), skew, dpi, mean confidence.
- Output: stdout, or `--out file`. Under batch: `<name>.txt` (the format flag still applies).
- Goals: NEWS-01, MAN-03 (text/codes), RES-04, MISC-04 (text), BOOK-05 (text).

## searchable

```
pdfmanager searchable <pdf> --out <file.pdf> [--pages 1-3] [--dpi N] [--workers N]
                      [--keep-existing-text] [--force] [--stats stats.json] [same OCR flags as ocr]
```
- Adds an invisible text layer (render mode 3, Helvetica, one positioned run per word) read from the
  page images. Image streams are not re-encoded; visible pixels are identical. An earlier hidden
  layer (Internet Archive, Google Books, Acrobat OCR) is removed from every processed page first.
- Pages that already draw visible text (born-digital) are skipped unless `--force`. Pages outside
  `--pages` are copied unchanged.
- Prints one summary line (pages read, words, old layers removed, size ratio). `--stats` writes the
  same numbers as JSON (`pages, skippedBornDigital, words, hiddenLayersRemoved, bytesIn, bytesOut, sizeRatio, meanConfidence`).
- Output: the PDF at `--out`. Under batch: `<name>.pdf`.
- Goals: NEWS-02, BOOK-05, RES-04, MISC-04, MAN-03 (searchable PDF).

## clean

```
pdfmanager clean <pdf> --out <file.pdf> [--pages 1-3] [--dpi 300] [--min-skew 1.5] [--quality 80] [--force] [--json]
```
- Vector / born-digital pages and multi-layer (MRC) pages: copied untouched. Level single-image
  scans (skew < `--min-skew` degrees, default 1.5): original image bytes kept. Skewed single-image
  scans: rotated level and re-written as one image; bilevel stays bilevel at the same
  resolution (no thresholding, so halftones and line art are not destroyed); gray stays 8-bit gray (JPEG).
  `--force` re-writes level scans too (whitens paper).
- A hidden text layer on a re-written page is dropped; run `searchable` afterwards.
- `--json` prints a per-page report (`action, skewDeg, skewConfidence, figures`).
- Goals: MAN-05, RES-06.

## recover

```
pdfmanager recover <pdf> --out <file.pdf> [--json]
```
- Reads every complete object (ignores the missing cross-reference table), orders pages by the
  surviving page tree or the Linearized dictionary, keeps pages whose content, images, fonts and
  streams are all whole, writes a fresh catalog and page tree. When all page objects were cut off
  but page images survived (Google Books layout) it rebuilds one page per image (page size is a
  guess: JBIG2 at 600 dpi, others at 300 dpi; reported as `pagesRebuilt`).
- Exit 0 when at least one page was kept, 1 when none; summary line or `--json` counts
  (`pagesFound, pagesRecovered, pagesRebuilt, pagesDropped, dropped[], notes[]`).
- Goal: robustness on `corpus-damaged/`.
