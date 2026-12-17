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


def _ref_in(ref, text: str) -> bool:
    return bool(re.search(r"(?<![\w])" + re.escape(str(ref).strip()) + r"(?![\w])", text))


def score_entries(items: list[dict], data) -> int:
    """How many ground-truth entries (heading + every printed page reference) the output has.
    Review round 4: a structured catalog is scored ENTRY BY ENTRY and one-to-one. (a) The same name printed twice with different
    page references (Boquay, 25 and 26) used to resolve to the first hit for both items, so the second could never pass; now each
    output entry answers at most one ground-truth item (optimal assignment on heading similarity, a matching page reference
    breaks ties between identical headings). (b) The reference is read from the entry's own pageLabel, not from a character
    window after a fuzzy match that could end late and swallow the first digit of the next field. Other shapes (plain text,
    unstructured JSON) keep the old whole-text search."""
    if not (isinstance(data, dict) and isinstance(data.get("entries"), list) and data["entries"]):
        flat = M.norm_text(catalog_text(data), True)   # the print is in small capitals, the ground truth in title case: compare case-blind
        ok = 0
        for it in items:
            loc = M.locate(it["entry"].lower(), flat, 85)
            if loc:
                tail = flat[loc[1]:loc[1] + 90 + 12 * len(it["page_refs"])]
                ok += all(_ref_in(ref, tail) for ref in it["page_refs"])
        return ok
    import numpy as np
    from scipy.optimize import linear_sum_assignment
    ents = data["entries"]
    heads = [M.norm_text(str(e.get("heading", "")), True) for e in ents]
    labels = [str(e.get("pageLabel", "")).strip() for e in ents]
    full = [catalog_text({"entries": [e]}) for e in ents]
    S = np.zeros((len(items), len(ents)))
    R = np.zeros_like(S, dtype=bool)
    for i, it in enumerate(items):
        need = M.norm_text(it["entry"], True)
        for j, h in enumerate(heads):
            loc = M.locate(need, h, 85) if h else None
            if not loc:
                continue
            if labels[j]:
                r = all(_ref_in(ref, labels[j]) for ref in it["page_refs"])
            else:   # no pageLabel field: the references printed right after the heading, inside this entry only
                tail = M.norm_text(full[j], True)[loc[1]:loc[1] + 90 + 12 * len(it["page_refs"])]
                r = all(_ref_in(ref, tail) for ref in it["page_refs"])
            R[i, j] = r
            S[i, j] = loc[2] + (1.5 if r else 0.0)
    if not S.size:
        return 0
    ri, ci = linear_sum_assignment(-S)
    return int(sum(1 for i, j in zip(ri, ci) if S[i, j] > 0 and R[i, j]))


def run(ctx):
    ok = n = 0
    for f in R.gt_files(ctx, "index_entries"):
        items = f["items"]
        pages = R.limit_pages(R.pages_of(items), 12)
        sub, _ = ctx.subset(f["filename"], pages, strip_text=True)
        r = ctx.cli("MISC-01", sub, pages=len(pages), tag=Path(f["filename"]).stem[:24])
        n += len(items)
        ok += score_entries(items, U.load_json(r.out))
    return ctx.finish("entry_recall", ok / n if n else None, {"entries": n})
