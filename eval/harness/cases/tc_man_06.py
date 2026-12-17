"""TC-MAN-06: true redaction of keyword targets: nothing left in the text layer or an OCR re-read, every target hit."""
from pathlib import Path
from .. import recipes as R, metrics as M, pdfutil as U

GOAL, TC = "MAN-06", "TC-MAN-06"


def run(ctx):
    leak_t, leak_o, hits, n_terms = 0, 0, [], 0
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
        lt, lo = R.leak_check(r.out, terms, ocr=True)
        leak_t += len(lt); leak_o += len(lo); n_terms += len(terms)
        for it in items:
            p = mp[it["page"]]
            hits.append(1.0 if R.region_changed(U.render(sub, p, it["dpi"]), U.render(r.out, p, it["dpi"]), it["crop"], it["dpi"]) else 0.0)
    leak_free = 1.0 - max(leak_t, leak_o) / n_terms if n_terms else None
    hit_recall = R.mean(hits)
    val = min(leak_free, hit_recall) if leak_free is not None and hit_recall is not None else None
    return ctx.finish("redaction_score", val, {"leaked_text_layer": leak_t, "leaked_ocr": leak_o, "terms": n_terms, "hit_recall": hit_recall})
