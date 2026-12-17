"""TC-BOOK-06: PDF outline vs ground-truth chapter starts (title fuzzy match and exact page)."""
from pathlib import Path
from rapidfuzz import fuzz
from .. import recipes as R, metrics as M, pdfutil as U

GOAL, TC = "BOOK-06", "TC-BOOK-06"


def read_outline(pdf: Path):
    from pypdf import PdfReader
    r = PdfReader(str(pdf), strict=False)
    out = []
    def walk(items, lvl):
        for it in items:
            if isinstance(it, list):
                walk(it, lvl + 1)
            else:
                try:
                    out.append((lvl, it.title, r.get_destination_page_number(it) + 1))
                except Exception:
                    out.append((lvl, getattr(it, "title", ""), -1))
    walk(r.outline, 1)
    return out, [p.extract_text() or "" for p in r.pages] if out else []


def run(ctx):
    tp = fp = fn = 0
    tgt_ok = tgt_n = 0
    for f in R.gt_files(ctx, "headings"):
        sub = ctx.pdf(f["filename"])
        r = ctx.cli("BOOK-06", sub, pages=ctx.page_count(sub), tag=ctx.tag(f["filename"], 20))
        outline, texts = read_outline(r.out)
        gt = f["items"]
        used = set()
        for g in gt:
            hit = None
            for k, (lvl, title, page) in enumerate(outline):
                if k not in used and page == g["page"] and fuzz.ratio(M.norm_text(g["title"], True), M.norm_text(title, True)) >= 85:
                    hit = k; break
            if hit is None:
                fn += 1
            else:
                tp += 1; used.add(hit)
        fp += len(outline) - len(used)
        for lvl, title, page in outline:
            if page > 0 and page <= len(texts):
                tgt_n += 1
                tgt_ok += fuzz.partial_ratio(M.norm_text(title, True), M.norm_text(texts[page - 1], True)) >= 70
    p, rc, f1 = M.prf(tp, fp, fn)
    return ctx.finish("bookmark_f1", f1, {"precision": p, "recall": rc, "target_text_match": tgt_ok / tgt_n if tgt_n else 0.0}, n=tp + fn)
