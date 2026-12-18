# Ground-truth file format (written by the harness agent, filled by the ground-truth agent)

One JSON file per test case: `eval/ground_truth/<TEST_CASE_ID>.json`, e.g. `TC-NEWS-01.json`.
It must validate against `eval/harness/ground_truth.schema.json`
(`~/Desktop/pdfmanager-eval-venv/bin/python eval/harness/validate_gt.py` checks every file and prints problems).
Only the test cases listed below need a file. The rest use independent sources and need none.

## Rules
- Made from page images (rendered crops) read by an agent that is not building the feature, or from an
  independent source (IRS field boxes, NASA NTRS record, PDF page counts). Never from PDFManager output.
- Never copy the OCR/hidden text layer already in a scan as truth. Transcribe what the image shows.
- Coordinates: PDF points on the page as displayed (rotation applied), origin TOP-LEFT, y grows downward,
  box = [x0, y0, x1, y1]. A crop rendered at `dpi` has pixel = point * dpi / 72. Record the dpi you used.
- `page` is 1-based PDF page index, not the printed page number.
- Use the corpus-full copy. Cut-off files (see eval/corpus_manifest.csv) are only listed if the full copy opens.
- Text is transcribed exactly as printed (keep spelling errors, old spellings, long-s as "s", straight quotes ok,
  line breaks inside a snippet as a single space). Hyphenated line ends: write the whole word in `text`.
- Sizes: aim for the counts in "Targets" below; more is better, fewer is allowed but listed as thin by the harness.

## Envelope (every file)
```json
{
  "schema_version": 1,
  "test_case_id": "TC-NEWS-01",
  "goal_id": "NEWS-01",
  "kind": "snippets",
  "made_by": "agent-name or human",
  "date": "2026-12-17",
  "method": "one line: how it was made (e.g. read 300 DPI crops)",
  "files": [
    { "filename": "hawaiian-gazette-1896-04-14_1896-04-14.pdf",
      "sha256": "<sha256 of the corpus-full file>",
      "pages": 4,
      "items": [ ... kind-specific, see below ... ] }
  ]
}
```
Every item has `id` (unique in the file) and, when it comes from a rendered region, `page`, `crop` and `dpi`.
Optional on any item: `checked_by` (second reader), `note`.

## Kinds, which test cases use them, items, targets

| kind | test cases | item fields | target |
|---|---|---|---|
| snippets | NEWS-01, MAN-03 (use `codes`), MISC-01 (use `index_entries`) | `page, crop, dpi, text, role` (headline/lead/body/other) | 6+ per file, 300-500 chars each, mix of headline and body |
| phrases | NEWS-02, RES-04, MISC-04 | `text, category` (term/report_id/author/name/year/phrase), `page`, optional `box` (word/phrase box, points) | 20 per test case file set; NEWS-02 also give `box` for 20+ |
| reading_order | NEWS-03, RES-02 | `page, crop, anchors[{id,text,box}]` in TRUE reading order; `text` = first 6-10 words of each article/paragraph as printed | 10+ anchors per page, 2 pages per file |
| blocks | NEWS-04 | `page, box, label` label in masthead/headline/body/ad/table/figure/caption/footnote/header/footer/pageNumber/classified/callout/other | every block on 1-2 pages |
| tables | NEWS-05, MAN-02, RES-01, MISC-02 | `page, crop, dpi, header_rows (int), rows[[string]]` (cells as printed, signs, exponents, units kept), optional `column_types[]` (text/int/float/unit) | 20+ cells per file, whole small tables preferred |
| steps | MAN-01 | `page, section, steps[{number,text_start}]` in order, `callouts[{type,text_start,page}]` type WARNING/CAUTION/NOTE | 2+ procedures (15+ steps total) per file |
| running_headers | BOOK-01 | `type` (header/footer/page_number/continuation); for the first three: `pattern` (literal or regex as printed), `pages[]`; for continuation: `page` (page where paragraph is cut), `end_text`, `next_start_text` (last words before, first words after the page break) | each repeated header pattern plus 10+ continuations, window of 15+ consecutive pages |
| hyphenation | BOOK-02 | `page, crop, dpi, fragment` (e.g. "econ-"), `next_fragment` ("omy"), `joined` ("economy"), `hyphen_type` (soft or true; true = real compound like "well-known" that must stay) | 30+ soft, 10+ true per file; PLUS file-level `passages` (see below) |
| tts_lint | BOOK-03 | `type`: noise (text that must NOT appear in TTS output, e.g. a page number or running header), footnote (`marker`,`text`), sentence (`text` a full sentence crossing a page or line break) | 10+ of each per file |
| headings | BOOK-04, BOOK-06, MAN-04 | `title, level (1..4), page`, optional `printed_page`, `role` (chapter/section/front/back) | whole printed table of contents and every chapter start found in the first 60 pages, or all if fewer |
| codes | MAN-03 | `page, crop, dpi, text, code_type` (part/catalog/section/measure/fm/other) | 25+ per file, exact characters (0 vs O, 1 vs l matter) |
| figures | MAN-05, RES-06 | `page, crop, dpi, caption` (caption text as printed, may be empty) | 3+ per file |
| redaction_targets | MAN-06 | `text, page, crop, dpi` (all required; crop = box around that string), optional `occurrences` (count of occurrences of that exact string anywhere in the file, optional) | 10 distinct strings per file, mix of names, numbers, words |
| form_lines | FORM-03 | `page, line_id` (as printed, e.g. "1a", "7"), `label` (printed label text, first 60 chars), `crop` | all numbered lines on 2 pages per form |
| metadata | RES-05 | one item per file: `title, authors[], report_number, date (YYYY-MM-DD or YYYY), abstract, source` (e.g. "NTRS record 19930092590") | all fields; from NTRS record or the PDF cover page |
| index_entries | MISC-01 | `page, crop, dpi, entry, page_refs[]` (strings as printed) | 25 per file |
| index_groups | MISC-03 | `page, letter, entries[{text,pages[]}]` entries in printed order | 3+ letters per file, 20+ entries |
| math_tokens | RES-03 | `page, crop, dpi, text` (as printed), `latex` (optional), `category` (greek/operator/script/equation) | 20+ per file |

## Table marks: unscored rows and accepted alternates (review round 5c)
Two optional fields on a `tables` item, read by `recipes.apply_marks` / `match_table`:
- `unscored_rows`: `[int]`, indices into `rows` whose cells are not scored (and are not counted in cells or rows), e.g. column names the page does not print. Body cells and the column count still count. Give a short `unscored_note`.
- `alternates`: `[{"row": int, "col": int, "accepted": [string], "note": string}]`: values accepted for that cell besides the one in `rows` (compared with the usual cell normalisation; in numeric tables also by number). Use only for a damaged or misprinted cell: `rows` keeps the printed text, `accepted` the intended reading, `note` says what the page image shows. Row indices refer to `rows` as written (before unscored rows are removed).

## Hyphenation passages (BOOK-02, reviewer round 1)
BOOK-02 is scored as a clean-word rate over transcribed running text, so a hyphenation file entry may carry, next to `items`,
a file-level array `passages`: `[{"id": "...", "page": 9, "text": "..."}]` (optional `crop`, `dpi`).
`text` is the printed passage as it must read AFTER cleaning: line-end (soft) hyphens joined into whole words, true hyphens
("well-known") kept, line breaks as single spaces, spelling and punctuation as printed. Target: passages totalling at least
1,500 words per book, taken from pages that also hold hyphen sites. A file without `passages` still runs: the harness
then scores the `joined` word of each hyphen item (thin key, flagged LOW-N). The `items` stay the key for the hyphen-site
accuracy and for the cap (score capped at 4 if any soft hyphen is left unjoined).

## Test cases that need a file and the kind
NEWS-01 snippets, NEWS-02 phrases, NEWS-03 reading_order, NEWS-04 blocks, NEWS-05 tables (hawaiian-gazette-1898-02-01 shipping/notice blocks only),
BOOK-01 running_headers, BOOK-02 hyphenation, BOOK-03 tts_lint, BOOK-04 headings, BOOK-06 headings, MAN-01 steps, MAN-02 tables,
MAN-03 codes, MAN-04 headings, MAN-05 figures, MAN-06 redaction_targets, FORM-03 form_lines, RES-01 tables, RES-02 reading_order,
RES-03 math_tokens, RES-04 phrases, RES-05 metadata, RES-06 figures, MISC-01 index_entries, MISC-02 tables, MISC-03 index_groups, MISC-04 phrases.

## No ground-truth file needed (independent source)
FORM-01 (field boxes of the original fillable IRS PDF, read with pypdf), FORM-02, FORM-04 (synthetic PII injected by the harness),
FORM-05, FORM-06, BOOK-05 (SSIM against the input), NEWS-06, MISC-05 (page counts), MISC-06.

## Provenance (required)
`made_by`, `date`, `method`, per file `sha256` + `pages`. Items that come from a crop record `page`, `crop`, `dpi`.
The harness refuses a ground-truth file whose sha256 does not match the corpus file (status NoGroundTruth, note "sha mismatch").
