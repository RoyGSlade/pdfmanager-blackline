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


def same_entry(gt_text: str, out_text: str, thr: float = 90.0) -> bool:
    """Review round 4: a sub-entry is printed indented under its main heading with no stem ("Idea of Education" under "Catholic
    Church Becomes Protestant"), so the ground truth's "Heading—Sub" has a stem the transcriber shortened by hand ("Catholic
    Church—Idea of Education") while the tool, correctly, writes the parent heading in full. Equal when the whole text matches
    (as before), or when the sub part matches and the ground-truth stem is the start of the output's parent stem (a stem that
    is printed in full, such as "America—Pope Appeals to", still has to match: it is a prefix of itself)."""
    if fuzz.ratio(gt_text, out_text) >= thr:
        return True
    if "—" not in gt_text or "—" not in out_text:
        return False
    gs, _, gsub = gt_text.partition("—")
    os_, _, osub = out_text.partition("—")
    gs, os_ = gs.strip(), os_.strip()
    return bool(gs) and os_.startswith(gs) and fuzz.ratio(gsub.strip(), osub.strip()) >= thr


def run(ctx):
    sortc, rec, dup = [], [], []
    for f in R.gt_files(ctx, "index_groups"):
        items = f["items"]
        pages = R.limit_pages(R.pages_of(items), 10)
        sub, mp = ctx.subset(f["filename"], pages, strip_text=True)
        r = ctx.cli("MISC-03", sub, pages=len(pages), tag=ctx.tag(f["filename"], 20))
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
                rec.append(1.0 if any(same_entry(et, g[0]) and {str(p) for p in e.get("pages", [])} <= g[1] for g in allents) else 0.0)
    parts = [R.mean(sortc), R.mean(rec), 1.0 - (R.mean(dup) or 0.0)]
    parts = [p for p in parts if p is not None]
    return ctx.finish("group_quality", sum(parts) / len(parts) if parts else None,
                      {"sort_consistency": R.mean(sortc), "entry_recall": R.mean(rec), "duplicate_rate": R.mean(dup)}, n=len(rec))
