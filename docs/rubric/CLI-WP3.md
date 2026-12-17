# CLI reference: WP3 Tables and data

Run with `npm run -s cli -- <command> ...` (or `npx pdfmanager <command>`). Exit 0 only on full success, 1 for a
bad or damaged input, 2 for a usage error. Output is deterministic (no times, stable order). Every JSON output has
`recordType` and `schemaVersion: 1` and is validated against its JSON Schema (print one with
`pdfmanager schema <record-type>`). All commands except `parquet` and `schema` accept the common options below and
work under `batch` (`batch <command> <dir> --out <dir> ...` writes one JSON per PDF).

Common options (PDF commands): `--pages 1-3,5`, `--source auto|text|ocr` (auto: text layer for born-digital pages,
OCR for scans; the hidden Internet Archive / Google Books layer of a scan is never read), `--dpi 72-600` (300),
`--psm 0-13`, `--workers 1-4` (2), `--leaders strip|keep`, `--rules strip|keep`, `--out-dir <dir>`, `--no-validate`.
`--leaders strip` erases dotted leaders from the page image before OCR (default for `index`, `catalog`, `listing`).
Sideways scans are detected after a first OCR pass and re-read rotated.

| command | serves | extra flags | outputs (with `--out-dir`) | record type |
| --- | --- | --- | --- | --- |
| `tables <pdf>` | RES-01, MAN-02, NEWS-05 (tables in PDFs) | `--no-image-tables` | `<stem>.tables.json`, `<stem>.table-<n>.csv` | `pdfmanager.tables` |
| `index <pdf>` | MISC-03, MISC-01 (indexes) | `--dedupe` | `<stem>.index.json`, `<stem>.index.md`, `<stem>.index.csv` | `pdfmanager.index` |
| `catalog <pdf>` | MISC-01 (dealer / library catalogs) | | `<stem>.catalog.json`, `<stem>.catalog.csv` | `pdfmanager.catalog` |
| `listing <pdf>` | MISC-02 (census tables, leader listings) | | `<stem>.listing.json`, `<stem>.listing.csv` | `pdfmanager.listing` |
| `metadata <pdf>` | RES-05 | default `--pages 1-5` | `<stem>.metadata.json` | `pdfmanager.metadata` |
| `form-schema <pdf>` | FORM-03 | | `<stem>.form-schema.json`, `<stem>.form-schema.csv` | `pdfmanager.form-schema` |
| `parquet <file>` | NEWS-05 | `--no-text` | `<stem>.parquet.json`, `<stem>.pages.csv`, `<stem>.rows.csv` | `pdfmanager.newspaper` |
| `schema [type]` | all | `--out-dir` writes every schema | `<type>.schema.json` | |

Without `--out-dir` the JSON goes to stdout. `--out <file>` writes only the JSON to a file.

## Output shapes (short)

- **tables**: `tables[]` each with `id`, `page`, `pages`, `box`, `title` (caption), `columnCount`, `headerRows`
  (rows as read), `header` (rows joined per column), `rows` (cells `{text, kind, value?, unit?, raw?}`; `kind` is
  empty, number, fraction, quantity, range, list or text; `raw` is kept when an OCR digit slip or a lost decimal
  point was repaired), `continued`, `numericShare`, optional `ruled`; plus `pageInfo[]` per page (source, isScan,
  word count, table count). CSV: header line then rows, cell text as read.
- **index**: `groups[]` (`letter`, `entries[]` with `heading`, `sortKey`, `pages[]` of `{text, from, to?}`, `subEntries`,
  `sourcePage`), `stats`, and `report` (`missingLetters`, `duplicates.exact`, `duplicates.sameHeading`, `outOfOrder`,
  `runs`, `withoutPageRefs`).
- **catalog**: `entries[]` of `{heading, number, description, price?, pageLabel?, sourcePage}`.
- **listing**: `rows[]` of `{page, column, label, values[], hadLeader, y}` and `stats` (`alignedShare`, `numericShare`).
- **metadata**: `title`, `authors[]`, `reportNumber`, `reportId` (normalised, e.g. `NASA-TM-20250006213`,
  `NACA-ARR-L5H11a`), `date` (`YYYY-MM`), `dateText`, `abstract`, `figures[]`, `tables[]` (`{id, title, page?, from}`),
  `notes[]` (what could not be found).
- **form-schema**: `fields[]` of `{line, label, part?, page, boxRef?, hasEntryBox}`, `parts[]`, `title`.
- **parquet**: `pages[]` (id, date, edition, page, fileName, wordCount, textWordCount, lineCount, text),
  `rejected[]`, `structuredRows[]` (schedule and quote rows from compact blocks), `columns`, `rowCount`.

## Fix round 2 changes
- `tables` now defaults to `--leaders strip`. Scans are levelled (deskewed) before OCR; label -> value lists (leader contents lists, typed blocks, side-by-side panels) and number-row tables (rows ending in the same count of numbers, optional units header) are found in addition to gap-based tables, with a second line-by-line OCR read (psm 6) for scans where that helps. Text-layer cells are normalised (math letters to ASCII, `∗` to `*`, raised digits kept as `10⁵`, `ft²`). Output shapes are unchanged; a list table has `header: []`. See docs/rubric/NOTES-FIX-tables.md.
