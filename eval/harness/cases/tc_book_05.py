"""TC-BOOK-05: optimised searchable PDF: SSIM on pages 1-5 at 150 DPI, size ratio, search recall of original words.
The CLI input is image-only. Review round 2: the probe words are read from the page images (ground_truth/TC-BOOK-05.probes.json),\nbecause the original text layer holds only the page-1 notice that no page image carries."""
import json
from pathlib import Path
from .. import recipes as R, metrics as M, pdfutil as U, textfix as TF

GOAL, TC = "BOOK-05", "TC-BOOK-05"
PROBES = json.loads((Path(__file__).resolve().parents[2] / "ground_truth" / "TC-BOOK-05.probes.json").read_text())
FILES = ["gospelwoeslents01hallgoog_1891-01-01.pdf", "heandsheorapoet02storgoog_1884-01-01.pdf"]


def run(ctx):
    ss, ratios, rec = [], [], []
    for name in FILES:
        sub, _ = ctx.image_only(name, [1, 2, 3, 4, 5])
        r = ctx.cli("BOOK-05", sub, pages=5, tag=ctx.tag(name, 20))
        ss += R.ssim_pages(sub, r.out, [1, 2, 3, 4, 5], 150)
        ratios.append(r.out.stat().st_size / sub.stat().st_size)
        probe = PROBES["files"][name]["words"]       # vision-read from the page images, not from the original text layer
        out_t = M.norm_text(" ".join(U.text_layer_pages(r.out)), True)
        rec.append(sum(w in out_t for w in probe) / len(probe))
    TF.run_fixtures(ctx, "BOOK-05")   # review round 6c: text-survival check on generated scans that carry a hidden text layer (adds a cap only)
    sec = {"size_ratio": max(ratios), "pages_compared": len(ss)}
    if rec:
        sec["search_recall"] = R.mean(rec)
    return ctx.finish("ssim", R.mean(ss), sec, n=len(ss))
