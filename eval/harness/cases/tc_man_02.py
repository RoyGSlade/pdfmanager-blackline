"""TC-MAN-02: table cells exact match including units."""
from .. import recipes as R
GOAL, TC = "MAN-02", "TC-MAN-02"
def run(ctx):
    return R.table_cells(ctx, "MAN-02", "cell_exact_match", strip=True)
