"""TC-FORM-03: JSON form schema pairs line numbers with labels (truth: printed lines read from the page images)."""
from rapidfuzz import fuzz
from .. import recipes as R, metrics as M, pdfutil as U, formutil as F

GOAL, TC = "FORM-03", "TC-FORM-03"


def pairs(data):
    rows = data.get("fields", data.get("lines", data)) if isinstance(data, dict) else data
    out = []
    for r in rows if isinstance(rows, list) else []:
        lid = r.get("line_id", r.get("line", r.get("id", r.get("number"))))
        lab = r.get("label", r.get("text", r.get("name", "")))
        if lid is not None:
            out.append((str(lid).strip().lower().rstrip("."), M.norm_text(str(lab), True)))
    return out


def run(ctx):
    ok = n = 0
    for f in R.gt_files(ctx, "form_lines"):
        src = ctx.pdf(f["filename"])
        flat = ctx.outdir / f"flat-{f['filename']}"
        F.flatten_form(src, flat)
        r = ctx.cli("FORM-03", flat, pages=ctx.page_count(src), tag=ctx.tag(f["filename"], 12))
        got = pairs(U.load_json(r.out))
        for it in f["items"]:
            n += 1
            lid = it["line_id"].strip().lower().rstrip(".")
            lab = M.norm_text(it["label"], True)[:60]
            ok += any(g[0] == lid and fuzz.partial_ratio(lab, g[1]) >= 80 for g in got)
    return ctx.finish("line_pairing", ok / n if n else None, {"lines": n})
