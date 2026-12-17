"""TC-FORM-06: batch-fill synthetic values, flatten with the CLI, nothing editable left, every value visible and in the JSON."""
import re
from .. import formutil as F, pdfutil as U, recipes as R

GOAL, TC = "FORM-06", "TC-FORM-06"
FILES = ["irs_fss4.pdf", "irs_f2848.pdf", "irs_f4868.pdf"]


def run(ctx):
    vis = tot = remaining = 0
    for name in FILES:
        src = ctx.pdf(name)
        filled = ctx.outdir / f"filled-{name}"
        values = F.fill_with_pypdf(src, filled, limit=40)
        r = ctx.cli("FORM-06", filled, pages=ctx.page_count(src), tag=ctx.tag(name, 12))
        rep = F.acroform_report(r.out)
        remaining += rep["fields"]
        text = re.sub(r"\s+", "", U.pdftotext(r.out) + " ".join(U.text_layer_pages(r.out)))
        vj = ctx.outdir / f"{r.out.stem}.pdf.values.json"
        side = r.out.with_name(r.out.name + ".values.json")
        jtxt = side.read_text() if side.exists() else (vj.read_text() if vj.exists() else "")
        for v in values.values():
            tot += 1
            vis += (v in text) and (v in jtxt)
    return ctx.finish("flatten_match", vis / tot if tot else None, {"fields_remaining": remaining, "values": tot})
