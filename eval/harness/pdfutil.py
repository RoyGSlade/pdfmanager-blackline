"""PDF/image helpers used by the tests. Independent of PDFManager code."""
from __future__ import annotations
import csv
import io
import json
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path

from .core import ROOT

OCR_PROBE = Path(__file__).resolve().parent / "ocr_probe.mjs"


def render(path: Path, page: int, dpi: int = 150):
    """Render 1-based page to a PIL RGB image (pypdfium2)."""
    import pypdfium2 as pdfium
    pdf = pdfium.PdfDocument(str(path))
    try:
        return pdf[page - 1].render(scale=dpi / 72).to_pil().convert("RGB")
    finally:
        pdf.close()


def render_crop(path: Path, page: int, box_pts, dpi: int = 150):
    im = render(path, page, dpi)
    k = dpi / 72
    x0, y0, x1, y1 = [int(round(v * k)) for v in box_pts]
    return im.crop((max(0, x0), max(0, y0), min(im.width, x1), min(im.height, y1)))


def page_size(path: Path, page: int) -> tuple[float, float]:
    import pypdfium2 as pdfium
    pdf = pdfium.PdfDocument(str(path))
    try:
        w, h = pdf[page - 1].get_size()
        return float(w), float(h)
    finally:
        pdf.close()


def text_layer_pages(path: Path) -> list[str]:
    from pypdf import PdfReader
    r = PdfReader(str(path), strict=False)
    out = []
    for p in r.pages:
        try:
            out.append(p.extract_text() or "")
        except Exception:
            out.append("")
    return out


def pdftotext(path: Path, first: int | None = None, last: int | None = None) -> str:
    cmd = ["pdftotext", "-layout"]
    if first:
        cmd += ["-f", str(first)]
    if last:
        cmd += ["-l", str(last)]
    cp = subprocess.run(cmd + [str(path), "-"], capture_output=True, text=True, timeout=300)
    return cp.stdout


def words(path: Path, page: int) -> list[dict]:
    """Words with boxes in points, origin top-left: [{text, box}]."""
    import pdfplumber
    with pdfplumber.open(str(path)) as pdf:
        pg = pdf.pages[page - 1]
        return [{"text": w["text"], "box": [w["x0"], w["top"], w["x1"], w["bottom"]]} for w in pg.extract_words(use_text_flow=False)]


def ocr_images(images: list) -> list[str]:
    """OCR PIL images with tesseract.js (independent re-read)."""
    with tempfile.TemporaryDirectory() as td:
        paths = []
        for i, im in enumerate(images):
            p = Path(td) / f"p{i}.png"
            im.save(p)
            paths.append(str(p))
        if not paths:
            return []
        cp = subprocess.run(["node", str(OCR_PROBE), *paths], cwd=ROOT, capture_output=True, text=True, timeout=1800)
        if cp.returncode != 0:
            raise RuntimeError("ocr probe failed: " + cp.stderr[-200:])
        d = json.loads(cp.stdout)
        return [d[p] for p in paths]


def ocr_pdf_pages(path: Path, pages: list[int], dpi: int = 200) -> str:
    return "\n".join(ocr_images([render(path, p, dpi) for p in pages]))


# ---- output readers -----------------------------------------------------

def read_text_output(path: Path) -> str:
    """Text of a CLI output: .txt/.md/.html as is, .json flattened, .docx paragraphs, .pdf text layer."""
    suf = path.suffix.lower()
    if suf in (".txt", ".md", ".html", ".htm", ".csv"):
        return path.read_text(encoding="utf-8", errors="replace")
    if suf == ".json":
        return json.dumps(json.loads(path.read_text(encoding="utf-8")), ensure_ascii=False)
    if suf == ".docx":
        import docx
        d = docx.Document(str(path))
        parts = [p.text for p in d.paragraphs]
        for t in d.tables:
            for r in t.rows:
                parts.append(" | ".join(c.text for c in r.cells))
        return "\n".join(parts)
    if suf == ".pdf":
        return "\n".join(text_layer_pages(path))
    return path.read_text(encoding="utf-8", errors="replace")


@dataclass
class Table:
    rows: list[list[str]]
    source: str = ""
    page: int | None = None
    header_lines: list | None = None   # the tool's printed header lines (pdfmanager.tables `headerRows`), when it gives them
    header_joined: bool = False   # rows[0] is the header with all printed header lines joined per column (pdfmanager.tables `header`)


def load_tables(outdir: Path) -> list[Table]:
    """Read every CSV and JSON table the CLI wrote into outdir.
    JSON accepted: [[...rows]], {"rows": [[...]]}, {"tables": [{"rows": [[...]], "page": n}]}, list of such."""
    tables: list[Table] = []
    outdir = Path(outdir)
    if outdir.is_file():
        if outdir.name.endswith(".tables.json"):
            outdir = outdir.parent           # the picked file stands for its folder (JSON + CSVs of one run)
        else:
            return _tables_from_file(outdir)
    native = [p for p in Path(outdir).rglob("*.tables.json")]   # pdfmanager.tables: the CSVs next to it repeat the same tables
    for p in native:
        tables.extend(pdfmanager_tables(json.loads(p.read_text(encoding="utf-8")), p.name))
    for p in sorted(Path(outdir).rglob("*")):
        if native and p.suffix.lower() in (".csv", ".json"):
            continue
        if p.suffix.lower() == ".csv":
            with open(p, newline="", encoding="utf-8", errors="replace") as f:
                tables.append(Table([list(r) for r in csv.reader(f)], p.name))
        elif p.suffix.lower() == ".json":
            try:
                data = json.loads(p.read_text(encoding="utf-8"))
            except Exception:
                continue
            tables.extend(_json_tables(data, p.name))
    return tables


def _tables_from_file(p: Path) -> list[Table]:
    if p.suffix.lower() == ".csv":
        with open(p, newline="", encoding="utf-8", errors="replace") as f:
            return [Table([list(r) for r in csv.reader(f)], p.name)]
    data = json.loads(p.read_text(encoding="utf-8"))
    if isinstance(data, dict) and data.get("recordType") == "pdfmanager.listing":
        return listing_tables(data, p.name)
    if isinstance(data, dict) and data.get("recordType") == "pdfmanager.tables":
        return pdfmanager_tables(data, p.name)
    return _json_tables(data, p.name)


def listing_tables(data: dict, src: str) -> list[Table]:
    """pdfmanager.listing/1: rows[] {page, column, label, values[]}. One table per page; a row is [label] + values as printed."""
    by_page: dict = {}
    for r in data.get("rows", []):
        by_page.setdefault(r.get("page"), []).append([str(r.get("label", ""))] + [_cell_text(v) for v in r.get("values", [])])
    return [Table(rows, src, pg) for pg, rows in sorted(by_page.items(), key=lambda kv: (kv[0] is None, kv[0]))]


def _cell_text(c) -> str:
    return str(c.get("text", "")) if isinstance(c, dict) else str(c)


def pdfmanager_tables(data: dict, src: str) -> list[Table]:
    """pdfmanager.tables/1: tables[] with `header` (header rows joined per column) and `rows` (lists of cells {text, kind, ...}).
    A table is the joined header row followed by the data rows, cell text as read."""
    out = []
    for t in data.get("tables", []):
        rows = [[_cell_text(c) for c in r] for r in t.get("rows", [])]
        if t.get("header"):
            rows = [[str(x) for x in t["header"]]] + rows
        lines = [[str(x) for x in r] for r in t.get("headerRows") or []]
        out.append(Table(rows, src, t.get("page"), header_lines=lines or None, header_joined=bool(t.get("header"))))
    return out


def _json_tables(data, src) -> list[Table]:
    out = []
    if isinstance(data, dict):
        if "tables" in data:
            for t in data["tables"]:
                out.extend(_json_tables(t, src))
        elif "rows" in data and isinstance(data["rows"], list):
            rows = data["rows"]
            if rows and isinstance(rows[0], dict):
                keys = list(rows[0].keys())
                rows = [keys] + [[str(r.get(k, "")) for k in keys] for r in rows]
            out.append(Table([[str(c) for c in r] for r in rows], src, data.get("page")))
    elif isinstance(data, list):
        if data and all(isinstance(r, list) for r in data):
            out.append(Table([[str(c) for c in r] for r in data], src))
        else:
            for t in data:
                out.extend(_json_tables(t, src))
    return out


def load_json(path: Path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


STRIP_VERSION = "v2"   # bump when strip_text_layer changes: it is part of every cached subset's key


def _strip_ops(ops) -> tuple[list, int]:
    keep, intext, removed = [], False, 0
    for operands, op in ops:
        name = str(op)
        if name == "BT":
            intext = True
            removed += 1
            continue
        if name == "ET":
            intext = False
            continue
        if not intext:
            keep.append((operands, op))
    return keep, removed


def strip_text_layer(src: Path, dst: Path) -> int:
    """Make an image-only copy: remove every text object (BT..ET) from each page's content and, recursively,
    from every Form XObject reachable from a page, so an inherited hidden layer (Internet Archive, Google, an
    earlier OCR) cannot supply text. Images, paths and annotations stay. Deterministic output (fixed ID).
    Returns the number of text objects removed."""
    import pikepdf
    removed = 0
    seen: set = set()

    def do_form(xobj, depth=0):
        nonlocal removed
        og = xobj.objgen
        if og in seen or depth > 8:
            return
        seen.add(og)
        if str(xobj.get("/Subtype", "")) == "/Form":
            try:
                keep, n = _strip_ops(pikepdf.parse_content_stream(xobj))
                removed += n
                if n:
                    xobj.write(pikepdf.unparse_content_stream(keep))
            except Exception:
                pass
        do_resources(xobj.get("/Resources"), depth + 1)

    def do_resources(res, depth=0):
        if res is None or depth > 8:
            return
        xo = res.get("/XObject")
        if xo is not None:
            for k in list(xo.keys()):
                try:
                    do_form(xo[k], depth)
                except Exception:
                    continue

    with pikepdf.open(str(src)) as pdf:
        for page in pdf.pages:
            try:
                ops = pikepdf.parse_content_stream(page)
            except Exception:
                ops = None
            if ops is not None:
                keep, n = _strip_ops(ops)
                removed += n
                page.Contents = pdf.make_stream(pikepdf.unparse_content_stream(keep))
            do_resources(page.get("/Resources"))
        if "/ID" in pdf.trailer:
            del pdf.trailer["/ID"]
        pdf.save(str(dst), deterministic_id=True)
    return removed


def text_chars(path: Path) -> int:
    """Alphanumeric characters any of the text extractors still finds in the file (pypdf and pdftotext)."""
    import re
    n = 0
    try:
        n += sum(len(re.findall(r"\w", t)) for t in text_layer_pages(path))
    except Exception:
        pass
    try:
        n += len(re.findall(r"\w", pdftotext(path)))
    except Exception:
        pass
    return n


def image_only_report(path: Path) -> dict:
    """{pages, images, text_chars} of a supposedly image-only PDF."""
    import pikepdf
    with pikepdf.open(str(path)) as pdf:
        pages = len(pdf.pages)
        images = sum(len(p.get_images()) if hasattr(p, "get_images") else len(list(p.images)) for p in pdf.pages)
    return {"pages": pages, "images": images, "text_chars": text_chars(path)}
