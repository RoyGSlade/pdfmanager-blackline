"""TC-MISC-02: census tables: dotted leaders stripped, numeric cells in the right column."""
from .. import recipes as R
GOAL, TC = "MISC-02", "TC-MISC-02"
def run(ctx):
    return R.table_cells(ctx, "MISC-02", "numeric_cell_rate", numeric=True, strip=True)
