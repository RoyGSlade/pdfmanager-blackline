"""TC-BOOK-01: running headers/footers/page numbers stripped, paragraphs continue across page breaks."""
import re
from .. import recipes as R, metrics as M, pdfutil as U

GOAL, TC = "BOOK-01", "TC-BOOK-01"


def count_pattern(pattern: str, text: str) -> int:
    try:
        if re.search(r"[\\^$\[\]()|*+?{}]", pattern):
            return len(re.findall(pattern, text, flags=re.M | re.I))
    except re.error:
        pass
    return len(re.findall(re.escape(pattern), text, flags=re.I))


def leftover(it: dict, text: str, mp) -> int:
    """Occurrences of a running-header pattern left in the output. Review round 5: a header string that is also the printed chapter title on a
    section's first page (GT `keep_pages`, pages in the subset only) has to stay there as a heading; that occurrence is not a leftover header."""
    keep = len([q for q in it.get("keep_pages", []) if q in mp])
    return max(0, count_pattern(it["pattern"], text) - keep)


def run(ctx):
    removal, cont = [], []
    for f in R.gt_files(ctx, "running_headers"):
        items = f["items"]
        pages = sorted({p for it in items for p in ([it["page"]] if "page" in it else it.get("pages", []))}
                       | {it["page"] + 1 for it in items if it.get("type") == "continuation" and "page" in it})   # the page a paragraph runs on to (hawn p48 -> p49)
        sub, mp = ctx.subset(f["filename"], pages[:40], strip_text=False)
        r = ctx.cli("BOOK-01", sub, pages=min(len(pages), 40), tag=ctx.tag(f["filename"], 20))
        text = U.read_text_output(r.out)
        flat = M.norm_text(text)
        for it in items:
            if it["type"] == "continuation":
                joined = f"{it['end_text']} {it['next_start_text']}"
                cont.append(1.0 if M.contains_fuzzy(joined, flat, 92.0) else 0.0)
            else:
                expected = max(1, len([p for p in it.get("pages", []) if p in mp]))
                left = leftover(it, text, mp)
                removal.append(max(0.0, 1.0 - min(1.0, left / expected)))
    a, b = R.mean(removal), R.mean(cont)
    parts = [x for x in (a, b) if x is not None]
    return ctx.finish("clean_flow", sum(parts) / len(parts) if parts else None,
                      {"header_removal_rate": a, "paragraph_continuity": b}, n=len(removal) + len(cont))
