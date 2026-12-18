"""Review round 6c: text survival. Independent of PDFManager code (pypdfium2 only).

A page-rewriting command (clean, compress/optimise, deskew, searchable/ocr output, redact, flatten, repair, bookmarks, split, pipeline ...)
must not destroy text that was extractable in its input. The harness measures the share of the INPUT's words (normalised) that are found
again in the OUTPUT's text, page by page, outside the regions the tool is meant to change. More than MAX_LOST_SHARE (2 %) lost caps the goal
at 2 through bands.json (metric `text_lost_share`) and apply_caps.

This adds a cap for destroyed text only. It changes no goal's metric, threshold or ground truth.

Words are NFKC-normalised, lower-cased, stripped of every character that is not a letter or digit; empty results are dropped. Loss is a
multiset difference per page (a word that occurs 3 times in the input and twice in the output lost one).
Page matching: when input and output have the same number of pages the comparison is page by page; otherwise (split, pipeline, merge)
the whole document is compared as one bag. For a folder of outputs the best count of each word over the files of the folder is used
(text, markdown, json and csv files count as well as PDFs: a pipeline run may carry the text in any of them).
Changed regions: `exclude_phrases` (redaction targets: the phrase's word sequence is removed from the input's words wherever it occurs) and
`regions` ({page: [(x0, y0, x1, y1)]} in points, origin top-left: input words inside them are not counted).

Review round 6d: a page that had NO USABLE TEXT in the input owes nothing. The cap is about losing text; a page whose layer was empty or junk
and which gains a reading is not a loss, and a junk layer that disappears is not a loss either. Rule (general, stated once, constants below):
a "real word" is a normalised token of at least 2 characters that is all digits, or has at least one vowel letter (a e i o u y, or any
non-ASCII letter) and no digit mixed in with letters beyond 40 % of its characters; a page has usable text when it has at least
MIN_REAL_WORDS (3) real words AND real words are at least MIN_REAL_SHARE (50 %) of all its words. Such pages are removed from both the lost
count and the input-word denominator (their words are not counted at all) and counted in `pages_no_usable` (with `words_no_usable`). Pages with
zero words behave as before (nothing owed). Usable is decided on the words that would be counted (after redaction targets and regions are
removed). Output text is never judged: only the input decides what is owed. No goal's metric is touched.
"""
from __future__ import annotations
import re
import unicodedata
from collections import Counter
from pathlib import Path

MAX_LOST_SHARE = 0.02
MIN_REAL_WORDS = 3      # review round 6d: fewer real words than this on an input page = no usable text
MIN_REAL_SHARE = 0.5    # review round 6d: real words must be at least this share of the page's words
_VOWELS = set("aeiouy")
TEXT_SUFFIXES = (".txt", ".md", ".json", ".csv", ".html")
_NON_ALNUM = re.compile(r"[\W_]+", re.UNICODE)


def norm_word(w: str) -> str:
    return _NON_ALNUM.sub("", unicodedata.normalize("NFKC", w).lower())


def norm_words(text: str) -> list[str]:
    return [t for t in (norm_word(w) for w in text.split()) if t]


def is_real_word(w: str) -> bool:
    """A word a reader could read: 2+ characters, and either all digits or containing a vowel letter (or a non-ASCII letter),
    with digits making up at most 40 % of a word that mixes letters and digits."""
    if len(w) < 2:
        return False
    if w.isdigit():
        return True
    if not any(c in _VOWELS or (c.isalpha() and not c.isascii()) for c in w):
        return False
    return sum(c.isdigit() for c in w) <= 0.4 * len(w)


def has_usable_text(words: list[str]) -> bool:
    real = sum(1 for w in words if is_real_word(w))
    return real >= MIN_REAL_WORDS and real >= MIN_REAL_SHARE * len(words)


def drop_unusable_pages(pages: list[list[str]]) -> tuple[list[list[str]], int, int]:
    """(pages with unusable ones emptied, number of pages with no usable text (empty pages included), junk words dropped)."""
    out, n_pages, n_words = [], 0, 0
    for pg in pages:
        if has_usable_text(pg):
            out.append(pg)
        else:
            n_pages += 1
            n_words += len(pg)
            out.append([])
    return out, n_pages, n_words


def pdf_pages(path: Path, regions: dict[int, list] | None = None) -> list[list[str]]:
    """Normalised words per page of a PDF (invisible OCR text included). With `regions` the words inside them are left out.
    An unreadable file gives []."""
    import pypdfium2 as pdfium
    try:
        pdf = pdfium.PdfDocument(str(path))
    except Exception:
        return []
    out: list[list[str]] = []
    try:
        for i in range(len(pdf)):
            try:
                tp = pdf[i].get_textpage()
                words = norm_words(tp.get_text_range())
                if regions and regions.get(i + 1):
                    h = pdf[i].get_size()[1]
                    gone: list[str] = []
                    for (x0, y0, x1, y1) in regions[i + 1]:
                        gone += norm_words(tp.get_text_bounded(left=x0, bottom=h - y1, right=x1, top=h - y0))
                    c = Counter(gone)
                    kept = []
                    for w in words:
                        if c.get(w, 0) > 0:
                            c[w] -= 1
                        else:
                            kept.append(w)
                    words = kept
                out.append(words)
            except Exception:
                out.append([])
    finally:
        pdf.close()
    return out


def text_file_words(path: Path) -> list[str]:
    try:
        return norm_words(path.read_text(encoding="utf-8", errors="replace"))
    except Exception:
        return []


def drop_phrases(words: list[str], phrases: list[str]) -> list[str]:
    """Remove every occurrence of each phrase's word sequence from `words` (the redaction targets are meant to disappear)."""
    seqs = [s for s in (norm_words(p) for p in phrases) if s]
    seqs.sort(key=len, reverse=True)
    if not seqs:
        return words
    out, i = [], 0
    while i < len(words):
        for s in seqs:
            if words[i:i + len(s)] == s:
                i += len(s)
                break
        else:
            out.append(words[i])
            i += 1
    return out


def lost_words(in_pages: list[list[str]], out_pages: list[list[str]]) -> tuple[int, int, list[tuple[int, int]]]:
    """(input words, lost words, per page [(words, lost)]). Page by page when the page counts agree, else one bag."""
    if in_pages and len(in_pages) == len(out_pages):
        per = []
        for a, b in zip(in_pages, out_pages):
            lost = sum(((Counter(a) - Counter(b)).values()))
            per.append((len(a), lost))
        return sum(p[0] for p in per), sum(p[1] for p in per), per
    a = Counter(w for pg in in_pages for w in pg)
    b = Counter(w for pg in out_pages for w in pg)
    n, lost = sum(a.values()), sum((a - b).values())
    return n, lost, [(n, lost)]


def output_pages(out: Path | list[Path]) -> list[list[str]]:
    """Pages of one output PDF, or (for a folder or a list of files) one pseudo-page: the best count of each word over the PDFs and text files."""
    if not isinstance(out, list):
        out = Path(out)
        if out.is_file():
            return pdf_pages(out) if out.suffix.lower() == ".pdf" else [text_file_words(out)]
    files = out if isinstance(out, list) else sorted(out.rglob("*"))
    best: Counter = Counter()
    for p in files:
        if not p.is_file():
            continue
        suf = p.suffix.lower()
        if suf == ".pdf":
            words = [w for pg in pdf_pages(p) for w in pg]
        elif suf in TEXT_SUFFIXES:
            words = text_file_words(p)
        else:
            continue
        for w, n in Counter(words).items():
            if n > best[w]:
                best[w] = n
    return [list(best.elements())]


def survival(src: Path, out: Path | list[Path], exclude_phrases: list[str] | None = None, regions: dict[int, list] | None = None) -> dict:
    """Text survival of one run. src is the input PDF; out is the output PDF or folder.
    Returns {"words": n_in, "lost": n, "lost_share": float, "worst_page_share": float, "pages": n}."""
    ins = pdf_pages(Path(src), regions)
    if exclude_phrases:
        ins = [drop_phrases(pg, exclude_phrases) for pg in ins]
    ins, no_use, no_use_words = drop_unusable_pages(ins)
    outs = output_pages(out if isinstance(out, list) else Path(out))
    n, lost, per = lost_words(ins, outs)
    worst = max((l / w for w, l in per if w >= 10), default=0.0)
    return {"words": n, "lost": lost, "lost_share": (lost / n) if n else 0.0, "worst_page_share": worst, "pages": len(ins),
            "pages_no_usable": no_use, "words_no_usable": no_use_words}


def pooled(runs: list[dict]) -> dict:
    n = sum(r["words"] for r in runs)
    lost = sum(r["lost"] for r in runs)
    return {"words": n, "lost": lost, "lost_share": (lost / n) if n else 0.0,
            "worst_page_share": max((r["worst_page_share"] for r in runs), default=0.0),
            "pages_no_usable": sum(r.get("pages_no_usable", 0) for r in runs),
            "words_no_usable": sum(r.get("words_no_usable", 0) for r in runs)}
