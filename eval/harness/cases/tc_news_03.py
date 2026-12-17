"""TC-NEWS-03: reading order of article anchors (Kendall tau) on broadsheets."""
from .. import recipes as R
GOAL, TC = "NEWS-03", "TC-NEWS-03"
def run(ctx):
    return R.reading_order(ctx, "NEWS-03", strip=True)
