"""TC-RES-05: metadata JSON vs NTRS citation record (title, authors, report number, date, abstract)."""
import re
from rapidfuzz import fuzz
from .. import recipes as R, metrics as M, pdfutil as U

GOAL, TC = "RES-05", "TC-RES-05"


def score_fields(gt: dict, got: dict) -> dict:
    n = lambda s: M.norm_text(str(s or ""), True)
    s = {}
    s["title"] = 1.0 if fuzz.ratio(n(gt["title"]), n(got.get("title"))) >= 90 else fuzz.ratio(n(gt["title"]), n(got.get("title"))) / 100 * 0.5
    ga = [n(a) for a in gt["authors"]]
    pa = [n(a) for a in (got.get("authors") or [])] if isinstance(got.get("authors"), list) else [n(x) for x in re.split(r";|,| and ", str(got.get("authors") or "")) if x.strip()]
    tp = sum(any(fuzz.ratio(g, p) >= 85 or (g.split()[-1:] == p.split()[-1:] and g[:1] == p[:1]) for p in pa) for g in ga)
    s["authors"] = M.prf(tp, max(0, len(pa) - tp), max(0, len(ga) - tp))[2] if ga else 1.0
    squash = lambda x: re.sub(r"[\s\-_/]", "", n(x))
    rn = got.get("report_number") or got.get("reportNumber") or got.get("report_id") or got.get("reportId") or ""   # pdfmanager.metadata is camelCase
    s["report_number"] = 1.0 if squash(gt["report_number"]) and squash(gt["report_number"]) in squash(rn) else 0.0
    d = str(got.get("date") or "")
    gd = gt["date"].strip()
    # compare at the precision the ground truth has (the citation may be a bare year); a finer output must agree on that prefix
    s["date"] = 1.0 if d[:len(gd)] == gd else (0.5 if d[:4] == gd[:4] else 0.0)
    r = fuzz.token_sort_ratio(n(gt["abstract"])[:600], n(got.get("abstract"))[:600]) / 100
    s["abstract"] = 1.0 if r >= 0.9 else r * 0.7
    return s


def run(ctx):
    rows = []
    for f in R.gt_files(ctx, "metadata"):
        src = ctx.pdf(f["filename"])
        r = ctx.cli("RES-05", src, pages=ctx.page_count(src), tag=ctx.tag(f["filename"], 20))
        got = U.load_json(r.out)
        if isinstance(got, list):
            got = got[0] if got else {}
        for it in f["items"]:
            rows.append(score_fields(it, got))
    if not rows:
        return ctx.finish("metadata_f1", None)
    per = {k: R.mean([r[k] for r in rows]) for k in rows[0]}
    ctx.note("fields " + ", ".join(f"{k}={v:.2f}" for k, v in per.items()))
    return ctx.finish("metadata_f1", R.mean(list(per.values())), per, n=len(rows))
