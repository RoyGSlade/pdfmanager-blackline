"""TC-MAN-05 (review round 2): the tool must do real work. The input is a DEGRADED copy of the clean scan pages
(skew +-3 degrees alternating by page, plus 0.5 % speckle; built deterministically by the harness, cached under
eval/.cache). The cleaned OUTPUT is registered onto the CLEAN ORIGINAL page and the ground-truth figure crops are
compared (SSIM, 150 DPI). Residual skew (the output page's own skew, absolute) above 0.5 degrees caps the score at 3.
Secondary checks: the unchanged level scan and a generated vector page must pass through untouched, and captions
found in the original's text layer must survive."""
from pathlib import Path

from .. import recipes as R, metrics as M, pdfutil as U, degscan as G, textfix as TF

GOAL, TC = "MAN-05", "TC-MAN-05"


def measure(ref_pdf: Path, other: Path, items, mp) -> tuple[list[float], list[float]]:
    """(figure ssims, per-page skew in degrees) of `other`, per ground-truth page. The SSIM is taken after registering `other` onto `ref_pdf`
    (so a shifted but good page is not punished). The skew is the page's OWN skew measured from its content (review round 3, degscan.page_skew),
    not the registration angle: against a clean original that is itself tilted (the first page of the manual is a book plate photographed
    about 1.5 deg crooked) a correctly levelled page would show a 1.5 deg 'residual'. 'Deskewed' means the output is level."""
    ss, angs = [], []
    by_page: dict[int, list] = {}
    for it in items:
        by_page.setdefault(mp[it["page"]], []).append(it["crop"])
    for p, boxes in sorted(by_page.items()):
        s, _ = G.page_ssim(ref_pdf, p, other, p, boxes)
        ss += s
        angs.append(G.page_skew(U.render(other, p, 100)))
    return ss, angs


def run(ctx):
    ss, base, resid, resid_in, ratios = [], [], [], [], []
    pass_ss, cap = [], []
    for f in R.gt_files(ctx, "figures"):
        items = f["items"]
        pages = R.limit_pages(R.pages_of(items), 8)
        sub, mp = ctx.subset(f["filename"], pages)                       # the clean original
        dg = G.degraded_scan(ctx.cache, sub, recipe="skew3-speckle", dpi=200, quality=90, skew=True, speckle=True)
        r = ctx.cli("MAN-05", dg, pages=len(pages), tag=ctx.tag(f["filename"], 20))
        s, a = measure(sub, r.out, items, mp)
        s0, a0 = measure(sub, dg, items, mp)
        ss += s; resid += a; base += s0; resid_in += a0
        ratios.append(r.out.stat().st_size / dg.stat().st_size)
        # secondary: the unchanged original must pass through untouched, captions must survive
        r2 = ctx.cli("MAN-05", sub, pages=len(pages), tag="pt-" + ctx.tag(f["filename"], 16), passthrough=True)
        in_text = [M.norm_text(t, True) for t in U.text_layer_pages(sub)]
        out_text = [M.norm_text(t, True) for t in U.text_layer_pages(r2.out)]
        for it in items:
            p = mp[it["page"]]
            a_, b_ = U.render_crop(sub, p, it["crop"], 150), U.render_crop(r2.out, p, it["crop"], 150)
            pass_ss.append(M.ssim_images(a_, b_))
            c = it.get("caption", "")
            if c and p <= len(in_text) and M.contains_fuzzy(c, in_text[p - 1], 85):
                cap.append(1.0 if M.contains_fuzzy(c, out_text[p - 1], 85) else 0.0)
    vec = G.vector_fixture(ctx.cache / "fixtures" / "vector-page.pdf")
    rv = ctx.cli("MAN-05", vec, pages=1, tag="vector", passthrough=True)
    vec_ok = G.content_streams_equal(vec, rv.out) and G.same_render(vec, rv.out) >= 0.999
    TF.run_fixtures(ctx, "MAN-05")   # review round 6c: text-survival check on generated scans that carry a hidden text layer (adds a cap only)
    out_skew, in_skew = max(abs(x) for x in resid), max(abs(x) for x in resid_in)
    worked = out_skew + 1.0 <= in_skew      # the tool straightened the pages (the registered input SSIM is only context: registration also straightens it)
    ctx.work(worked, f"degraded input: skew {in_skew:.2f} -> {out_skew:.2f} deg, figure ssim {R.mean(base):.3f} -> {R.mean(ss):.3f} vs the clean original")
    sec = {"figures": len(ss), "residual_skew_deg": out_skew, "input_skew_deg": in_skew, "unprocessed_input_ssim": R.mean(base),
           "size_ratio": R.mean(ratios), "passthrough_ssim": R.mean(pass_ss), "vector_untouched": 1 if vec_ok else 0}
    if cap:
        sec["caption_pairing"] = R.mean(cap)
    return ctx.finish("figure_ssim", R.mean(ss), sec, n=len(ss))
