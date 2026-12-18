"""TC-FORM-01: flat page -> fillable. Truth = field boxes of the original fillable IRS form (independent source).

Review round 5d: the test set is all 20 IRS forms of the corpus (was 3), listed with sha256 in eval/ground_truth/FORM-01.sources.json
(a hash mismatch is NoGroundTruth). Score = micro F1 over every text/checkbox field of the 20 forms (matches summed, then P/R/F1)."""
from .. import formutil as F, metrics as M, form01_sources as S
from ..core import Failed, NoGT

GOAL, TC = "FORM-01", "TC-FORM-01"


def run(ctx):
    sources = S.load()
    tp = fp = fn = 0
    by_type = {"text": [0, 0], "checkbox": [0, 0]}
    overlaps, valid, per_form = 0, [], {}
    for entry in sources:
        name = entry["filename"]
        src = ctx.pdf(name)
        if S.sha256(src) != entry["sha256"]:
            raise NoGT(f"{name}: sha256 differs from FORM-01.sources.json")
        truth = S.truth_boxes(src)
        flat = ctx.outdir / f"flat-{name}"
        F.flatten_form(src, flat)
        r = ctx.cli("FORM-01", flat, pages=ctx.page_count(src), tag=ctx.tag(name, 12))
        flat.unlink()   # keep results small
        rep = F.acroform_report(r.out)
        valid.append(1 if rep["valid"] else 0)
        overlaps += rep["overlaps"]
        pred = [b for b in F.field_boxes(r.out) if b["type"] in ("text", "checkbox", "choice")]
        ftp = ffp = ffn = 0
        for pg in {b["page"] for b in truth} | {b["page"] for b in pred}:
            t = [b for b in truth if b["page"] == pg]
            p = [b for b in pred if b["page"] == pg]
            a, b_, c, _ = M.match_boxes([x["box"] for x in t], [x["box"] for x in p], 0.5)
            ftp += a; ffp += b_; ffn += c
            for typ in by_type:
                tt = [x["box"] for x in t if x["type"] == typ]
                pp = [x["box"] for x in p if x["type"] == typ]
                m = M.match_boxes(tt, pp, 0.5)
                by_type[typ][0] += m[0]; by_type[typ][1] += len(tt)
        tp += ftp; fp += ffp; fn += ffn
        per_form[name] = M.prf(ftp, ffp, ffn)[2]
    p_, r_, f1 = M.prf(tp, fp, fn)
    ctx.note("recall by type " + ", ".join(f"{k}={v[0]}/{v[1]}" for k, v in by_type.items()))
    ctx.note(f"{len(sources)} forms, micro-F1 over all fields; per-form F1: " + ", ".join(f"{k[4:-4]}={v:.3f}" for k, v in per_form.items()))
    return ctx.finish("field_f1", f1, {"precision": p_, "recall": r_, "overlap_count": overlaps, "acroform_valid": min(valid)}, n=tp + fn)
