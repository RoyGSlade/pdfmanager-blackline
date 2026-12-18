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
    pick: str = ""             # glob (inside {outdir}) of the one file that is "the output" when the CLI writes a folder


def C(*args: str, ext: str = "", note: str = "", pick: str = "") -> Cmd:
    return Cmd(tuple(args), ext, note, pick)


COMMANDS: dict[str, Cmd] = {
    # ---- newspapers
    # WP1 (OCR / searchable PDF) is not merged yet: ocr, searchable, clean keep their documented-by-guess names.
    "NEWS-01": C("ocr", "{input}", "--format", "text", "--out", "{out}", ext=".txt", note="WP1: clean UTF-8 text of the whole file"),
    "NEWS-02": C("searchable", "{input}", "--out", "{out}", ext=".pdf", note="WP1: searchable PDF, original page images untouched"),
    "NEWS-03": C("reflow", "{input}", "--kind", "newspaper", "--format", "md", "--out", "{out}", ext=".md", note="WP2: one reading stream, ads collected at the end of each page"),
    "NEWS-04": C("layout", "{input}", "--kind", "newspaper", "--out", "{out}", ext=".json", note="WP2: pdfmanager.blocks/1 manifest, blocks have type + bbox [x0,y0,x1,y1] in points"),
    "NEWS-05": C("tables", "{input}", "--out-dir", "{outdir}", ext=".d", pick="*.tables.json", note="WP3: <stem>.tables.json + one CSV per table"),
    "NEWS-05:parquet": C("parquet", "{input}", "--out-dir", "{outdir}", ext=".d", pick="*.parquet.json", note="WP3: <stem>.parquet.json {pages[], rejected[], structuredRows[]}"),
    "NEWS-06": C("pipeline", "{indir}", "--out", "{outdir}", ext=".d", note="WP6: recover/searchable/text/layout in one OCR pass; per-file folder + provenance.json + summary.csv (timing.csv and run-log.json carry times and are ignored for determinism). Earlier wiring with `batch ocr` measured Passed 4"),
    # ---- books
    "BOOK-01": C("reflow", "{input}", "--kind", "book", "--format", "md", "--out", "{out}", ext=".md", note="WP2: running heads/feet and page numbers dropped, paragraphs joined"),
    "BOOK-02": C("reflow", "{input}", "--kind", "book", "--format", "txt", "--out", "{out}", ext=".txt", note="WP2: de-hyphenated text (also writes nothing else)"),
    "BOOK-03": C("tts", "{input}", "--kind", "book", "--format", "txt", "--out", "{out}", ext=".txt", note="WP2: read-aloud text, paragraphs split by a blank line, notes at chapter end"),
    "BOOK-04": C("docx", "{input}", "--out", "{out}", ext=".docx", note="WP4: <out>.docx plus sibling .md, .images/, .docx.json"),
    "BOOK-05": C("searchable", "{input}", "--out", "{out}", ext=".pdf", note="WP1: no --optimize flag; image streams are never re-encoded"),
    "BOOK-06": C("bookmarks", "{input}", "--out", "{outdir}", ext=".d", pick="*.bookmarked.pdf", note="WP4: <name>.bookmarked.pdf + <name>.toc.json in the folder"),
    # ---- manuals
    "MAN-01": C("reflow", "{input}", "--kind", "manual", "--format", "md", "--out", "{out}", ext=".md", note="WP2: numbered steps and > **WARNING:** call-outs kept"),
    "MAN-02": C("tables", "{input}", "--out-dir", "{outdir}", ext=".d", pick="*.tables.json"),
    "MAN-03": C("ocr", "{input}", "--out", "{out}", "--format", "text", ext=".txt", note="WP1"),
    "MAN-04": C("split", "{input}", "--out", "{outdir}", "--format", "pdf", ext=".d", pick="*/index.json", note="WP4: <outdir>/<name>/NN-slug.pdf + index.json {sections:[{startPage,endPage,..}], coverage}"),
    "MAN-05": C("clean", "{input}", "--out", "{out}", ext=".pdf", note="WP1"),
    "MAN-06": C("redact", "{input}", "--keywords-file", "{terms}", "--out", "{out}", ext=".pdf", note="WP5: true redaction, verified; nothing written if the proof fails"),
    # ---- forms
    "FORM-01": C("make-fillable", "{input}", "--out", "{out}", ext=".pdf", note="WP5: input is the harness-flattened IRS form"),
    "FORM-02": C("make-fillable", "{input}", "--out", "{out}", ext=".pdf", note="WP5, then the harness's own Playwright fill/save/re-read (not the CLI roundtrip command)"),
    "FORM-03": C("form-schema", "{input}", "--out", "{out}", ext=".json", note="WP3: {fields:[{line,label,...}]}"),
    "FORM-04": C("redact", "{input}", "--pii", "all", "--signatures", "--out", "{out}", ext=".pdf", note="WP5"),
    "FORM-05": C("flatten", "{input}", "--out", "{out}", ext=".pdf", note="WP5: flatten a fillable form; background must stay"),
    "FORM-06": C("flatten", "{input}", "--out", "{out}", "--values-out", "{out}.values.json", ext=".pdf", note="WP5: <out>.values.json = {file, sha256, values}"),
    # ---- research
    "RES-01": C("tables", "{input}", "--out-dir", "{outdir}", ext=".d", pick="*.tables.json"),
    "RES-02": C("reflow", "{input}", "--kind", "paper", "--format", "md", "--out", "{out}", ext=".md"),
    "RES-03": C("docx", "{input}", "--out", "{out}", ext=".docx", note="WP4: DOCX is scored; the sibling .md ($$LaTeX$$) is reported as a secondary number"),
    "RES-04": C("searchable", "{input}", "--out", "{out}", ext=".pdf", note="WP1"),
    "RES-05": C("metadata", "{input}", "--out", "{out}", ext=".json", note="WP3: camelCase keys (reportNumber, reportId, ...)"),
    "RES-06": C("clean", "{input}", "--out", "{out}", "--force", ext=".pdf", note="review round 2: --force is the only way the CLI re-writes (compresses) a level scan; vector pages are still copied untouched"),
    # ---- misc
    "MISC-01": C("catalog", "{input}", "--out", "{out}", ext=".json", note="WP3: entries[] {heading, number, description, price, pageLabel, sourcePage}"),
    "MISC-02": C("listing", "{input}", "--out", "{out}", ext=".json", note="WP3: rows[] {page, column, label, values[], hadLeader}"),
    "MISC-03": C("index", "{input}", "--out", "{out}", ext=".json", note="WP3: groups[] {letter, entries[] {heading, pages[{text}]}}, report"),
    "MISC-04": C("searchable", "{input}", "--out", "{out}", ext=".pdf", note="WP1"),
    "MISC-05": C("archive", "{indir}", "--out", "{outdir}", ext=".d", note="WP6: <out>/pdf/*.pdf + manifest.csv (output_file, pages_expected, pages_on_disk, ...)"),
    "MISC-06": C("index-viewer", "{input}", "--out", "{out}", ext=".html", note="WP4: self-contained HTML index viewer"),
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

EXTRA["RES-06:plain"] = C("clean", "{input}", "--out", "{out}", ext=".pdf", note="secondary pass-through check: default clean leaves level scans and vector pages untouched")
EXTRA["DEGRADE:ocr"] = C("ocr", "{input}", "--out", "{out}", "--format", "text", ext=".txt")
EXTRA["DEGRADE:deskew"] = C("clean", "{input}", "--out", "{out}", ext=".pdf", note="skew test: output page is rendered and its residual angle measured")
EXTRA["DEGRADE:searchable"] = C("searchable", "{input}", "--out", "{out}", ext=".pdf")


# ---------------------------------------------------------------------------------------------------------------------
# Review round 5e: corpus-derived hints.
# A "hint" is a command-line option the harness adds because it knows the corpus category of the file (the kind of document), not because
# a user would have chosen it. A user of the app gets automatic detection unless the app shows them a control for the choice.
# Rule: the hinted run is the OFFICIAL score only for a goal whose every hint is a choice the app's UI offers the user (ui_offered=True,
# with the control quoted in ui_evidence). Everywhere else the AUTO run (hints dropped) is official and the hinted run is secondary.
# The CLI having the flag does not count: it has to be a visible control in the React UI (src/components/tools/runners/tools.ts, TOOLS).
# ---------------------------------------------------------------------------------------------------------------------
@dataclass(frozen=True)
class Hint:
    flag: str                  # the option as written in the args, e.g. "--kind"
    nvalues: int               # how many argument words follow it (0 for a switch)
    ui_offered: bool           # does the app's UI offer this same choice to the user?
    ui_evidence: str           # the control that was looked for, quoted from src/, or why there is none


_KIND_CONTROL = ("Since round 6 the app offers this choice: KIND_OPTION (src/components/tools/runners/kind.ts, id 'kind', "
                 "'What kind of document is it?', default 'auto') on Read as text, Page layout, Read aloud and Batch")
_KIND = Hint("--kind", 1, True, _KIND_CONTROL)

HINTS: dict[str, tuple[Hint, ...]] = {
    "NEWS-03": (_KIND,), "NEWS-04": (_KIND,),
    "BOOK-01": (_KIND,), "BOOK-02": (_KIND,), "BOOK-03": (_KIND,),
    "MAN-01": (_KIND,), "RES-02": (_KIND,),
    "RES-06": (Hint("--force", 0, True, "Since round 6: Tidy scans (more.ts id 'clean') has checkbox id 'force', 'Also tidy scans that are already level (whitens the paper)', default off"),),
}

# Options the harness passes that are NOT hints (kept here so the list of every goal's flags is complete and tested):
#   FORM-04 `--pii all --signatures`: the redact tool offers these as checkboxes (ids pii-ssn, pii-ein, pii-account, pii-card, pii-id9, signatures);
#   MAN-06 `--keywords-file`: the redact tool's textarea 'Words or phrases to remove' ("One per line"). The user states what to remove; no category is read.
#   `--format`, `--out`, `--out-dir`: output choices. Per-file page subsets: see PAGE_SUBSET_NOTE.
PAGE_SUBSET_NOTE = ("Most cases hand the CLI a PDF cut to the pages the ground truth covers (no --pages flag). The app's Pages box (PAGES_OPTION, "
                    "'Pages (optional)') lets a user pick pages, so a page range is a user choice, but the harness picks it from the ground truth per file. "
                    "It cannot be dropped (there is no key for the other pages); it is reported, not toggled.")


def goal_of(key: str) -> str:
    return key.split(":", 1)[0]


def hints_for(key: str) -> tuple[Hint, ...]:
    return HINTS.get(key, ()) if ":" not in key else ()


# Round 6 ruling (Fable): the app now offers the kind picker and the tidy 'force' checkbox, but AUTO stays the official mode for every
# hinted goal, because a user who leaves the defaults gets auto. The hinted score is still reported beside it (other_mode_*).
# ui_offered/ui_evidence stay as the record of what the UI offers; they no longer choose the official mode.
AUTO_ALWAYS_OFFICIAL = True


def official_mode(goal: str) -> str | None:
    """'auto' for every goal with hints (round 6 ruling). Without that ruling: 'hinted' when every hint is offered in the UI."""
    hs = HINTS.get(goal)
    if not hs:
        return None
    if AUTO_ALWAYS_OFFICIAL:
        return "auto"
    return "hinted" if all(h.ui_offered for h in hs) else "auto"


def strip_hints(key: str, args: tuple[str, ...] | list[str]) -> list[str]:
    """The args of a command with its corpus-derived hints removed (auto mode)."""
    drop = {h.flag: h.nvalues for h in hints_for(key)}
    out: list[str] = []
    i = 0
    args = list(args)
    while i < len(args):
        if args[i] in drop:
            i += 1 + drop[args[i]]
            continue
        out.append(args[i])
        i += 1
    return out
