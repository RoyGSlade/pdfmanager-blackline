"""Shared batch checks for NEWS-06 and MISC-05."""
from __future__ import annotations
import hashlib
import os
import time
from pathlib import Path

from .core import Ctx, Failed


def tree_hash(d: Path) -> dict[str, str]:
    out = {}
    for p in sorted(Path(d).rglob("*")):
        if p.is_file() and p.name not in ("run-log.json", "timing.csv") and not p.name.endswith(".log"):   # run-log.json and timing.csv carry wall-clock times by design
       
            out[str(p.relative_to(d))] = hashlib.sha256(p.read_bytes()).hexdigest()
    return out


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
