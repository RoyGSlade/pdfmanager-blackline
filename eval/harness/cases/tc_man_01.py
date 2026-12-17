"""TC-MAN-01: numbered steps stay in order; WARNING/CAUTION/NOTE callouts kept."""
from .. import recipes as R, metrics as M, pdfutil as U

GOAL, TC = "MAN-01", "TC-MAN-01"


def run(ctx):
    order, callouts = [], []
    for f in R.gt_files(ctx, "steps"):
        items = f["items"]
        pages = R.limit_pages(R.pages_of(items), 10)
        sub, mp = ctx.subset(f["filename"], pages, strip_text=True)
        r = ctx.cli("MAN-01", sub, pages=len(pages), tag=f["filename"][:20])
        text = U.read_text_output(r.out)
        for it in items:
            pos = []
            for s in it["steps"]:
                loc = M.locate(s.get("text_start") or s["number"], text, 80.0) if s.get("text_start") else None
                pos.append(loc[0] if loc else None)
            for a, b in zip(pos, pos[1:]):
                order.append(1.0 if a is not None and b is not None and a < b else 0.0)
            for c in it.get("callouts", []):
                loc = M.locate(c["text_start"], text, 80.0)
                ok = bool(loc) and c["type"].lower() in text[max(0, loc[0] - 60):loc[0] + 5].lower()
                callouts.append(1.0 if ok else 0.0)
    a, b = R.mean(order), R.mean(callouts)
    parts = [x for x in (a, b) if x is not None]
    return ctx.finish("step_accuracy", sum(parts) / len(parts) if parts else None, {"step_order_accuracy": a, "callout_preservation": b}, n=len(order) + len(callouts))
