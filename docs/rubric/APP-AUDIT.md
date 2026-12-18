# App audit: every scored engine command is reachable in the Tools hub (round 6)

Rule (Fable, round 6): a command the rubric scores must be reachable by a person in the app, not only in the CLI.
Sources read: `eval/harness/commands.py` (COMMANDS, EXTRA, HINTS), `eval/harness/robust.py`, every file in `cli/commands/`, `src/components/tools/runners/*.ts`, `src/components/tools/ToolsHub.tsx`.
Status after this round (branch wp/r6-ui). "Before" is the state at the start of the round (9 tools).

Key: present = same engine function, same defaults, options mirror the CLI. partial = reachable but some CLI option or step is missing (listed). missing = no tool.

## Part 1. Every CLI command

| CLI command | Scored goals (harness) | App tool (Tools hub) | Before | Now | Gaps left |
|---|---|---|---|---|---|
| ocr | NEWS-01, MAN-03, DEGRADE:ocr, NEWS-06:serial | Read a scan (OCR) | missing | present | `--splitter layout`, `--workers`, `--min-confidence` (device-chosen / advanced) |
| searchable | NEWS-02, BOOK-05, RES-04, MISC-04, DEGRADE:searchable | Make searchable | partial (used the older one-pass reader `ocrPageEnhanced`, not `ocrPagesFull`; no force / keep-text / dpi / deskew / columns / correct) | present | `--workers`, `--stats` |
| reflow | NEWS-03, BOOK-01, BOOK-02, MAN-01, RES-02 | Read as text | partial (no kind choice, image evidence off, no format, ads or clean switches) | present | `--steps/--no-steps`, `--report`, `--ocr` mode, `--psm`, `--dpi`; page range is a text box |
| layout | NEWS-04 | Page layout | missing | present | `--column-grid`, `--no-image` (image evidence is always on, as the CLI default), `--ocr` mode |
| tts | BOOK-03 | Read aloud text | missing | present | `--ocr` mode, `--psm` |
| tables | NEWS-05, MAN-02, RES-01 | Extract tables | partial (no JSON file, no leader strip, no source / rules / records / image-table switches) | present | `--no-validate`, `--workers` |
| parquet | NEWS-05:parquet | Newspaper data file | missing | present | `--no-validate` |
| pipeline | NEWS-06 | Pipeline (and the simpler Batch) | partial (recover, searchable, raw text only) | present | see Part 5 for the three real differences: pages are read one at a time, no cache folder (resume uses the browser's IndexedDB), no `--workers` |
| archive | MISC-05 | Archive | missing | present | `--workers`, per-OCR tuning flags |
| docx | BOOK-04, RES-03 | Export Word | partial (older heading finder `detectHeadings`, not `collectHeadings`; no options) | present | `--cache`, `--dpi`, report JSON; images are inside the Markdown, not a separate folder |
| bookmarks | BOOK-06 | Bookmarks | partial (scans read with the quick reader, not the full pipeline the CLI uses; no max-level / pages / ocr / guesses) | present | `--dpi`, `--cache` |
| split | MAN-04 | Split | partial (PDF only; no md, level, pages, ocr) | present | `--dpi`, `--cache` |
| clean | MAN-05, RES-06, DEGRADE:deskew | Tidy scans | missing | present | none (`--force` is a checkbox) |
| redact | MAN-06, FORM-04 | Redact | partial (no regex, boxes, whole-word, metadata, verify, dpi options) | present | `--spec` file, `--report` file (the hit table and checks are on screen) |
| make-fillable | FORM-01, FORM-02 | Make fillable | partial | present | none (`--fields` JSON is now a download; `--ocr off` is a checkbox) |
| form-schema | FORM-03 | Read a form's lines | missing | present | none |
| flatten | FORM-05, FORM-06 | Flatten a form | missing | present | none (values JSON in, values JSON out) |
| metadata | RES-05 | Read report details | missing | present | none |
| catalog | MISC-01 | Read a catalog | missing | present | none |
| listing | MISC-02 | Read a listing | missing | present | none |
| index | MISC-03 | Read an index | missing | present | none |
| index-viewer | MISC-06 | Index page | missing | present | `--cache`, `--dpi` |
| recover | (inside pipeline / archive; MAN-04 style cut-offs) | Rebuild a damaged PDF | missing as its own tool (only inside Batch) | present | none |
| analyze | ROBUST:analyze (robust.py) | Check a PDF | missing | present | none (`--json` is the download) |
| annotate | none | Mark words | missing | present | `--keywords-file`, `--spec`, `--report` file |
| fill | none (FORM-02 uses the harness's own browser fill) | the app's form filling (forms.spec.ts) | n/a | n/a | the in-app form editor already fills; the CLI command is a scripting helper |
| flatten-batch | none | none (Flatten a form is one file) | missing | missing | not scored |
| batch | (generic runner) | Batch | partial | partial | runs only the app's named steps, not "any command" |
| roundtrip | none (FORM-02 drives its own Playwright) | none | missing | missing | needs headless Chromium; developer proof, not a user task |
| schema | none | none | missing | missing | developer helper; the schema check itself runs inside every data tool ("matches its published JSON layout") |

## Part 2. Corpus-derived hints (NOTES-WPH, round 5e) now offered by the UI

| Hint | Goals | App control |
|---|---|---|
| `--kind newspaper/book/paper/manual` | NEWS-03, NEWS-04, BOOK-01, BOOK-02, BOOK-03, MAN-01, RES-02 | "What kind of document is it?" select (Auto, Newspaper, Book, Paper or report, Manual or instructions) on Read as text, Page layout, Read aloud text and Batch. Auto shows the guess ("Auto: looks like a book") |
| `--force` | RES-06 | Tidy scans: "Also tidy scans that are already level (whitens the paper)" |

Everything else the harness passes (`--format`, `--out`, `--out-dir`, `--pii all`, `--signatures`, `--keywords-file`) is an option the app already had or now has (Save as; downloads; Redact checkboxes; Redact words box).
Harness note (not edited, `eval/` is read-only for this agent): `HINTS` in `eval/harness/commands.py` still says `ui_offered=False` for `--kind` and `--force`. With these controls the claim is true now; flipping it is the harness owner's call (hinted mode then becomes official for those goals).

## Part 3. Counts

CLI commands in `cli/commands/`: 30 (command files; `wp3-shared` and `wp4-common` are helpers, not commands). Scored by the harness: 23 (the 22 listed in Part 1 with a goal, plus `analyze` in robust.py).

| | before (9 tools) | after (26 tools) |
|---|---|---|
| present | 0 | 25 (ocr, searchable, reflow, layout, tts, tables, parquet, archive, docx, bookmarks, split, clean, redact, make-fillable, form-schema, flatten, metadata, catalog, listing, index, index-viewer, recover, analyze, annotate, pipeline) |
| partial | 9 (searchable, reflow, tables, bookmarks, split, docx, make-fillable, redact, batch) | 1 (batch: the generic runner; the app's Batch runs named steps only) |
| missing | 21 | 4, none scored: fill (the app's form editor fills), flatten-batch, roundtrip (needs headless Chromium), schema (developer helper) |

Scored commands: every one is present.

## Part 4. Differences found while mapping (the app did not run the same engine path as the CLI)

1. Make searchable, Batch: the app called `ocrPageEnhanced`; the CLI calls `ocrPagesFull` (adds the headline pass and the sparse sweep). Now both use the full reader (`ocrPagesFull` / `ocrPageFull`).
2. Bookmarks: the CLI reads scans with `readStructure({ platform })` (full pipeline, "fullOcr"); the app did not pass a platform. Now it does.
3. Export Word: the CLI builds headings with `collectHeadings(...).headings`; the app used `detectHeadings`. Now `collectHeadings`.
4. Read as text: the CLI lays pages out with image evidence (rules, frames, picture regions) on; the app turned it off. Now on, as the CLI default.
5. Extract tables: the CLI strips dotted leaders by default and writes a JSON file next to the CSVs; the app did neither. Now both.
6. Read as text, in the app, always guessed the kind itself; there was no way to override it. Now a choice.

## Part 5. Pipeline in the app: what is the same and what is not (round 6, second part)

Same as `pdfmanager pipeline`: the steps recover, searchable, text, layout, bookmarks, split (bookmarks and split run on the file as the earlier steps left it); one shared reading pass (`ocrPageEnhanced`, text layer for born-digital pages, a time budget per page, layout with image evidence, kind choice) used by searchable, text and layout so OCR runs once per page; a `provenance.json` per file (source SHA-256, steps, settings and their hash, outputs with SHA-256, notes); `summary.csv` and `timing.csv`; a bad file becomes an error row and the run goes on; resume.

Differences, and why:
1. Resume is stored in the browser's IndexedDB, not in an output folder. A finished file (status ok) is kept under its SHA-256, the settings hash and the app version, together with its output files; a resumed file's outputs come back from there into the new zip. The CLI checks files on disk. A browser cannot read a folder it was not given, so IndexedDB is the nearest equivalent. It is per browser profile and is not shared with the CLI. Clearing site data clears it.
2. Pages are read one after another. The CLI reads several pages side by side in worker threads (`OcrPagePool`) and has `--workers`; the app uses the OCR service's own workers. Results do not depend on the number of workers, so outputs are the same; the app is slower on long scans.
3. There is no `--cache` folder (a reusable read of the PDF on disk) and no `run-log.json`. The summary and timing tables are written.
4. The split step names its folder `<name>/split/<section files>`; the CLI nests one more folder named after the file it split.
5. The reading pass is written twice (cli/batch/read.ts and runners/pipeline.ts) because the CLI one is tied to worker threads and `node:os`. If the two diverge, the same file can read differently; a later step is to move the per-page part into the engine.
