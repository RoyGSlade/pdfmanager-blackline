"""TC-BOOK-05: optimised searchable PDF: SSIM on pages 1-5 at 150 DPI, size ratio, search recall of original words.
The CLI input is image-only (the file's inherited text layer stripped by the harness); the recall probe words come from the
untouched file's text layer, and must be found in the text layer PDFManager's own OCR wrote."""
import re
from .. import recipes as R, metrics as M, pdfutil as U

GOAL, TC = "BOOK-05", "TC-BOOK-05"
FILES = ["gospelwoeslents01hallgoog_1891-01-01.pdf", "heandsheorapoet02storgoog_1884-01-01.pdf"]


def run(ctx):
    ss, ratios, rec = [], [], []
    for name in FILES:
        sub, _ = ctx.image_only(name, [1, 2, 3, 4, 5])
        ref, _ = ctx.subset(name, [1, 2, 3, 4, 5])      # untouched pages: source of probe words only
        r = ctx.cli("BOOK-05", sub, pages=5, tag=name[:20])
        ss += R.ssim_pages(sub, r.out, [1, 2, 3, 4, 5], 150)
        ratios.append(r.out.stat().st_size / sub.stat().st_size)
        orig = " ".join(U.text_layer_pages(ref))
        words = sorted({w for w in re.findall(r"[a-z]{8,}", orig.lower())})
        probe = words[:: max(1, len(words) // 20)][:20]
        if probe:
            out_t = M.norm_text(" ".join(U.text_layer_pages(r.out)), True)
            rec.append(sum(w in out_t for w in probe) / len(probe))
    sec = {"size_ratio": max(ratios), "pages_compared": len(ss)}
    if rec:
        sec["search_recall"] = R.mean(rec)
    return ctx.finish("ssim", R.mean(ss), sec, n=len(ss))
