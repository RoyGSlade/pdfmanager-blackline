"""TC-NEWS-02: searchable PDF; phrase hit rate and word-box IoU vs ground-truth boxes."""
from .. import recipes as R
GOAL, TC = "NEWS-02", "TC-NEWS-02"
def run(ctx):
    return R.phrase_recall(ctx, "NEWS-02", strip=True, with_boxes=True)
