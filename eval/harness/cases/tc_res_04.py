"""TC-RES-04: searchable PDF of legacy NASA reports: technical terms, report numbers, authors found."""
from .. import recipes as R
GOAL, TC = "RES-04", "TC-RES-04"
def run(ctx):
    return R.phrase_recall(ctx, "RES-04", strip=True)
