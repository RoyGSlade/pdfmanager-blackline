"""Shared batch checks for NEWS-06 and MISC-05."""
from __future__ import annotations
import hashlib
import os
import time
from pathlib import Path

from .core import Ctx, Failed, Blocked


def tree_hash(d: Path) -> dict[str, str]:
    out = {}
    for p in sorted(Path(d).rglob("*")):
        if p.is_file() and p.name not in ("run-log.json", "timing.csv") and not p.name.endswith(".log"):   # run-log.json and timing.csv carry wall-clock times by design
       
            out[str(p.relative_to(d))] = hashlib.sha256(p.read_bytes()).hexdigest()
    return out


def pipeline_text_report(outdir: Path) -> dict:
    """Review round 6e: where the text of a `pipeline` run came from, read from the pipeline's OWN report (summary.csv columns
    pages, pages_ocr, pages_text_layer, pages_replaced), never inferred from the output files. Returns
    {"known": bool, "pages", "ocr", "text_layer", "replaced" (None when the report has no such column), "sentence"}."""
    import csv
    path = Path(outdir) / "summary.csv"
    if not path.is_file():
        return {"known": False, "sentence": "OCR page count not reported: the pipeline wrote no summary.csv"}
    with open(path, newline="", encoding="utf-8", errors="replace") as fh:
        rows = list(csv.DictReader(fh))
    need = ("pages", "pages_ocr", "pages_text_layer")
    if not rows or any(c not in rows[0] for c in need):
        return {"known": False, "sentence": "OCR page count not reported: summary.csv has no pages_ocr / pages_text_layer column"}

    def tot(col):
        return sum(int(float(r[col])) for r in rows if (r.get(col) or "").strip() != "")
    pages, ocr, layer = tot("pages"), tot("pages_ocr"), tot("pages_text_layer")
    replaced = tot("pages_replaced") if "pages_replaced" in rows[0] else None
    if ocr == 0 and layer == pages:
        sentence = f"OCR ran on 0 of {pages} pages; text is the archive's own layer"
    else:
        sentence = f"OCR ran on {ocr} of {pages} pages; the archive's own layer was used on {layer} pages"
    if replaced:
        sentence += f"; the existing text layer was REPLACED on {replaced} pages"
    return {"known": True, "pages": pages, "ocr": ocr, "text_layer": layer, "replaced": replaced, "sentence": sentence}


def stripped_run(ctx: Ctx, key: str, files: list[str]) -> dict | None:
    """Review round 6e: a SECONDARY run of the same command on the same files with the text layer stripped (Ctx.image_only, the
    stripping every other case uses). Its time, completion and report are returned; it never touches the case's timing, did_work,
    text-survival or run list, so it cannot change the official score. None when the run could not be made (reason in a note)."""
    saved = (ctx.cli_seconds, ctx.cli_pages, len(ctx.runs), len(ctx.survival))
    indir = ctx.outdir / "in-stripped"
    indir.mkdir(parents=True, exist_ok=True)
    pages = 0
    try:
        for f in files:
            n = ctx.page_count(ctx.pdf(f))
            dst, _ = ctx.image_only(f, list(range(1, n + 1)))
            pages += n
            link = indir / f
            if not link.exists():
                os.symlink(dst, link)
        r = ctx.cli(key, None, out_name="stripped", check=False, indir=str(indir), passthrough=True)
    except Blocked:
        raise
    except Exception as e:
        ctx.note(f"stripped run not made: {type(e).__name__}: {str(e)[:100]}")
        return None
    finally:
        ctx.cli_seconds, ctx.cli_pages = saved[0], saved[1]
        del ctx.runs[saved[2]:]
        del ctx.survival[saved[3]:]
    outdir = ctx.outdir / "stripped.d"
    produced = 0
    for f in files:
        stem = Path(f).stem
        produced += any(p.is_file() and stem[:30] in p.name and p.suffix.lower() in (".md", ".json", ".txt", ".pdf", ".csv") for p in outdir.rglob("*"))
    return {"rc": r.returncode, "completion": produced / len(files), "pages": pages,
            "sec_per_page": (r.elapsed / pages) if pages else 0.0, "report": pipeline_text_report(outdir)}


def batch_run(ctx: Ctx, key: str, files: list[str], normalize: bool, twice: bool = True) -> dict:
    indir = ctx.outdir / "in"
    indir.mkdir(parents=True, exist_ok=True)
    pages = 0
    for f in files:
        src = ctx.pdf(f)
        pages += ctx.page_count(src)
        dst = indir / f
        if not dst.exists():
            os.symlink(src, dst)
    r = ctx.cli(key, None, out_name="run1", pages=pages, check=False, indir=str(indir))
    outdir = ctx.outdir / "run1.d"
    produced = nonempty = 0
    for f in files:
        stem = Path(f).stem
        hits = [p for p in outdir.rglob("*") if p.is_file() and stem[:30] in p.name and p.suffix.lower() in (".md", ".json", ".txt", ".pdf", ".csv")]
        produced += bool(hits)
        nonempty += any(p.stat().st_size > 0 for p in hits)
    det = None
    if twice and r.returncode == 0 and produced == len(files):
        r2 = ctx.cli(key, None, out_name="run2", check=False, indir=str(indir))
        det = tree_hash(outdir) == tree_hash(ctx.outdir / "run2.d") if (ctx.outdir / "run2.d").exists() else False
    return {"rc": r.returncode, "produced": produced, "completion": produced / len(files), "nonempty": nonempty / len(files),
            "deterministic": bool(det) if det is not None else False, "pages": pages,
            "sec_per_page": (r.elapsed / pages) if pages else 0.0, "outdir": outdir, "manifest": outdir / "manifest.csv"}
