"""TC-NEWS-05: parquet shards load cleanly and the shipping/notice blocks of a 1898 Gazette page come back as rows."""
from .. import recipes as R, pdfutil as U

GOAL, TC = "NEWS-05", "TC-NEWS-05"
SHARDS = ["dlc_zurich_ver04.parquet", "nvln_kern_ver01.parquet", "wvu_Rose_ver02.parquet"]


def parquet_load_rate(ctx) -> float:
    import pyarrow.parquet as pq
    ok = 0
    for name in SHARDS:
        src = ctx.pdf(name)
        truth = pq.read_table(str(src)).to_pylist()
        r = ctx.cli("NEWS-05:parquet", src, tag=name[:12])
        recs = U.load_json(r.out)
        recs = recs.get("records", recs.get("pages", recs)) if isinstance(recs, dict) else recs   # pdfmanager.newspaper: pages[]
        ok += len(recs) == len(truth) and all(str(a.get("text")) == str(b.get("text")) for a, b in zip(recs, truth))
    return ok / len(SHARDS)


def run(ctx):
    rate = parquet_load_rate(ctx)
    rec = R.table_cells(ctx, "NEWS-05", "row_recovery", row_metric=True, strip=True, extra={"parquet_load_rate": rate})
    return rec
