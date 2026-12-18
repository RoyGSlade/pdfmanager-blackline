"""TC-RES-01: NASA report tables: cell accuracy, signs and exponents preserved."""
from .. import recipes as R
GOAL, TC = "RES-01", "TC-RES-01"
def run(ctx):
    return R.table_cells(ctx, "RES-01", "cell_exact_match")
