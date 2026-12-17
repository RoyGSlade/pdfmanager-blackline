# CLI entries for WP5 (forms and redaction)

All commands run as `npm run -s cli -- <command> ...` (or `node cli/bin.mjs`). Exit 0 only on full success, 1 for failures,
2 for usage errors. Output files are deterministic (no timestamps; stable key order). Inputs are never changed. No network.
Every `--out` parent folder is created. Page boxes in JSON are PDF points, origin top-left of the displayed page, y down;
`pdfRect` is PDF user space (origin bottom-left, unrotated).

| command | flags | outputs | goal |
| --- | --- | --- | --- |
| `flatten <pdf>` | `--out f.pdf` (required), `--values v.json` (optional, `{name: "text" \| bool}`), `--values-out v.json` | flattened PDF; `<out>.values.json` = `{file, sha256, values}` of what the form held after applying `--values`. Result has no `/AcroForm`, no `/XFA`, no widgets, no form scripts | FORM-05 (the harness flattens a fillable original first), FORM-06 |
| `make-fillable <pdf>` | `--out f.pdf`, `--fields fields.json`, `--pages 1-3,5`, `--ocr auto\|off` (default auto, for pages with no text layer), `--replace` (drop existing fields; default keeps them and adds only non-touching slots), `--workers N` | fillable PDF; fields JSON = `{file, sha256, report, fields:[{page,name,kind:text\|comb\|checkbox,label,maxLength,box:{x,y,w,h},pdfRect,source}]}`. Works only from what the page draws (vector lines, box outlines, text); never reads an existing form. Exit 1 if its own check (valid AcroForm, no XFA, zero overlapping widgets) fails | FORM-01 |
| `fill <fillable.pdf>` | `--out f.pdf`, `--values v.json` or `--synthetic`, `--state s.json` (default `<out>.state.json`) | filled PDF with appearances drawn (shrinks text to fit); state JSON `{file, sha256, values, unknownKeys}`. Exit 1 when the PDF has no fields | FORM-02, FORM-06 |
| `roundtrip <fillable.pdf>` | `--out f.pdf`, `--values v.json` (default: synthetic text for every box, every check box ticked), `--state s.json` | headless Chromium + the PDF.js form viewer: types into the real inputs, clicks check boxes, saves with PDF.js `saveDocument()`, re-reads the saved file. State JSON `{total, filled, notShown, mismatches, expected, actual}`. Exit 0 only when every filled value survived | FORM-02 |
| `flatten-batch <dir>` | `--out dir` (required), `--values dir\|file.json` | per form `<name>.pdf` and `<name>.values.json`; `summary.json` (stable, no times); `run-log.json` (with times). One bad file never stops the run; exit 1 if any failed | FORM-06 |
| `redact <pdf>` | targets: `--pii ssn,ein,id9,account,card\|all`, `--keywords a,b`, `--keywords-file f`, `--regex re`, `--box 1:x,y,w,h`, `--signatures`, `--spec spec.json`, `--whole-word`; options: `--no-ocr`, `--verify-ocr matches\|all\|off`, `--raster-dpi N`, `--keep-metadata`; `--out f.pdf`, `--report r.json` | redacted PDF, written only if it passes its own verification (text extraction of every glyph, string objects, decoded streams, raw bytes, PDF.js text, OCR of the redacted pages). Report JSON: `hits` per target (hit counts), per-page counts, form values cleared, annotations removed, metadata stripped, objects dropped, verification checks and leaks. Exit 1 and no file when the proof fails | FORM-04, MAN-06 |
| `annotate <pdf>` | same targets as redact, `--mode highlight\|callout\|both`, `--color`, `--note "{target}: {match}"`, `--no-ocr`, `--out f.pdf`, `--report r.json` | PDF with Highlight and/or FreeText callout annotations (own appearance streams); report JSON with `hits` per target, counts per page | MAN-06 |

Harness wiring notes
- FORM-01: `flatten` the original, then `make-fillable --fields`; compare `fields[].pdfRect` (or the `/Rect` of the output's widgets) with the original's boxes. Check overlaps with pypdf on the output.
- FORM-02: `make-fillable` then `roundtrip`; the state JSON is the "JSON state dump". Re-read the saved PDF with pypdf.
- FORM-04: fill planted PII (any field), then `redact --pii all --signatures`; then extract text with pypdf/pdftotext and OCR the output; also `flatten` first works the same way.
- FORM-05: render `flatten` output and the original (forms drawn) at 150 dpi and compare.
- FORM-06: `flatten-batch dir --out out [--values valuesDir]`; assert no `/AcroForm` and OCR the visible values.
- MAN-06: `redact --keywords-file` on the manual; `annotate --mode both` for highlights and callouts; hit counts are in the report `hits`.
