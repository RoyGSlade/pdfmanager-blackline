"""TC-MAN-05: cleaned PDF keeps diagrams: SSIM on ground-truth figure crops, captions still present."""
from .. import recipes as R, metrics as M, pdfutil as U

GOAL, TC = "MAN-05", "TC-MAN-05"


def run(ctx):
    ss, cap = [], []
    for f in R.gt_files(ctx, "figures"):
        items = f["items"]
        pages = R.limit_pages(R.pages_of(items), 8)
        sub, mp = ctx.subset(f["filename"], pages)
        r = ctx.cli("MAN-05", sub, pages=len(pages), tag=f["filename"][:20])
        out_text = [M.norm_text(t, True) for t in U.text_layer_pages(r.out)]
        in_text = [M.norm_text(t, True) for t in U.text_layer_pages(sub)]
        for it in items:
            p = mp[it["page"]]
            a = U.render_crop(sub, p, it["crop"], 150)
            b = U.render_crop(r.out, p, it["crop"], 150)
            ss.append(M.ssim_images(a, b))
            c = it.get("caption", "")
            if c and p <= len(in_text) and M.contains_fuzzy(c, in_text[p - 1], 85):
                cap.append(1.0 if M.contains_fuzzy(c, out_text[p - 1], 85) else 0.0)
    sec = {"figures": len(ss)}
    if cap:
        sec["caption_pairing"] = R.mean(cap)
    return ctx.finish("figure_ssim", R.mean(ss), sec, n=len(ss))
