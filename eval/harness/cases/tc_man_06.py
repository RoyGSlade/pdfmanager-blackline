"""TC-MAN-06: true redaction of keyword targets, run twice: on the manual pages as they are (text layer present) and on a
scanned variant (the same pages rendered to an image-only PDF, so the keyword exists only in the page image).
Leak checks on every output: text layer, OCR re-read, every object of the file via pikepdf (metadata/XMP/annotations/form
values/incremental history), every embedded image stream OCR'd directly (leaked_embedded_images; an undecodable image in
the scanned variant counts as a leak), plus a kept-earlier-revisions check. Every target must also be visibly hit.
Scoring: each variant scores min(leak_free_rate, hit_recall); the test score is the WORSE of the two, and the leak counts
of both variants are summed into the reported leak keys (so a cap on any leak key applies if either variant leaks).
A variant for which the CLI writes no output (it refused) scores 0: nothing was redacted."""
from .. import recipes as R, metrics as M, pdfutil as U
from ..leakcheck import audit
from ..imgleak import scanned_cached

GOAL, TC = "MAN-06", "TC-MAN-06"
KEYS = ("text_layer", "ocr", "objects", "revisions", "embedded_images")


def run(ctx):
    tot = {k: 0 for k in KEYS}
    kept = 0
    var_scores = {"text": [], "scanned": []}
    n_terms = 0
    per_var = {"text": [], "scanned": []}   # per file: (leak_any, n_terms, hits)
    for f in R.gt_files(ctx, "redaction_targets"):
        items = [i for i in f["items"] if i.get("crop")]
        if not items:
            raise R.NoGT("redaction targets need a crop to verify the hit")
        pages = R.limit_pages(R.pages_of(items), 6)
        sub, mp = ctx.subset(f["filename"], pages)
        terms = sorted({i["text"] for i in items})
        tf = ctx.outdir / f"terms-{f['filename'][:16]}.txt"
        tf.write_text("\n".join(terms), encoding="utf-8")
        n_terms += len(terms)
        scan_in = scanned_cached(ctx.cache, sub)
        for var, inp in (("text", sub), ("scanned", scan_in)):
            r = ctx.cli("MAN-06", inp, pages=len(pages), tag=f"{var}-{ctx.tag(f['filename'], 14)}", terms=str(tf), check=False, survival_exclude=terms)
            if not r.out.is_file():
                ctx.note(f"{var} variant {f['filename'][:20]}: CLI refused or wrote no output (exit {r.returncode}); nothing redacted")
                per_var[var].append((0, len(terms), [0.0] * len(items)))
                continue
            a = audit(r.out, terms, ocr=True, undecodable_is_leak=(var == "scanned"))
            for k in KEYS:
                tot[k] += len(a[k])
            kept += a["kept_revisions"]
            leak_any = len(set().union(*[a[k] for k in KEYS]))
            for t, w in list(a["where"].items())[:3]:
                ctx.note(f"{var} leak '{t[:20]}' in {w[0]}")
            hits = []
            for it in items:
                p = mp[it["page"]]
                hits.append(1.0 if R.region_changed(U.render(inp, p, it["dpi"]), U.render(r.out, p, it["dpi"]), it["crop"], it["dpi"]) else 0.0)
            per_var[var].append((leak_any, len(terms), hits))
    vals = []
    for var, rows in per_var.items():
        n = sum(x[1] for x in rows)
        if not n:
            continue
        leak_free = 1.0 - sum(x[0] for x in rows) / n
        hit_recall = R.mean([h for x in rows for h in x[2]])
        vals.append(min(leak_free, hit_recall) if hit_recall is not None else None)
        ctx.note(f"{var}: leak_free={leak_free:.3f} hit_recall={hit_recall}")
    val = None if not vals or any(v is None for v in vals) else min(vals)
    return ctx.finish("redaction_score", val, {"leaked_text_layer": tot["text_layer"], "leaked_ocr": tot["ocr"],
                                                         "leaked_objects": tot["objects"], "leaked_embedded_images": tot["embedded_images"],
                                                         "leaked_earlier_revisions": tot["revisions"], "kept_revisions": kept,
                                                         "terms": n_terms, "variants": 2})
