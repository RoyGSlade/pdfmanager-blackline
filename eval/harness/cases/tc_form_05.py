"""TC-FORM-05: conversion keeps the printed page: SSIM at 150 DPI, same page count, margins intact."""
import numpy as np
from .. import recipes as R, pdfutil as U, metrics as M
from ..core import Failed

GOAL, TC = "FORM-05", "TC-FORM-05"
FILES = ["irs_f941.pdf", "irs_f8949.pdf", "irs_f4506t.pdf"]


def ink_bbox(im):
    a = np.asarray(im.convert("L")) < 128
    ys, xs = np.where(a)
    return (xs.min(), ys.min(), xs.max(), ys.max()) if len(xs) else (0, 0, 0, 0)


def run(ctx):
    ss, counts, margins = [], [], []
    for name in FILES:
        src = ctx.pdf(name)
        n = ctx.page_count(src)
        r = ctx.cli("FORM-05", src, pages=n, tag=ctx.tag(name, 12))
        m = ctx.page_count(r.out)
        counts.append(m == n)
        for p in range(1, min(n, m, 4) + 1):
            a, b = U.render(src, p, 150), U.render(r.out, p, 150)
            ss.append(M.ssim_images(a, b))
            ba, bb = ink_bbox(a), ink_bbox(b)
            margins.append(all(abs(x - y) <= 4 for x, y in zip(ba, bb)))
    return ctx.finish("ssim", R.mean(ss), {"page_count_match": 1 if all(counts) else 0, "margin_ok": 1 if all(margins) else 0}, n=len(ss))
