"""TC-NEWS-04: block manifest, macro F1 of (label, box) at IoU>=0.5."""
from .. import recipes as R, metrics as M, pdfutil as U
from ..core import Failed
from pathlib import Path

GOAL, TC = "NEWS-04", "TC-NEWS-04"
MIN_SUPPORT = 5
ALIAS = {"advertisement": "ad", "ads": "ad", "page_number": "pagenumber", "title": "headline", "heading": "headline",
         "paragraph": "body", "text": "body", "article": "body", "image": "figure", "photo": "figure", "illustration": "figure"}


def norm_label(s: str) -> str:
    s = str(s).lower().replace("-", "_").replace(" ", "_")
    s = ALIAS.get(s, s)
    return s.replace("_", "")


def parse_blocks(data) -> list[dict]:
    """Accepts [..blocks..], {blocks:[..]}, {pages:[{page, blocks:[..]}]}. A block: {page, box|bbox, label|type}."""
    out = []
    if isinstance(data, dict) and "pages" in data:
        for pg in data["pages"]:
            for b in pg.get("blocks", []):
                out.append({**b, "page": b.get("page", pg.get("page", 1))})
    elif isinstance(data, dict):
        out = list(data.get("blocks", []))
    elif isinstance(data, list):
        out = data
    res = []
    for b in out:
        box = b.get("bbox") or b.get("box")
        if isinstance(box, dict):      # pdfmanager.blocks/1 also carries box {x,y,w,h}; bbox [x0,y0,x1,y1] is preferred
            box = [box["x"], box["y"], box["x"] + box["w"], box["y"] + box["h"]] if {"x", "y", "w", "h"} <= set(box) else None
        lab = b.get("label") or b.get("type")
        if box and lab and len(box) == 4:
            res.append({"page": int(b.get("page", 1)), "box": [float(x) for x in box], "label": norm_label(lab)})
    return res


def run(ctx):
    tp = fp = fn = 0
    n_gt = 0
    per: dict[str, list[int]] = {}
    for f in R.gt_files(ctx, "blocks"):
        items = f["items"]
        pages = R.limit_pages(R.pages_of(items), 2)
        sub, mp = ctx.image_only(f["filename"], pages)
        r = ctx.cli("NEWS-04", sub, pages=len(pages), tag=ctx.tag(f["filename"] + "#p" + "-".join(str(p) for p in pages), 20))  # round 7b: one file, several key pages
        try:
            pred = parse_blocks(U.load_json(r.out))
        except Exception as e:
            raise Failed(f"manifest is not valid JSON: {e}")
        if not pred:
            raise Failed("manifest has no usable blocks")
        for orig, new in mp.items():
            for lab in {norm_label(i["label"]) for i in items if i["page"] == orig} | {p["label"] for p in pred if p["page"] == new}:
                t = [i["box"] for i in items if i["page"] == orig and norm_label(i["label"]) == lab]
                p = [b["box"] for b in pred if b["page"] == new and b["label"] == lab]
                a, b_, c, _ = M.match_boxes(t, p, 0.5)
                s = per.setdefault(lab, [0, 0, 0]); s[0] += a; s[1] += b_; s[2] += c
                n_gt += len(t)
    gtlabels = [k for k, v in per.items() if v[0] + v[2] > 0]
    f1s = {k: M.prf(*per[k])[2] for k in gtlabels}
    support = {k: per[k][0] + per[k][2] for k in gtlabels}          # boxes of that label in the key
    # Ruling (Fable, 2026-12-18, made before any score on the added pages was seen): the official metric is
    # macro F1 over labels with at least MIN_SUPPORT boxes in the key; full macro and support-weighted F1 are reported beside it.
    min_sup = int(ctx.bands.get(GOAL, {}).get("min_label_support", MIN_SUPPORT))
    scored = [k for k in gtlabels if support[k] >= min_sup] or gtlabels
    macro_all = R.mean(list(f1s.values()))
    total = sum(support.values())
    weighted = sum(f1s[k] * support[k] for k in gtlabels) / total if total else 0.0
    ctx.note("F1 by label " + ", ".join(f"{k}={v:.2f}(n={support[k]})" for k, v in sorted(f1s.items())))
    ctx.note(f"official: macro over {len(scored)} label(s) with >= {min_sup} boxes; "
             f"all-label macro {macro_all:.3f}, support-weighted {weighted:.3f}")
    return ctx.finish("block_f1", R.mean([f1s[k] for k in scored]),
                      {"labels": len(gtlabels), "labels_scored": len(scored), "min_label_support": min_sup,
                       "block_f1_all_labels": round(macro_all, 6), "block_f1_weighted": round(weighted, 6)}, n=n_gt)
