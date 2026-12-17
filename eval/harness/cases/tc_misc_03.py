"""TC-MISC-03: grouped A-Z index: sort order, entry recall with page refs, duplicates."""
from .. import recipes as R, metrics as M, pdfutil as U
from ..core import Failed
from rapidfuzz import fuzz

GOAL, TC = "MISC-03", "TC-MISC-03"


def flatten(data):
    groups = data.get("groups", data) if isinstance(data, dict) else data
    out = []
    for g in groups:
        # pdfmanager.index: entry = {heading, pages:[{text, from, to?}]}; older shapes {text|entry, pages:[..]} still read
        ents = [(M.norm_text(e.get("heading", e.get("text", e.get("entry", ""))), True),
                 {str(p.get("text", p) if isinstance(p, dict) else p).strip() for p in e.get("pages", [])}) for e in g.get("entries", [])]
        out.append((str(g.get("letter", "")).upper(), ents))
    return out


def run(ctx):
    sortc, rec, dup = [], [], []
    for f in R.gt_files(ctx, "index_groups"):
        items = f["items"]
        pages = R.limit_pages(R.pages_of(items), 10)
        sub, mp = ctx.subset(f["filename"], pages, strip_text=True)
        r = ctx.cli("MISC-03", sub, pages=len(pages), tag=f["filename"][:20])
        groups = flatten(U.load_json(r.out))
        if not groups:
            raise Failed("no groups in output")
        letters = [g[0] for g in groups]
        pairs = [(a, b) for _, ents in groups for a, b in zip(ents, ents[1:])]
        ok = sum(a[0] <= b[0] for a, b in pairs) + sum(a <= b for a, b in zip(letters, letters[1:]))
        sortc.append(ok / (len(pairs) + max(0, len(letters) - 1)) if pairs or len(letters) > 1 else 1.0)
        allents = [e for _, ents in groups for e in ents]
        dup.append(1 - len({e[0] for e in allents}) / len(allents) if allents else 0.0)
        for it in items:
            for e in it["entries"]:
                et = M.norm_text(e["text"], True)
                rec.append(1.0 if any(fuzz.ratio(et, g[0]) >= 90 and {str(p) for p in e.get("pages", [])} <= g[1] for g in allents) else 0.0)
    parts = [R.mean(sortc), R.mean(rec), 1.0 - (R.mean(dup) or 0.0)]
    parts = [p for p in parts if p is not None]
    return ctx.finish("group_quality", sum(parts) / len(parts) if parts else None,
                      {"sort_consistency": R.mean(sortc), "entry_recall": R.mean(rec), "duplicate_rate": R.mean(dup)}, n=len(rec))
