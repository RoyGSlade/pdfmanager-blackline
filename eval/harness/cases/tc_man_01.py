"""TC-MAN-01: numbered steps stay in order; WARNING/CAUTION/NOTE callouts kept."""
from .. import recipes as R, metrics as M, pdfutil as U

GOAL, TC = "MAN-01", "TC-MAN-01"


def item_pages(items) -> list[int]:
    """Review round 2: every page an item spans. The item's own page, the page after it (steps and paragraphs run on; the GT notes
    say so for several items), and the page of every callout or step that names one (the NOTE of the FM17-71 machine-gun item is on
    PDF page 28 while its item starts on 27)."""
    ps = set()
    for it in items:
        ps.update({it["page"], it["page"] + 1})
        ps.update(c["page"] for c in it.get("callouts", []) if "page" in c)
        ps.update(s["page"] for s in it.get("steps", []) if "page" in s)
    return sorted(ps)


def run(ctx):
    order, callouts = [], []
    for f in R.gt_files(ctx, "steps"):
        items = f["items"]
        pages = R.limit_pages(item_pages(items), 12)
        sub, mp = ctx.subset(f["filename"], pages, strip_text=True)
        r = ctx.cli("MAN-01", sub, pages=len(pages), tag=ctx.tag(f["filename"], 20))
        text = U.read_text_output(r.out)
        ntext = M.norm_text(text)     # locate() offsets are into the NORMALISED text: slice that, never the raw text (review round 3)
        floor = 0                     # items come in document order: a step is expected after the previous found step
        for it in items:
            pos, item_start = [], None
            for s in it["steps"]:
                loc = M.locate(s.get("text_start") or s["number"], text, 80.0, after=floor) if s.get("text_start") else None
                pos.append(loc[0] if loc else None)
                if loc:
                    floor = loc[0] + 1
                    if item_start is None:
                        item_start = loc[0]
            for a, b in zip(pos, pos[1:]):
                order.append(1.0 if a is not None and b is not None and a < b else 0.0)
            for c in it.get("callouts", []):
                loc = M.locate(c["text_start"], text, 80.0, after=item_start)
                ok = bool(loc) and c["type"].lower() in ntext[max(0, loc[0] - 60):loc[0] + 5].lower()
                callouts.append(1.0 if ok else 0.0)
    a, b = R.mean(order), R.mean(callouts)
    parts = [x for x in (a, b) if x is not None]
    return ctx.finish("step_accuracy", sum(parts) / len(parts) if parts else None, {"step_order_accuracy": a, "callout_preservation": b}, n=len(order) + len(callouts))
