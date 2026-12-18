"""TC-NEWS-05: parquet shards load cleanly and the shipping/notice blocks of a 1898 Gazette page come back as rows."""
from .. import recipes as R, pdfutil as U, metrics as M, parquet_check as PC

GOAL, TC = "NEWS-05", "TC-NEWS-05"
SHARDS = ["dlc_zurich_ver04.parquet", "nvln_kern_ver01.parquet", "wvu_Rose_ver02.parquet"]


def parquet_results(ctx) -> dict:
    """Both parquet readings from one CLI run per shard. parquet_load_rate is the original check (record count and text equality,
    pairs in shard order) and is what the band cap uses; parquet_check (review round 5c) adds schema validation: the output carries
    the shard's columns and every field with a compatible type, plus the same count and text comparison. Secondary metrics only."""
    import pyarrow.parquet as pq
    ok = chk = sch = 0
    notes = []
    for name in SHARDS:
        src = ctx.pdf(name)
        table = pq.read_table(str(src))
        truth = table.to_pylist()
        r = ctx.cli("NEWS-05:parquet", src, tag=ctx.tag(name, 12))
        out = U.load_json(r.out)
        recs = out.get("records", out.get("pages", out)) if isinstance(out, dict) else out   # pdfmanager.newspaper: pages[]
        ok += len(recs) == len(truth) and all(str(a.get("text")) == str(b.get("text")) for a, b in zip(recs, truth))
        c = PC.check_shard(table.schema, truth, out)
        chk += c["ok"]
        sch += c["schema_ok"]
        if c["notes"]:
            notes.append(f"{name}: " + "; ".join(c["notes"]))
    n = len(SHARDS)
    return {"parquet_load_rate": ok / n, "parquet_schema_rate": sch / n, "parquet_check": chk / n, "notes": notes}


def parquet_load_rate(ctx) -> float:
    return parquet_results(ctx)["parquet_load_rate"]


def run(ctx):
    pr = parquet_results(ctx)
    rec = R.table_cells(ctx, "NEWS-05", "row_recovery", row_metric=True, strip=True,
                        extra={k: pr[k] for k in ("parquet_load_rate", "parquet_schema_rate", "parquet_check")})
    if rec.metric_value is not None:
        # Alternative reading only: the official score stays the band of row_recovery with its caps.
        alt = PC.alt_mean(rec.metric_value, pr["parquet_check"])
        band = ctx.bands[GOAL]
        rec.secondary["alt_mean_score"] = round(alt, 6)
        rec.secondary["alt_mean_band"] = M.map_score(alt, band)
        rec.notes += "; alternative reading: mean of both halves = {:.3f}, band {} (not the official score)".format(alt, rec.secondary["alt_mean_band"])
        if pr["notes"]:
            rec.notes += "; parquet check: " + " | ".join(pr["notes"])
    return rec
