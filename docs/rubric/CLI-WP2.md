# CLI commands from WP2 (layout, reading order, reflow, text clean-up)

Run as `npm run -s cli -- <command> <pdf> [options]` or `node cli/bin.mjs ...`.
Put the PDF path first, then the options (the shared argument parser lets a
value-less flag swallow the next word).

All three commands share these options:

| option | meaning |
| --- | --- |
| `--pages 1-3,7` | pages to read (default all) |
| `--kind auto\|newspaper\|book\|paper\|manual` | document kind; default `auto` guesses it (wide pages with 3+ tall columns = newspaper; many numbered paragraphs = manual; two columns = paper; else book). Only changes a few thresholds (masthead, ads, footers, step reading). |
| `--ocr auto\|force\|off` | `auto` (default): pages with no text layer **and scans that carry a hidden text layer** (detected as image + invisible text, render mode 3) are read by OCR from the page image; the hidden layer is ignored. `force`: OCR every page. `off`: use whatever text layer exists (testing only). |
| `--dpi 300`, `--psm N`, `--workers 2` | OCR settings (workers capped at 4, default 2) |
| `--no-image` | skip the 100 dpi render used for ruled lines, frames and pictures |

Exit code 0 only on full success, 2 for bad options, 1 for unreadable files.
Output is deterministic (no times); `batch <command> <dir> --out <dir>` works
for all three.

## `layout` : block manifest (NEWS-04, also NEWS-03 and RES-02 order)

`layout <pdf> [--out file.json]`

JSON, schema `pdfmanager.blocks/1`, units `pt-top-left`:

```
{ "schema", "units", "file", "pageCount", "sha256", "kind", "textSource": "ocr"|"textLayer",
  "pages": [ { "page", "width", "height", "bodyTextHeight",
      "blocks": [ { "id", "type", "box": {x,y,w,h}, "bbox": [x0,y0,x1,y1],
                    "readingIndex", "lineCount", "wordCount", "text" } ] } ] }
```

`type` is one of masthead, headline, body, ad, table, figure, caption,
footnote, header, footer, pageNumber, classified, callout. Blocks are listed in
reading order (`readingIndex` 0-based, unique per page). Body blocks are whole
columns (or the stretch of a column between two headlines or rules), not
paragraphs. Serves NEWS-04 (block class F1 on boxes), and gives the column and
article order used for NEWS-03 and RES-02.

## `reflow` : Markdown / HTML / text stream

`reflow <pdf> [--format md|html|txt] [--report r.json] [--out file]`
plus `--page-markers`, `--figure-markers`, `--no-ads`, `--no-clean`, `--steps|--no-steps`.

* Reading order: column by column, headline before its text, full-width
  tables/figures between the text above and below, footnotes after the body of
  their page. Newspapers: ads and classifieds are not woven into articles; they
  are collected under `#### Advertisements and notices (page N)` at the end of
  each page (`--no-ads` drops them).
* Running heads/feet and page numbers are dropped (repetition across pages plus
  position; needs 3+ pages to learn a repeating head, but bare numbers and
  blocks typed header/footer/pageNumber go always).
* Paragraphs are joined across column and page breaks when the sentence is not
  finished; end-of-line hyphens are joined with the bundled word list and real
  compounds keep their hyphen.
* Clean-up (`--no-clean` turns off the OCR repairs and curly quotes): ligatures,
  long s, soft hyphens, dash and quote repair, dictionary-checked look-alike
  repairs (tbe -> the, fome -> some).
* Manuals: numbered paragraphs and steps keep their printed markers and order.
  Markdown: level 0 `1. text`; deeper levels or other families `   - a. text`
  (3 spaces per level). Families: `1.`, `a.`, `(1)`, `(a)`. Skipped or repeated
  numbers are listed in the report (`stepSequenceIssues`). WARNING / CAUTION /
  NOTE / DANGER / IMPORTANT / NOTICE paragraphs become `> **WARNING:** text`
  (HTML `<aside class="callout warning">`).
* `--report` writes JSON: `oov.before` / `oov.after` (out-of-vocabulary rate of
  the raw laid-out text vs the clean stream; `rateIgnoringCapitalised` skips
  names), `lineEndHyphensBefore`, `strayHyphenJoinsAfter`, `hyphensJoined`,
  `hyphensKept`, `runningLinesDropped`, `runningHeads`, `paragraphsJoinedAcrossBreaks`,
  `stepsFound`, `stepSequenceIssues`, `callouts`.

Serves NEWS-03 (md), BOOK-01 (md/html), BOOK-02 (txt/md and the report), MAN-01
(md/html), RES-02 (md).

## `tts` : read-aloud stream (BOOK-03)

`tts <pdf> [--format txt|json|ssml] [--max-chars 1000] [--include-captions] [--out file]`

* `txt`: paragraphs separated by a blank line. No page numbers, running heads,
  figures, tables, ads or captions; footnotes moved to the end of their chapter
  after a `Notes.` line; roman numerals spoken (`Chapter IV` -> `Chapter four`,
  `Henry VIII` -> `Henry the eighth`, `p. xii` -> `page twelve`); orphan symbols
  and note marks removed; quotes balanced per paragraph; steps read as
  `Step 3. ...`, call-outs as `Warning. ...`.
* `json`: `{ chapters, notesMoved, skipped, lintIssues, chunkCount, chunks:[{index, chapter, text}] }`.
  Chunks end on sentence boundaries and never exceed `--max-chars` (an
  over-long sentence is cut at a clause mark).
* `ssml`: `<speak><p><s>...</s></p></speak>`.
* The built-in lint (`lintTts`) checks orphan symbols, stray numerals, unclosed
  quotes, line-end hyphens, chunk boundaries and control characters; the
  command prints a one-line warning on stderr when it finds any and `json`
  lists them.

## Suggested wiring for the harness

| goal | command |
| --- | --- |
| NEWS-03 | `reflow <pdf> --kind newspaper --pages N --out x.md` (ads at the end of each page) |
| NEWS-04 | `layout <pdf> --kind newspaper --pages 1 --out x.json` |
| BOOK-01 | `reflow <pdf> --kind book --pages A-B --out x.md` (15+ consecutive pages) |
| BOOK-02 | `reflow <pdf> --kind book --format txt --report r.json --out x.txt` |
| BOOK-03 | `tts <pdf> --kind book --format json --out x.json` |
| MAN-01 | `reflow <pdf> --kind manual --out x.md` |
| RES-02 | `reflow <pdf> --kind paper --out x.md` |

Scans take about 5 to 20 seconds per page (OCR at 300 dpi with 2 workers) and
newspaper pages about a minute; sample pages rather than whole files.
