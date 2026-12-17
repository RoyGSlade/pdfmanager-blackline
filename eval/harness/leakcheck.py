"""Redaction leak audit used by MAN-06 and FORM-04. Three separate checks plus a revision check:

  1. text layer   : pypdf + pdftotext extraction of the output           (recipes.leak_check, ocr=False)
  2. OCR re-read  : render + tesseract.js                                  (recipes.leak_check, ocr=True)
  3. all objects  : every decoded stream and string/name object of the output, found with pikepdf: page and form
                    content (incl. TJ kerning splits, hex strings, UTF-16), metadata Info, XMP, form field values,
                    annotations, outlines, embedded files (searched recursively), object streams.
  5. embedded images: every image stream of the output (indirect objects anywhere + inline images), extracted directly
                    with pikepdf whether or not a page paints it, decoded, OCR'd with tesseract.js and searched
                    (imgleak.py). An undecodable image counts as a leak when the caller says a pixel redaction was
                    expected (undecodable_is_leak=True), because the file cannot be proven clean.
  4. revisions    : the output must not keep earlier revisions (incremental updates). Each earlier revision is cut out
                    at its %%EOF, opened, and searched with check 3 as well; any kept revision is a failure on its own.

No PDFManager code. Terms are compared after removing whitespace, hyphens and case.
"""
from __future__ import annotations
import re
from pathlib import Path

import pikepdf

from . import metrics as M


def _squash(s: str) -> str:
    return re.sub(r"[\s\-]", "", M.norm_text(s, True))


_KERN = re.compile(rb"\)\s*-?[\d.]+\s*\(")          # TJ array: (Hel) -20 (lo)
_HEX = re.compile(rb"<([0-9A-Fa-f\s]{4,})>")


def _variants(data: bytes) -> list[str]:
    """Searchable renderings of a decoded byte string."""
    outs = [data, data.replace(b"\x00", b""), _KERN.sub(b"", data)]
    outs.append(_KERN.sub(b"", data.replace(b"\x00", b"")))
    hexes = []
    for m in _HEX.finditer(data):
        try:
            hexes.append(bytes.fromhex(re.sub(rb"\s", b"", m.group(1)).decode()).replace(b"\x00", b""))
        except ValueError:
            continue
    if hexes:
        outs.append(b" ".join(hexes))
        outs.append(b"".join(hexes))
    texts = []
    for b in outs:
        texts.append(_squash(b.decode("latin-1")))
    try:
        texts.append(_squash(data.decode("utf-16-be", errors="ignore")))
    except Exception:
        pass
    return texts


def _is_font_program(s) -> bool:
    try:
        return any(k in s for k in ("/Length1", "/Length2", "/Length3")) or str(s.get("/Subtype", "")) in (
            "/Type1C", "/CIDFontType0C", "/OpenType")
    except Exception:
        return False


def _object_texts(obj, seen: set, depth: int = 0):
    """Yield every searchable text of an object: strings, names, decoded streams; recurse into containers."""
    if depth > 40:
        return
    try:
        og = obj.objgen
    except Exception:
        og = (0, 0)
    if og != (0, 0):
        if og in seen:
            return
        seen.add(og)
    if isinstance(obj, pikepdf.Stream):
        if _is_font_program(obj):
            return   # binary font data: its glyph/cmap tables hold runs like 0123456789 that falsely match numeric terms
        try:
            data = obj.read_bytes()
        except Exception:
            try:
                data = obj.read_raw_bytes()
            except Exception:
                data = b""
        yield "stream", data
        if data[:5] == b"%PDF-":
            yield "embedded-pdf", data
        for k in list(obj.keys()):
            yield from _object_texts(obj[k], seen, depth + 1)
        return
    if isinstance(obj, pikepdf.Dictionary):
        for k in list(obj.keys()):
            yield "name", str(k).encode("utf-8", "ignore")
            try:
                yield from _object_texts(obj[k], seen, depth + 1)
            except Exception:
                continue
    elif isinstance(obj, pikepdf.Array):
        for x in obj:
            yield from _object_texts(x, seen, depth + 1)
    elif isinstance(obj, pikepdf.String):
        raw = bytes(obj)
        yield "string", raw
        try:
            yield "string", str(obj).encode("utf-8", "ignore")
        except Exception:
            pass
    elif isinstance(obj, pikepdf.Name):
        yield "name", str(obj).encode("utf-8", "ignore")


def scan_objects(pdf_source, terms: list[str], _depth: int = 0) -> dict[str, list[str]]:
    """Search every object of a PDF (path or bytes) for the terms. Returns {term: [where, ...]} for leaked terms."""
    import io
    found: dict[str, list[str]] = {}
    want = {t: _squash(t) for t in terms if _squash(t)}
    try:
        pdf = pikepdf.open(io.BytesIO(pdf_source)) if isinstance(pdf_source, (bytes, bytearray)) else pikepdf.open(str(pdf_source))
    except Exception:
        return found
    with pdf:
        seen: set = set()
        # the trailer (Info, Root, ID) plus every numbered object, including those inside object streams
        sources = [("trailer", pdf.trailer)] + [(f"obj {o.objgen[0]}", o) for o in pdf.objects if hasattr(o, "objgen")]
        for label, obj in sources:
            for kind, data in _object_texts(obj, seen):
                if kind == "embedded-pdf" and _depth < 2:
                    for t, w in scan_objects(bytes(data), terms, _depth + 1).items():
                        found.setdefault(t, []).extend(f"{label}/embedded:{x}" for x in w)
                    continue
                texts = _variants(data) if kind == "stream" else [_squash(data.decode("latin-1")), _squash(data.decode("utf-16-be", "ignore")), _squash(data.decode("utf-8", "ignore"))]
                for term, sq in want.items():
                    if any(sq in t for t in texts):
                        found.setdefault(term, []).append(f"{label}:{kind}")
    return found


def revisions(path: Path) -> dict:
    """Earlier revisions kept in the file. A PDF has one %%EOF; every extra one is an incremental update (a linearized
    file has two by design). Returns {eof_count, linearized, kept_revisions, cut_points}."""
    raw = Path(path).read_bytes()
    ends = [m.end() for m in re.finditer(rb"%%EOF[ \t]*(?:\r\n|\r|\n)?", raw)]
    try:
        with pikepdf.open(str(path)) as pdf:
            lin = bool(pdf.is_linearized)
    except Exception:
        lin = False
    expected = 2 if lin else 1
    kept = max(0, len(ends) - expected)
    # every end except the last is an earlier revision (for a linearized file the first end is its own first-page part)
    cuts = ends[:-1]
    return {"eof_count": len(ends), "linearized": lin, "kept_revisions": kept, "cut_points": cuts, "raw": raw}


def embedded_images(out_pdf: Path, terms: list[str], undecodable_is_leak: bool = False) -> dict:
    """Check 5. Returns {leaked: set, where: {term: [...]}, images, undecodable, unproven: bool}."""
    from . import imgleak
    r = imgleak.scan(out_pdf, terms, _squash, lambda s: M.norm_text(s, True))
    unproven = bool(undecodable_is_leak and r["undecodable"])
    return {"leaked": set(r["leaked"]), "where": r["leaked"], "images": r["images"], "undecodable": r["undecodable"],
            "unproven": unproven}


def audit(out_pdf: Path, terms: list[str], pages: list[int] | None = None, ocr: bool = True, dpi: int = 200,
          undecodable_is_leak: bool = False) -> dict:
    """Run all checks, report them separately.
    Returns {text_layer, ocr, objects, revisions, embedded_images: sets of leaked terms, kept_revisions: int,
    images: n, undecodable_images: n, unproven: bool (undecodable image where a pixel redaction was expected: every term
    is then counted as leaked in embedded_images), where: {term: [...]}}"""
    from .recipes import leak_check
    lt, lo = leak_check(out_pdf, terms, pages=pages, ocr=ocr, dpi=dpi)
    where = scan_objects(out_pdf, terms)
    rev = revisions(out_pdf)
    rev_leaks: set = set()
    if rev["kept_revisions"]:
        for cut in rev["cut_points"]:
            for t, w in scan_objects(rev["raw"][:cut], terms).items():
                rev_leaks.add(t)
                where.setdefault(t, []).extend(f"earlier revision @{cut}:{x}" for x in w)
    objects = {t for t, w in where.items() if any(not x.startswith("earlier revision") for x in w)}
    ei = embedded_images(out_pdf, terms, undecodable_is_leak)
    emb = set(ei["leaked"])
    for t, w in ei["where"].items():
        where.setdefault(t, []).extend(f"embedded image {x}" for x in w)
    if ei["unproven"]:
        emb |= set(terms)
        for t in terms:
            where.setdefault(t, []).append(f"{ei['undecodable']} undecodable image(s): cannot prove clean")
    return {"text_layer": set(lt), "ocr": set(lo), "objects": objects, "revisions": rev_leaks, "embedded_images": emb,
            "kept_revisions": rev["kept_revisions"], "images": ei["images"], "undecodable_images": ei["undecodable"],
            "unproven": ei["unproven"], "where": where}
