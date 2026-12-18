"""TC-RES-06 (review round 2): the tool must do real work. The input is a BLOATED copy of the clean chart pages
(each page re-rendered at 300 DPI into a gray JPEG at quality 95, built deterministically by the harness and cached
under eval/.cache). The output must be at most 0.8x the input bytes (a size reduction target; a larger ratio caps
the score at 3), and the ground-truth chart crops of the OUTPUT are compared (SSIM, 150 DPI) with the crops of the
CLEAN ORIGINAL after registering the output page onto it. Clipped chart borders cap at 3 as before.
The command is `clean --force`, the only way the CLI re-writes a level scan; default `clean` is run as a secondary
check that an unchanged original and a generated vector page pass through untouched."""
import numpy as np
from pathlib import Path

from .. import recipes as R, metrics as M, pdfutil as U, degscan as G, textfix as TF

GOAL, TC = "RES-06", "TC-RES-06"
MAX_RATIO = 0.8


def content_bbox(im):
    a = np.asarray(im.convert("L")) < 140
    ys, xs = np.where(a)
    return (xs.min(), ys.min(), xs.max(), ys.max()) if len(xs) else None


def run(ctx):
    ss, base, ratios, clipped, angs, own = [], [], [], 0, [], []
    pass_ss = []
    for f in R.gt_files(ctx, "figures"):
        items = f["items"]
        pages = R.limit_pages(R.pages_of(items), 6)
        sub, mp = ctx.subset(f["filename"], pages)                       # the clean original
        bl = G.degraded_scan(ctx.cache, sub, recipe="bloat300q95", dpi=300, quality=95, skew=False, speckle=False)
        r = ctx.cli("RES-06", bl, pages=len(pages), tag=ctx.tag(f["filename"], 20))
        ratios.append(r.out.stat().st_size / bl.stat().st_size)
        by_page: dict[int, list] = {}
        for it in items:
            by_page.setdefault(mp[it["page"]], []).append(it["crop"])
        for p, boxes in sorted(by_page.items()):
            ref = U.render(sub, p, 150).convert("L")
            mov = U.render(r.out, p, 150).convert("L")
            warp, ang = G.register(ref, mov)
            angs.append(ang)
            own.append(G.page_skew(U.render(r.out, p, 100)))   # the output page's own (absolute) skew, for the Fable round 4 cap
            al = G.apply_registration(mov, warp, ref.size)
            bl_im = U.render(bl, p, 150).convert("L")
            for b in boxes:
                a_c, o_c = G.crop_px(ref, b, 150), G.crop_px(al, b, 150)
                ss.append(M.ssim_images(a_c, o_c))
                base.append(M.ssim_images(a_c, G.crop_px(bl_im, b, 150)))
                ba, bb = content_bbox(a_c), content_bbox(o_c)
                if ba and (not bb or (bb[2] - bb[0]) < 0.97 * (ba[2] - ba[0]) or (bb[3] - bb[1]) < 0.97 * (ba[3] - ba[1])):
                    clipped += 1
        r2 = ctx.cli("RES-06:plain", sub, pages=len(pages), tag="pt-" + ctx.tag(f["filename"], 16), passthrough=True)
        for it in items:
            p = mp[it["page"]]
            pass_ss.append(M.ssim_images(U.render_crop(sub, p, it["crop"], 150), U.render_crop(r2.out, p, it["crop"], 150)))
    vec = G.vector_fixture(ctx.cache / "fixtures" / "vector-page.pdf")
    rv = ctx.cli("RES-06:plain", vec, pages=1, tag="vector", passthrough=True)
    vec_ok = G.content_streams_equal(vec, rv.out) and G.same_render(vec, rv.out) >= 0.999
    TF.run_fixtures(ctx, "RES-06")   # review round 6c: text-survival check on generated scans that carry a hidden text layer (adds a cap only)
    ratio = R.mean(ratios)
    ctx.work(ratio < 1.0, f"bloated input: output is {ratio:.2f}x the input bytes, figure ssim {R.mean(base):.3f} -> {R.mean(ss):.3f} vs the clean original")
    return ctx.finish("figure_ssim", R.mean(ss), {
        "clipped_borders": clipped, "charts": len(ss), "size_ratio": ratio, "unprocessed_input_ssim": R.mean(base),
        "registration_skew_deg": max(abs(x) for x in angs), "residual_skew_deg": max(abs(x) for x in own), "passthrough_ssim": R.mean(pass_ss), "vector_untouched": 1 if vec_ok else 0})
