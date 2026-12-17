"""TC-MISC-01: catalogue entries and their page references in OCR output."""
import re
from rapidfuzz import fuzz
from .. import recipes as R, metrics as M

GOAL, TC = "MISC-01", "TC-MISC-01"


def run(ctx):
    ok = n = 0
    for f in R.gt_files(ctx, "index_entries"):
        items = f["items"]
        text, _, _ = R.ocr_text_for(ctx, "MISC-01", f["filename"], items, strip=True)
        flat = M.norm_text(text)
        for it in items:
            n += 1
            loc = M.locate(it["entry"], flat, 85)
            if not loc:
                continue
            tail = flat[loc[1]:loc[1] + 90 + 12 * len(it["page_refs"])]
            ok += all(re.search(r"(?<![\w])" + re.escape(str(ref).strip()) + r"(?![\w])", tail) for ref in it["page_refs"])
    return ctx.finish("entry_recall", ok / n if n else None, {"entries": n})
