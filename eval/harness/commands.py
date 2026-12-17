"""The one table that maps each goal to the PDFManager CLI command that produces its output.

Update this file when features land or command names change. Nothing else in the harness knows
command names. The harness runs:  npm run --silent cli -- <args...>   from the repository root.

Placeholders in args: {input} input file, {out} output file, {outdir} output folder (created),
and anything passed as keyword arguments by a test (for example {values} or {terms}).
`out_ext` is the extension of the {out} file the harness asks for. `stage` keys let one goal use
several commands (for example FORM-02 needs `fillable` and then the browser round trip).

CONTRACT the CLI is expected to follow (documented in docs/rubric/NOTES-WPH.md):
  exit 0 only when the output was fully written; non-zero otherwise; an unknown/unfinished command
  must exit non-zero and print "unknown command" or "not implemented" (harness reports Blocked);
  outputs go only to --out / --outdir; a text output is UTF-8; a JSON output is a single JSON document.
"""
from __future__ import annotations
from dataclasses import dataclass, field


@dataclass(frozen=True)
class Cmd:
    args: tuple[str, ...]
    out_ext: str = ""          # "" means {out} is not used; ".d" means {outdir}
    note: str = ""


def C(*args: str, ext: str = "", note: str = "") -> Cmd:
    return Cmd(tuple(args), ext, note)


COMMANDS: dict[str, Cmd] = {
    # newspapers
    "NEWS-01": C("ocr", "{input}", "--out", "{out}", "--format", "text", ext=".txt", note="clean UTF-8 text of the whole file"),
    "NEWS-02": C("searchable", "{input}", "--out", "{out}", ext=".pdf", note="searchable PDF, original page images untouched"),
    "NEWS-03": C("read", "{input}", "--out", "{out}", "--format", "md", ext=".md", note="linearised article stream in reading order"),
    "NEWS-04": C("blocks", "{input}", "--out", "{out}", ext=".json", note="JSON block manifest: [{page, box:[x0,y0,x1,y1] pts top-left, label, text}] (or {blocks:[...]})"),
    "NEWS-05": C("tables", "{input}", "--outdir", "{outdir}", ext=".d", note="CSV/JSON tables written into outdir"),
    "NEWS-06": C("batch", "ocr", "{indir}", "--out", "{outdir}", ext=".d", note="batch <command> <dir> --out <dir> (cli/README.md); run-log.json is ignored for determinism"),
    # books
    "BOOK-01": C("reflow", "{input}", "--out", "{out}", "--format", "md", ext=".md", note="running headers/footers/page numbers removed, paragraphs joined"),
    "BOOK-02": C("clean-text", "{input}", "--out", "{out}", ext=".txt", note="de-hyphenated text"),
    "BOOK-03": C("tts", "{input}", "--out", "{out}", ext=".txt", note="TTS-ready text; chunks separated by a blank line; footnotes at end of chapter"),
    "BOOK-04": C("docx", "{input}", "--out", "{out}", ext=".docx"),
    "BOOK-05": C("searchable", "{input}", "--out", "{out}", "--optimize", ext=".pdf"),
    "BOOK-06": C("bookmarks", "{input}", "--out", "{out}", "--toc-json", "{out}.toc.json", ext=".pdf", note="PDF with outline plus <out>.toc.json"),
    # manuals
    "MAN-01": C("read", "{input}", "--out", "{out}", "--format", "md", ext=".md", note="numbered steps and WARNING/CAUTION/NOTE callouts kept"),
    "MAN-02": C("tables", "{input}", "--outdir", "{outdir}", ext=".d"),
    "MAN-03": C("ocr", "{input}", "--out", "{out}", "--format", "text", ext=".txt"),
    "MAN-04": C("split", "{input}", "--outdir", "{outdir}", "--index", "{outdir}/index.json", ext=".d", note="one file per section plus index.json [{title,start_page,end_page,file}]"),
    "MAN-05": C("clean", "{input}", "--out", "{out}", ext=".pdf", note="deskew + compress without binarising figures"),
    "MAN-06": C("redact", "{input}", "--out", "{out}", "--terms-file", "{terms}", ext=".pdf", note="terms file: one literal per line"),
    # forms
    "FORM-01": C("fillable", "{input}", "--out", "{out}", ext=".pdf", note="input is the harness-flattened IRS form"),
    "FORM-02": C("fillable", "{input}", "--out", "{out}", ext=".pdf", note="then Playwright fill/save/re-read of the output"),
    "FORM-03": C("form-schema", "{input}", "--out", "{out}", ext=".json", note="JSON {fields:[{line_id,label,...}]}"),
    "FORM-04": C("redact", "{input}", "--out", "{out}", "--pii", "ssn,ein,account,routing", ext=".pdf"),
    "FORM-05": C("convert", "{input}", "--out", "{out}", ext=".pdf", note="conversion/flatten that must keep the page background"),
    "FORM-06": C("flatten", "{input}", "--out", "{out}", "--values-json", "{out}.values.json", ext=".pdf"),
    # research
    "RES-01": C("tables", "{input}", "--outdir", "{outdir}", ext=".d"),
    "RES-02": C("read", "{input}", "--out", "{out}", "--format", "md", ext=".md"),
    "RES-03": C("docx", "{input}", "--out", "{out}", "--math", "unicode", ext=".docx", note="Markdown or DOCX; harness reads either by extension"),
    "RES-04": C("searchable", "{input}", "--out", "{out}", ext=".pdf"),
    "RES-05": C("metadata", "{input}", "--out", "{out}", ext=".json"),
    "RES-06": C("clean", "{input}", "--out", "{out}", "--keep-vector", ext=".pdf"),
    # misc
    "MISC-01": C("ocr", "{input}", "--out", "{out}", "--format", "text", ext=".txt", note="or CSV of entry,page"),
    "MISC-02": C("tables", "{input}", "--outdir", "{outdir}", ext=".d", note="dotted leaders stripped"),
    "MISC-03": C("index-group", "{input}", "--out", "{out}", ext=".json", note="{groups:[{letter, entries:[{text,pages}]}]}"),
    "MISC-04": C("searchable", "{input}", "--out", "{out}", ext=".pdf"),
    "MISC-05": C("batch", "normalize", "{indir}", "--out", "{outdir}", ext=".d", note="normalised PDFs plus <outdir>/manifest.csv (columns output,pages)"),
    "MISC-06": C("index-viewer", "{input}", "--out", "{out}", ext=".html", note="self-contained HTML index viewer"),
}

# Stage 2 commands some tests use for the same goal (additional table rows).
EXTRA: dict[str, Cmd] = {
    "NEWS-06:serial": C("ocr", "{input}", "--out", "{out}", "--format", "text", ext=".txt"),
}

# Substrings (case-insensitive) in stderr/stdout of a non-zero run that mean "feature does not exist yet".
BLOCKED_MARKERS = (
    "unknown command", "unrecognized command", "not implemented", "not yet implemented", "unsupported command",
    "missing script", "no such command", "command not found", "is not a pdfmanager command",
)

EXTRA["DEGRADE:ocr"] = C("ocr", "{input}", "--out", "{out}", "--format", "text", ext=".txt")
EXTRA["DEGRADE:deskew"] = C("clean", "{input}", "--out", "{out}", "--deskew-only", ext=".pdf", note="skew test: output page is rendered and its residual angle measured")
EXTRA["DEGRADE:searchable"] = C("searchable", "{input}", "--out", "{out}", ext=".pdf")
