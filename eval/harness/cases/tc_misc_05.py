"""TC-MISC-05: batch normalise four index PDFs: all outputs valid, manifest page counts exact."""
import csv
from pathlib import Path
from ..batchcheck import batch_run
from .. import recipes as R

GOAL, TC = "MISC-05", "TC-MISC-05"
FILES = ["sim_dial_1917_63_index_1917-01-01.pdf", "sim_dial_1918_64_index_1918-01-01.pdf",
         "sim_journal-of-religion_1925_5_index_1925-01-01.pdf", "sim_wireless-age_1913-1914_1_index_1913-01-01.pdf"]


def run(ctx):
    res = batch_run(ctx, "MISC-05", FILES, normalize=True, twice=False)
    mf = res["manifest"]
    rows = list(csv.DictReader(open(mf, newline="", encoding="utf-8"))) if mf.exists() else []
    exact = 0
    outs = [p for p in Path(res["outdir"]).rglob("*.pdf")]
    valid = sum(ctx.page_count(p) > 0 for p in outs)
    for r in rows:
        name = r.get("output_file") or r.get("output") or r.get("file") or r.get("path") or ""
        pages = r.get("pages_expected") or r.get("pages") or r.get("page_count") or ""   # archive: the manifest's claim
        cands = [p for p in outs if name and (p.name == Path(name).name)]
        if cands and str(pages).strip().isdigit() and int(pages) == ctx.page_count(cands[0]):
            exact += 1
    total_in = sum(ctx.page_count(ctx.pdf(f)) for f in FILES)
    total_out = sum(ctx.page_count(p) for p in outs)
    comp = min(res["completion"], valid / len(FILES) if FILES else 0, 1.0 if total_in == total_out else 0.9)
    acc = exact / len(FILES)
    ctx.note(f"rows={len(rows)} outputs={len(outs)} pages in={total_in} out={total_out}")
    return ctx.finish("manifest_accuracy", min(comp, acc), {"completion": comp, "manifest_exact": acc}, n=len(FILES))
