"""TC-MISC-04: 20 proper nouns / years looked up in the searchable output."""
from .. import recipes as R
GOAL, TC = "MISC-04", "TC-MISC-04"
def run(ctx):
    rec = R.phrase_recall(ctx, "MISC-04", strip=True)
    rec.metric_name = "query_recall"
    return rec
