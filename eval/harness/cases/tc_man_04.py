"""TC-MAN-04: section split: ranges cover every page once; boundaries equal printed section starts."""
import json
from pathlib import Path
from .. import recipes as R, pdfutil as U
from ..core import Failed

GOAL, TC = "MAN-04", "TC-MAN-04"


def ranges_from_index(data):
    rows = data.get("sections", data) if isinstance(data, dict) else data
    out = []
    for r in rows:
        s = r.get("start_page", r.get("startPage", r.get("start", r.get("from", r.get("first")))))
        e = r.get("end_page", r.get("endPage", r.get("end", r.get("to", r.get("last")))))
        if s is not None and e is not None:
            out.append((int(s), int(e)))
    return sorted(out)


def run(ctx):
    acc, cover = [], []
    for f in R.gt_files(ctx, "headings"):
        src = ctx.pdf(f["filename"])
        total = ctx.page_count(src)
        r = ctx.cli("MAN-04", src, pages=total, tag=ctx.tag(f["filename"], 20))
        idx = Path(r.out)                      # commands.py picks <outdir>/<name>/index.json
        if idx.name != "index.json" or not idx.exists():
            raise Failed("split wrote no index.json")
        rng = ranges_from_index(json.loads(idx.read_text()))
        if not rng:
            raise Failed("index.json has no page ranges")
        flat = [p for s, e in rng for p in range(s, e + 1)]
        ok = flat == list(range(1, total + 1))
        pdfs = sorted(idx.parent.glob("*.pdf"))
        if pdfs:
            ok = ok and sum(ctx.page_count(p) for p in pdfs) == total
        cover.append(1 if ok else 0)
        starts = {s for s, _ in rng}
        sec = [i for i in f["items"] if i.get("role", "section") in ("chapter", "section") and i["level"] <= 2] or f["items"]
        acc += [1.0 if i["page"] in starts else 0.0 for i in sec]
    return ctx.finish("boundary_accuracy", R.mean(acc), {"coverage_ok": min(cover) if cover else 0}, n=len(acc))
