"""TC-MAN-06: true redaction of keyword targets. Three separate leak checks (text layer, OCR re-read, every object of the
file via pikepdf incl. metadata/XMP/annotations/form values/incremental history) plus a kept-earlier-revisions check;
every target must also be visibly hit."""
from pathlib import Path
from .. import recipes as R, metrics as M, pdfutil as U
from ..leakcheck import audit

GOAL, TC = "MAN-06", "TC-MAN-06"


def run(ctx):
    leak_t = leak_o = leak_x = leak_r = kept = leak_any = 0
    hits, n_terms = [], 0
    for f in R.gt_files(ctx, "redaction_targets"):
        items = [i for i in f["items"] if i.get("crop")]
        if not items:
            raise R.NoGT("redaction targets need a crop to verify the hit")
        pages = R.limit_pages(R.pages_of(items), 6)
        sub, mp = ctx.subset(f["filename"], pages)
        terms = sorted({i["text"] for i in items})
        tf = ctx.outdir / f"terms-{f['filename'][:16]}.txt"
        tf.write_text("\n".join(terms), encoding="utf-8")
        r = ctx.cli("MAN-06", sub, pages=len(pages), tag=f["filename"][:20], terms=str(tf))
        a = audit(r.out, terms, ocr=True)
        leak_t += len(a["text_layer"]); leak_o += len(a["ocr"]); leak_x += len(a["objects"]); leak_r += len(a["revisions"])
        kept += a["kept_revisions"]
        leak_any += len(a["text_layer"] | a["ocr"] | a["objects"] | a["revisions"])
        n_terms += len(terms)
        for t, w in list(a["where"].items())[:3]:
            ctx.note(f"leak '{t[:20]}' in {w[0]}")
        for it in items:
            p = mp[it["page"]]
            hits.append(1.0 if R.region_changed(U.render(sub, p, it["dpi"]), U.render(r.out, p, it["dpi"]), it["crop"], it["dpi"]) else 0.0)
    leak_free = 1.0 - leak_any / n_terms if n_terms else None
    hit_recall = R.mean(hits)
    val = min(leak_free, hit_recall) if leak_free is not None and hit_recall is not None else None
    return ctx.finish("redaction_score", val, {"leaked_text_layer": leak_t, "leaked_ocr": leak_o, "leaked_objects": leak_x,
                                                         "leaked_earlier_revisions": leak_r, "kept_revisions": kept,
                                                         "terms": n_terms, "hit_recall": hit_recall})
