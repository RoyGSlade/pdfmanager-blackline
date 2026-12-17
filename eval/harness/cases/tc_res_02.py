"""TC-RES-02: two-column papers: reading order of anchors and no inter-column sentence splicing."""
from .. import recipes as R
GOAL, TC = "RES-02", "TC-RES-02"
def run(ctx):
    return R.reading_order(ctx, "RES-02", strip=False)
