# CLI commands of WP4 (structure and rebuild)

Run: `npm run -s cli -- <command> <pdf> [flags]`. Exit code 0 only on full success (1 for a failed file or a failed coverage check, 2 for bad usage). Errors are one `error: ...` line on stderr. Output files contain no timestamps and are byte-identical across runs (given the same OCR read). All four commands support `batch` (`npm run -s cli -- batch <command> <dir> --out <dir> [flags]`); under batch, `--out` names the folder and each file's output is named after the input.

## Flags shared by all four

| flag | meaning |
| --- | --- |
| `--pages 1-40` | read only these pages (default all) |
| `--dpi N` | OCR render resolution for scanned pages, 100-400 (default automatic: the page renders about 1700 px wide, 150-300 dpi) |
| `--workers N` | OCR workers 1-4 (default 2) |
| `--ocr auto\|all` | `auto`: a page where one picture covers 60% or more of it is a scan and is read by OCR (its hidden text layer, e.g. from Internet Archive or Google Books, is ignored); other pages use their own text layer. `all`: OCR every page |
| `--cache <dir>` | folder where the page read (words per page) is stored, keyed by file hash and options. OCR is the slow part; the four commands on one file need it once |

## `bookmarks` (BOOK-06)

`pdfmanager bookmarks <pdf> --out <dir|file.pdf> [--max-level 3]`

- Output: `<out>/<name>.bookmarked.pdf` (copy with a nested outline; every bookmark opens the exact page, with the heading's position when the page is unrotated) and `<out>/<name>.toc.json`. Without `--out` the TOC JSON is printed.
- `toc.json`: `{file, sha256, pageCount, headingSource, fallbackTitleOnly, printedPages:[{page, printed}], entries:[{title, level, page, printedPage?, y, children:[...]}]}`. `page` is the 1-based physical page index (what pypdf's `get_destination_page_number() + 1` returns). `printedPage` is the number printed on the page.
- The input file is never changed. Existing bookmarks in the input are replaced in the copy.
- Harness check: read the outline of `*.bookmarked.pdf` with pypdf; compare target pages with heading text.

## `split` (MAN-04)

`pdfmanager split <pdf> --out <dir> [--format pdf|md|both] [--level 1-3]`

- Output: `<out>/<name>/NN-slug.pdf` and/or `NN-slug.md` per section (Markdown starts with a metadata header: title, section number, source, pages, printed pages), `<out>/<name>/images/` for pictures used by the Markdown, and `<out>/<name>/index.json`.
- `index.json`: `{file, sha256, pageCount, sectionCount, coverage:{totalPages, sumOfSectionPages, orphanPages, overlappingPages, ok}, sections:[{index, title, level, startPage, endPage, pageCount, printedStart, printedEnd, contains, files:{pdf, md}}], toc:[...]}`.
- Section ranges are contiguous, never overlap and add up to `pageCount`. Pages before the first heading are a "Front matter" section; a document with no headings is one section. Exit code is 1 if the coverage check fails.
- Default split level: 1, going deeper while the split is too coarse (fewer than three sections, or one section holding more than half the pages). Two headings on one page start one section (the first).
- Harness check: `coverage.ok`, `sum(pageCount) == pages`, every `files.pdf` page count equals `pageCount`.

## `docx` (BOOK-04, RES-03)

`pdfmanager docx <pdf> --out <dir|file.docx>`

- Output: `<name>.docx`, `<name>.md` (Markdown with `$$LaTeX$$` for readable equations, `<sub>/<sup>` inline), `<name>.images/` (cropped pictures and unreadable equations as PNG), `<name>.docx.json` (counts: headings, paragraphs, quotes, tables, figures, equations, equationsAsText, equationsAsImage, footnotes, captions).
- DOCX: Heading 1-3 styles, paragraphs, italic and bold runs (born-digital text only), Quote style for block quotes, real footnotes, tables, inline pictures, equation paragraphs. Opens in python-docx and LibreOffice (`soffice --headless --convert-to pdf`).
- Equations (technical papers): Greek letters, operators and sub/superscripts stay as Unicode text (sub/superscripts as real run formatting); an equation made of stacked parts (fractions, sums with limits) or from a scan is cropped as a picture, with the placeholder `[Equation N]` where N is the printed equation number when it could be read. Numbered figures and tables keep their caption paragraphs ("Figure 2. ...", "Table 1. ...") in place.

## `index-viewer` (MISC-06)

`pdfmanager index-viewer <pdf> --out <dir|file.html> [--pdf-name name.pdf]`

- Output: `<name>.index.html` (self-contained, no network, no external files) and `<name>.index.json` (`{entries:[{text, page, kind: heading|term|line, level?, refs?}]}`).
- Viewer: `#q` filter input (instant, all words must match, first 400 matches shown with the true match count in `#count`), `#results` list of entries each with an `a.pg` link `#pN`, page sections `section.page#pN` for every page, `a.ref` links for index references that map to a page in this file. `--pdf-name` adds "open in PDF" links `name.pdf#page=N`.
- Harness check (Playwright): zero console errors; typing into `#q` changes `#results li` count; every `a.pg` / `a.ref` href is `#pN` with a `section#pN` present.
