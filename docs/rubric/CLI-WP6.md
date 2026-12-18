# CLI commands of WP6 (batch pipelines)

Run: `npm run -s cli -- <command> ...`. Exit code 0 only on full success, 1 when any file failed or was only partly done, 2 for usage errors. Put the folder before the options (a bare flag such as `--resume` or `--merge` would otherwise take the next word as its value).

## pipeline (NEWS-06)

```
pdfmanager pipeline <dir> --out <dir> [--steps recover,searchable,text,layout] [--pages 1-2] [--dpi N]
                    [--workers 2] [--page-budget 120] [--kind auto|newspaper|book|paper|manual]
                    [--resume] [--cache dir] [--no-image] [--no-deskew] [--no-columns] [--no-correct]
```
- Every PDF in `<dir>` (sorted, not recursive) goes through the steps in the order given. Default steps: `recover,searchable,text,layout`.
- Steps: `recover` (cut-off or unreadable file rebuilt first; healthy files pass through untouched; without this step a damaged file is an error), `searchable` (invisible OCR layer, `<name>.searchable.pdf`), `text` (reading stream as text with `[page N]` markers, `<name>.txt`), `layout` (typed block manifest, `<name>.blocks.json`, same schema as `layout`), `bookmarks` (`<name>.bookmarked.pdf`, `<name>.toc.json`), `split` (`split/<name>/NN-title.pdf|md`, `index.json`). `searchable`, `text` and `layout` share ONE OCR pass per page; `bookmarks` and `split` run the WP4 commands (use `--cache` so they share one read).
- Per file, a folder `<out>/<name>/` with the outputs and `provenance.json`: `{schema, source:{file, bytes, sha256}, tool:{name, version}, steps, settings, settingsHash, status, recovered, pages:{total, read, ocr, textLayer, timedOut[]}, words, blocks, outputs:[{file, sha256, bytes}], notes}`. No times, no absolute paths: byte-identical across runs.
- `<out>/summary.csv` (deterministic): `file,status,sha256,bytes,pages,pages_read,pages_ocr,pages_text_layer,pages_timed_out,words,blocks,recovered,outputs,note,pages_replaced` (pages_text_layer = pages that kept their own text; pages_ocr = pages read; pages_replaced = read pages whose existing hidden text layer was replaced). Status is `ok`, `partial` (pages over the time budget, pages dropped by recover) or `error`.
- `<out>/timing.csv`: `file,page,source,seconds,words` per page (this one carries times). `<out>/run-log.json`: the usual run log plus `settingsHash`, `settings`, `secondsPerPage`, `pagesRead`, `resumed`.
- Isolation: one bad file is recorded as an error and the next file starts. `--page-budget N` seconds (default 120, 0 = off): a page that takes longer is given up (its readers are replaced), recorded in `timing.csv` as `timeout`, and the file is `partial`.
- `--resume`: a file is skipped when its `provenance.json` has the same input SHA-256, settings hash and tool version, status `ok`, and every output still exists with the same SHA-256.
- `--pages 1-2` reads only those pages (the rest of each PDF is copied unchanged into the searchable PDF); use it to sample.
- Prints one line: files complete, files resumed, pages read, seconds, seconds per page.
- Goals: NEWS-06 (and the pipeline form of NEWS-02/NEWS-04 outputs).

## archive (MISC-05)

```
pdfmanager archive <dir> --out <dir> [--merge [--name archive]] [--split-every N] [--ocr missing|all|off]
                   [--max-ocr-pages N] [--no-recover] [--workers 2] [--page-budget 120]
```
- Each input: recovered if cut off, OCR text layer on pages with no text at all (`--ocr missing`, default; `all` also replaces hidden layers; `off` never), rewritten with the same metadata convention (Title = file name, Producer = PDFManager version, no dates).
- `--merge`: one merged PDF (`<name>.pdf`, bookmark per source file). `--split-every N`: every output cut into parts of at most N pages (`<name>.partNN.pdf`).
- Outputs: `<out>/pdf/*.pdf`; `manifest.csv` (`output_file,kind,source_files,first_source_page,last_source_page,pages_expected,pages_on_disk,pages_with_text,pages_ocr,bytes,sha256,valid`), `pages.csv` (`source_file,source_page,output_file,output_page,text_source,words`: one row per input page), `inputs.csv` (`source_file,sha256,bytes,status,pages_in,pages_out,recovered,error`), `manifest.json` (same plus totals and `check`).
- The outputs are read back from disk (pdf-lib and PDF.js) and compared with the manifest: `check.pagesAddUp` (pages in = pages out = rows in `pages.csv`), `check.everyOutputValid`. A file that cannot be read is listed with its error and left out of the totals; exit code is then 1.
- Output is byte-identical across runs.
- Goal: MISC-05.

## batch (extended)

`pdfmanager batch <command> <dir> --out <dir> [options] [--resume]` now also writes `summary.csv` (`file,command,status,sha256,outputs,output_sha256,error`) and records `settingsHash` in `run-log.json`; `--resume` skips files already done with the same input hash, command, options and tool version (outputs must still exist).
