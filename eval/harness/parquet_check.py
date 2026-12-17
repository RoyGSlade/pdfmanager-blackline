"""NEWS-05 parquet half: schema validation + record/text comparison of a CLI output against the shard it came from.

Secondary metric only (review round 5c); the official NEWS-05 score is still row_recovery. Pure functions, no CLI calls."""
from __future__ import annotations

import re



def arrow_kind(t) -> str:
    """Shard column type as one of str, int, float, bool, other."""
    import pyarrow as pa
    if pa.types.is_integer(t):
        return "int"
    if pa.types.is_floating(t) or pa.types.is_decimal(t):
        return "float"
    if pa.types.is_boolean(t):
        return "bool"
    if pa.types.is_string(t) or pa.types.is_large_string(t):
        return "str"
    return "other"


def camel(name: str) -> str:
    parts = re.split(r"[_\s]+", name)
    return parts[0] + "".join(p[:1].upper() + p[1:] for p in parts[1:])


def field_of(rec: dict, col: str):
    """The record's value for a shard column: the column name itself, or its camelCase form. Returns (found, value)."""
    for k in (col, camel(col)):
        if k in rec:
            return True, rec[k]
    return False, None


def type_ok(kind: str, value, truth) -> bool:
    """Compatible: same kind; a string column may be carried as a whole number when its text is one (normalisation);
    an int may widen to float. null only where the shard has null."""
    if value is None or truth is None:
        return value is None and truth is None
    if kind == "bool":
        return isinstance(value, bool)
    if isinstance(value, bool):
        return False
    if kind == "int":
        return isinstance(value, int)
    if kind == "float":
        return isinstance(value, (int, float))
    if kind == "str":
        return isinstance(value, str) or (isinstance(value, int) and bool(re.fullmatch(r"\d+", str(truth).strip())))
    return True   # other kinds: presence only


def check_shard(schema, truth_rows: list[dict], out: dict | list) -> dict:
    """schema: pyarrow Schema of the shard; truth_rows: its rows as dicts; out: the CLI output (dict with columns/pages, or a list of records).
    Returns {schema_ok, columns_ok, missing_fields, type_errors, count_ok, text_ok, ok, notes}."""
    names = list(schema.names)
    kinds = {n: arrow_kind(schema.field(n).type) for n in names}
    if isinstance(out, dict):
        recs = out.get("records", out.get("pages", []))
        cols = out.get("columns")
    else:
        recs, cols = out, None
    recs = [r for r in recs if isinstance(r, dict)]
    notes: list[str] = []
    columns_ok = cols is None or list(cols) == names   # output without a column list is judged by its fields below
    if not columns_ok:
        notes.append(f"columns {cols} != {names}")
    missing: set[str] = set()
    type_err: list[str] = []
    for i, rec in enumerate(recs):
        tr = truth_rows[i] if i < len(truth_rows) else {}
        for n in names:
            found, v = field_of(rec, n)
            if not found:
                missing.add(n)
            elif not type_ok(kinds[n], v, tr.get(n)):
                type_err.append(f"{n}[{i}]")
    if missing:
        notes.append("missing fields " + ",".join(sorted(missing)))
    if type_err:
        notes.append("type errors " + ",".join(type_err[:5]))
    if not recs:
        notes.append("no records")
    schema_ok = columns_ok and not missing and not type_err and bool(recs)
    count_ok = len(recs) == len(truth_rows)
    text_ok = count_ok and all(str(a.get("text")) == str(b.get("text")) for a, b in zip(recs, truth_rows))
    if not count_ok:
        notes.append(f"{len(recs)} records, shard has {len(truth_rows)}")
    elif not text_ok:
        notes.append("text differs")
    return {"schema_ok": schema_ok, "columns_ok": columns_ok, "missing_fields": sorted(missing), "type_errors": type_err,
            "count_ok": count_ok, "text_ok": text_ok, "ok": schema_ok and count_ok and text_ok, "notes": notes}


def alt_mean(row_recovery: float, parquet_check: float) -> float:
    """Alternative reading: the mean of the two halves of the goal."""
    return (row_recovery + parquet_check) / 2
