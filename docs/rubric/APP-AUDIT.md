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
| pipeline | NEWS-06 | Batch (recover, searchable, text, layout, bookmarks) | partial (recover, searchable, raw text only) | partial | no `split` step, no shared single OCR pass (searchable, text and layout each read the page), no `--resume` / `--cache`, no summary timing.csv |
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
| analyze | ROBUST:analyze (robust.py) | none | missing | missing | not a rubric goal; a developer view of the document model. Offered only through the CLI |
| annotate | none | none | missing | missing | not scored; highlight tool is a candidate for a later round |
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

CLI commands in `cli/commands/`: 30 (command files, not counting the `wp3-shared` / `wp4-common` helpers).

| | before | after |
|---|---|---|
| present | 0 of the 22 scored commands fully | 21 present |
| partial | 9 | 1 (pipeline) |
| missing | 13 | 0 |
| not scored, not offered | 8 (analyze, annotate, fill, flatten-batch, batch as generic, roundtrip, schema, recover as separate) | 7 (analyze, annotate, fill*, flatten-batch, roundtrip, schema; batch generic is "partial") |

(*fill is covered by the app's form editor.) Scored harness keys: 36 goals plus 7 EXTRA keys; the 22 scored commands are ocr, searchable, reflow, layout, tts, tables, parquet, pipeline, archive, docx, bookmarks, split, clean, redact, make-fillable, form-schema, flatten, metadata, catalog, listing, index, index-viewer.

## Part 4. Differences found while mapping (the app did not run the same engine path as the CLI)

1. Make searchable, Batch: the app called `ocrPageEnhanced`; the CLI calls `ocrPagesFull` (adds the headline pass and the sparse sweep). Now both use the full reader (`ocrPagesFull` / `ocrPageFull`).
2. Bookmarks: the CLI reads scans with `readStructure({ platform })` (full pipeline, "fullOcr"); the app did not pass a platform. Now it does.
3. Export Word: the CLI builds headings with `collectHeadings(...).headings`; the app used `detectHeadings`. Now `collectHeadings`.
4. Read as text: the CLI lays pages out with image evidence (rules, frames, picture regions) on; the app turned it off. Now on, as the CLI default.
5. Extract tables: the CLI strips dotted leaders by default and writes a JSON file next to the CSVs; the app did neither. Now both.
6. Read as text, in the app, always guessed the kind itself; there was no way to override it. Now a choice.
