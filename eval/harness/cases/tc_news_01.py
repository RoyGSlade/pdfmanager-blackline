"""TC-NEWS-01: OCR CER on curated headline/lead snippets, plus the synthetic degradation guardrails (notes only)."""
from .. import recipes as R, degrade as D, metrics as M, pdfutil as U
from ..core import Blocked, Failed

GOAL, TC = "NEWS-01", "TC-NEWS-01"


def degradation_notes(ctx, files) -> str:
    """Spec section 2: run the stress suite on a few GT crops. Reported in notes, never changes the score."""
    items = [(f["filename"], it) for f in files for it in f["items"] if it.get("role", "body") in ("body", "lead", "headline")][:3]
    m = {"cer": {}, "punct": {}, "residual_deg": {}, "term_recall": {}}
    acc: dict = {}
    for fname, it in items:
        src = U.render_crop(ctx.pdf(fname), it["page"], it["crop"], 300)
        for v in D.make_variants(src, f"{fname[:12]}-{it['id']}", ctx.cache / "degraded"):
            try:
                if v["type"] == "skew":
                    r = ctx.cli("DEGRADE:deskew", v["path"], tag=v["name"] + it["id"])
                    m["residual_deg"].setdefault(v["name"], []).append(abs(M.estimate_skew_deg(U.render(r.out, 1, 150))))
                    continue
                r = ctx.cli("DEGRADE:ocr", v["path"], pages=1, tag=v["name"] + it["id"])
            except (Blocked, Failed):
                return "degradation suite not run (CLI missing)"
            t = U.read_text_output(r.out)
            m["cer"].setdefault(v["name"], []).append(M.cer(it["text"], t))
            m["punct"].setdefault(v["name"], []).append(D.punct_recall(it["text"], t))
            toks = [w for w in R.norm_tokens(it["text"]) if len(w) > 5][:10]
            m["term_recall"].setdefault(v["name"], []).append(sum(w in M.norm_text(t, True) for w in toks) / max(1, len(toks)))
    flat = {k: {n: sum(v) / len(v) for n, v in d.items()} for k, d in m.items()}
    g = D.evaluate_guardrails(flat)
    return "guardrails " + ", ".join(f"{k}={'ok' if v else ('FAIL' if v is False else 'n/a')}" for k, v in g.items())


def run(ctx):
    rec = R.snippet_cer(ctx, "NEWS-01")
    try:
        rec.notes += "; " + degradation_notes(ctx, R.gt_files(ctx, "snippets"))
    except Exception as e:  # never let the stress suite break the scored result
        rec.notes += f"; degradation error {type(e).__name__}"
    return rec
