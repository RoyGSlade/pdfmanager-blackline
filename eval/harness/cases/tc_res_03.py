"""TC-RES-03: Greek letters, operators and scripts survive; DOCX (if produced) opens and renders."""
import subprocess
from pathlib import Path
from .. import recipes as R, metrics as M, pdfutil as U
from .tc_book_04 import libreoffice_ok

GOAL, TC = "RES-03", "TC-RES-03"


def run(ctx):
    ok = n = md_ok = 0
    valid = []
    for f in R.gt_files(ctx, "math_tokens"):
        items = f["items"]
        pages = R.limit_pages(R.pages_of(items), 8)
        sub, mp = ctx.subset(f["filename"], pages)
        r = ctx.cli("RES-03", sub, pages=len(pages), tag=f["filename"][:20])
        if r.out.suffix == ".docx":
            try:
                import docx
                docx.Document(str(r.out))
                valid.append(1 if libreoffice_ok(r.out, ctx.outdir / "lo") else 0)
            except Exception:
                valid.append(0)
        text = U.read_text_output(r.out)
        flat = M.norm_text(text)
        md = r.out.with_suffix(".md")      # docx writes a sibling Markdown with $$LaTeX$$; reported, not scored
        md_text = md.read_text(encoding="utf-8", errors="replace") if md.exists() else ""
        md_flat = M.norm_text(md_text)
        for it in items:
            n += 1
            ok += (it["text"] in flat) or bool(it.get("latex") and it["latex"] in text)
            md_ok += (it["text"] in md_flat) or bool(it.get("latex") and it["latex"] in md_text)
    return ctx.finish("symbol_fidelity", ok / n if n else None, {"tokens": n, "docx_valid": min(valid) if valid else 1, "markdown_sibling_fidelity": md_ok / n if n else None})
