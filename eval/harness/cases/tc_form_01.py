"""TC-FORM-01: flat page -> fillable. Truth = field boxes of the original fillable IRS form (independent source)."""
from .. import formutil as F, metrics as M
from ..core import Failed

GOAL, TC = "FORM-01", "TC-FORM-01"
FILES = ["irs_fw4.pdf", "irs_fw9.pdf", "irs_f1040.pdf"]


def run(ctx):
    tp = fp = fn = 0
    by_type = {"text": [0, 0], "checkbox": [0, 0]}
    overlaps, valid = 0, []
    for name in FILES:
        src = ctx.pdf(name)
        truth = [b for b in F.field_boxes(src) if b["type"] in ("text", "checkbox")]
        flat = ctx.outdir / f"flat-{name}"
        F.flatten_form(src, flat)
        r = ctx.cli("FORM-01", flat, pages=ctx.page_count(src), tag=name[:12])
        rep = F.acroform_report(r.out)
        valid.append(1 if rep["valid"] else 0)
        overlaps += rep["overlaps"]
        pred = [b for b in F.field_boxes(r.out) if b["type"] in ("text", "checkbox", "choice")]
        for pg in {b["page"] for b in truth} | {b["page"] for b in pred}:
            t = [b for b in truth if b["page"] == pg]
            p = [b for b in pred if b["page"] == pg]
            a, b_, c, _ = M.match_boxes([x["box"] for x in t], [x["box"] for x in p], 0.5)
            tp += a; fp += b_; fn += c
            for typ in by_type:
                tt = [x["box"] for x in t if x["type"] == typ]
                pp = [x["box"] for x in p if x["type"] == typ]
                m = M.match_boxes(tt, pp, 0.5)
                by_type[typ][0] += m[0]; by_type[typ][1] += len(tt)
    p_, r_, f1 = M.prf(tp, fp, fn)
    ctx.note("recall by type " + ", ".join(f"{k}={v[0]}/{v[1]}" for k, v in by_type.items()))
    return ctx.finish("field_f1", f1, {"precision": p_, "recall": r_, "overlap_count": overlaps, "acroform_valid": min(valid)}, n=tp + fn)
