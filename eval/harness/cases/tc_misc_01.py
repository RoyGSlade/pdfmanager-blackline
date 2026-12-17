"""TC-MISC-01: catalogue entries and their page references in OCR output."""
import json
import re
from rapidfuzz import fuzz
from pathlib import Path
from .. import recipes as R, metrics as M, pdfutil as U

GOAL, TC = "MISC-01", "TC-MISC-01"


def catalog_text(data) -> str:
    """pdfmanager.catalog entries as lines "heading  pageLabel  number  description  price" (the entry first, its printed
    page reference right after it); any other output shape is read as plain text."""
    if not (isinstance(data, dict) and isinstance(data.get("entries"), list)):
        return json.dumps(data, ensure_ascii=False)
    lines = []
    for e in data["entries"]:
        lines.append(" ".join(str(e.get(k, "")) for k in ("heading", "pageLabel", "number", "description", "price") if e.get(k)))
    return "\n".join(lines)


def run(ctx):
    ok = n = 0
    for f in R.gt_files(ctx, "index_entries"):
        items = f["items"]
        pages = R.limit_pages(R.pages_of(items), 12)
        sub, _ = ctx.subset(f["filename"], pages, strip_text=True)
        r = ctx.cli("MISC-01", sub, pages=len(pages), tag=Path(f["filename"]).stem[:24])
        text = catalog_text(U.load_json(r.out))
        flat = M.norm_text(text, True)   # the print is in small capitals, the ground truth in title case (GT method note): compare case-blind
        for it in items:
            n += 1
            loc = M.locate(it["entry"].lower(), flat, 85)
            if not loc:
                continue
            tail = flat[loc[1]:loc[1] + 90 + 12 * len(it["page_refs"])]
            ok += all(re.search(r"(?<![\w])" + re.escape(str(ref).strip()) + r"(?![\w])", tail) for ref in it["page_refs"])
    return ctx.finish("entry_recall", ok / n if n else None, {"entries": n})
