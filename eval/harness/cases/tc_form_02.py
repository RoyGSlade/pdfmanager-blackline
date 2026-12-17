"""TC-FORM-02: flat IRS form -> CLI fillable -> headless Chromium (pdf.js) fills and saves -> pypdf re-reads every value."""
from .. import formutil as F

GOAL, TC = "FORM-02", "TC-FORM-02"
FILES = ["irs_f1040sa.pdf", "irs_f1040sb.pdf", "irs_f1040sc.pdf"]


def run(ctx):
    ok = tot = 0
    for name in FILES:
        src = ctx.pdf(name)
        flat = ctx.outdir / f"flat-{name}"
        F.flatten_form(src, flat)
        r = ctx.cli("FORM-02", flat, pages=ctx.page_count(src), tag=ctx.tag(name, 12))
        wd = ctx.outdir / f"rt-{name[:12]}"
        rt = F.browser_roundtrip(r.out, wd)
        if not rt["plan"] and not rt["checks"]:
            ctx.note(f"{name}: no fillable widgets found by the browser")
            tot += 1
            continue
        a, b = F.read_back(rt["saved"], rt["plan"], rt["checks"])
        ok += a; tot += b
        if rt["errors"]:
            ctx.note(f"{name}: browser errors {rt['errors'][:1]}")
    return ctx.finish("roundtrip_match", ok / tot if tot else None, {"values": tot})
