"""TC-RES-06: exported PDF keeps chart crops: SSIM and unclipped chart borders."""
import numpy as np
from .. import recipes as R, metrics as M, pdfutil as U

GOAL, TC = "RES-06", "TC-RES-06"


def content_bbox(im):
    a = np.asarray(im.convert("L")) < 140
    ys, xs = np.where(a)
    return (xs.min(), ys.min(), xs.max(), ys.max()) if len(xs) else None


def run(ctx):
    ss, clipped = [], 0
    for f in R.gt_files(ctx, "figures"):
        items = f["items"]
        pages = R.limit_pages(R.pages_of(items), 6)
        sub, mp = ctx.subset(f["filename"], pages)
        r = ctx.cli("RES-06", sub, pages=len(pages), tag=f["filename"][:20])
        for it in items:
            p = mp[it["page"]]
            a, b = U.render_crop(sub, p, it["crop"], 150), U.render_crop(r.out, p, it["crop"], 150)
            ss.append(M.ssim_images(a, b))
            ba, bb = content_bbox(a), content_bbox(b)
            if ba and (not bb or (bb[2] - bb[0]) < 0.97 * (ba[2] - ba[0]) or (bb[3] - bb[1]) < 0.97 * (ba[3] - ba[1])):
                clipped += 1
    return ctx.finish("figure_ssim", R.mean(ss), {"clipped_borders": clipped, "charts": len(ss)})
