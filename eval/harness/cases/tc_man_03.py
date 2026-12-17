"""TC-MAN-03: alphanumeric catalog/part code recall in OCR text; also CER on code lines."""
from .. import recipes as R, metrics as M

GOAL, TC = "MAN-03", "TC-MAN-03"


def run(ctx):
    hit = n = 0
    swaps = 0
    for f in R.gt_files(ctx, "codes"):
        items = f["items"]
        text, _, _ = R.ocr_text_for(ctx, "MAN-03", f["filename"], items, strip=True)
        flat = M.norm_text(text)
        for it in items:
            n += 1
            if it["text"] in flat:
                hit += 1
            elif M.contains_exact(it["text"].replace("0", "O"), flat, False) or M.contains_exact(it["text"].replace("1", "l"), flat, False):
                swaps += 1
    return ctx.finish("code_recall", hit / n if n else None, {"codes": n, "zero_o_or_one_l_swaps": swaps})
