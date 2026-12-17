"""Review round 5c, generated data only: NEWS-05 parquet check = schema validation + record/text comparison (secondary metric), and the
alternative reading (mean of row_recovery and the parquet check, banded). The official score is unchanged."""
import json
import sys
from pathlib import Path
from types import SimpleNamespace

import pyarrow as pa
import pyarrow.parquet as pq

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from harness import metrics as M, parquet_check as PC   # noqa: E402
from harness import core   # noqa: E402
from harness.cases import tc_news_05 as N5   # noqa: E402

BANDS = json.loads((Path(__file__).resolve().parents[1] / "bands.json").read_text())["goals"]
SCHEMA = pa.schema([("id", pa.string()), ("date", pa.string()), ("edition", pa.string()), ("page", pa.string()),
                    ("file_name", pa.string()), ("word_count", pa.int64()), ("text", pa.string())])
ROWS = [dict(id=f"p{i}", date="1898-02-01", edition="1", page=str(i), file_name=f"f{i}.txt", word_count=3 + i, text=f"some text {i}") for i in range(1, 4)]
COLS = [f.name for f in SCHEMA]


def _out(rows=ROWS, columns=COLS):
    """What the CLI writes (pdfmanager.newspaper): camelCase fields, whole numbers for edition/page."""
    pages = [dict(id=r["id"], date=r["date"], edition=int(r["edition"]), page=int(r["page"]), fileName=r["file_name"],
                  wordCount=r["word_count"], text=r["text"]) for r in rows]
    return {"recordType": "pdfmanager.newspaper", "columns": columns, "rowCount": len(rows), "pages": pages}


def test_a_faithful_output_passes_schema_count_and_text():
    c = PC.check_shard(SCHEMA, ROWS, _out())
    assert c["ok"] and c["schema_ok"] and c["count_ok"] and c["text_ok"], c


def test_missing_column_in_the_output_fails_the_schema():
    out = _out(columns=COLS[:-1])
    for p in out["pages"]:
        del p["text"]
    c = PC.check_shard(SCHEMA, ROWS, out)
    assert not c["schema_ok"] and not c["ok"] and "text" in c["missing_fields"], c


def test_wrong_type_fails_the_schema_but_a_digit_string_carried_as_a_number_is_compatible():
    out = _out()
    out["pages"][1]["wordCount"] = "5"          # int column carried as text: incompatible
    c = PC.check_shard(SCHEMA, ROWS, out)
    assert not c["schema_ok"] and c["type_errors"] == ["word_count[1]"] and c["text_ok"], c
    out2 = _out()
    out2["pages"][0]["date"] = 18980201         # string column that is not a whole-number string: incompatible
    assert not PC.check_shard(SCHEMA, ROWS, out2)["schema_ok"]


def test_dropped_record_and_altered_text_fail_without_touching_the_schema_verdict():
    short = PC.check_shard(SCHEMA, ROWS, _out(ROWS[:2]))
    assert short["schema_ok"] and not short["count_ok"] and not short["ok"]
    out = _out()
    out["pages"][2]["text"] = "some text 3 "
    c = PC.check_shard(SCHEMA, ROWS, out)
    assert c["schema_ok"] and c["count_ok"] and not c["text_ok"] and not c["ok"]


def test_plain_record_list_without_column_list_is_judged_by_fields():
    c = PC.check_shard(SCHEMA, ROWS, [dict(r) for r in ROWS])
    assert c["ok"], c                           # exact column names are accepted as fields too
    assert not PC.check_shard(SCHEMA, ROWS, [])["ok"]


def test_alt_mean_and_its_band():
    assert PC.alt_mean(0.8, 1.0) == 0.9 and PC.alt_mean(0.5, 0.0) == 0.25
    band = BANDS["NEWS-05"]
    assert M.map_score(PC.alt_mean(0.8, 1.0), band) == 5 and M.map_score(PC.alt_mean(0.5, 0.0), band) == 1


def _ctx(tmp_path, out_by_shard):
    for n in N5.SHARDS:
        pq.write_table(pa.Table.from_pylist(ROWS, schema=SCHEMA), tmp_path / n)

    def cli(key, src, **kw):
        p = tmp_path / (Path(src).stem + ".json")
        p.write_text(json.dumps(out_by_shard(Path(src).name)))
        return SimpleNamespace(out=p)
    return SimpleNamespace(pdf=lambda n: tmp_path / n, cli=cli, bands=BANDS, tag=core.Ctx.tag)


def test_run_reports_alt_mean_without_changing_the_official_score(tmp_path, monkeypatch):
    ctx = _ctx(tmp_path, lambda name: _out())
    seen = {}

    def fake_table_cells(ctx_, key, metric, **kw):
        seen["extra"] = kw["extra"]
        return SimpleNamespace(metric_value=0.5, secondary=dict(kw["extra"]), score=2, notes="n=79")
    monkeypatch.setattr(N5.R, "table_cells", fake_table_cells)
    rec = N5.run(ctx)
    assert rec.score == 2 and rec.metric_value == 0.5                    # official: untouched
    assert rec.secondary["parquet_check"] == 1.0 and rec.secondary["parquet_load_rate"] == 1.0
    assert rec.secondary["alt_mean_score"] == 0.75 and rec.secondary["alt_mean_band"] == 4
    assert "alternative reading" in rec.notes and "band 4" in rec.notes


def test_run_shows_a_schema_failure_in_the_check_but_not_in_the_load_rate(tmp_path, monkeypatch):
    def bad(name):
        o = _out()
        if name == N5.SHARDS[0]:
            for p in o["pages"]:
                del p["fileName"]
        return o
    ctx = _ctx(tmp_path, bad)
    monkeypatch.setattr(N5.R, "table_cells", lambda c, k, m, **kw: SimpleNamespace(metric_value=0.9, secondary=dict(kw["extra"]), score=5, notes=""))
    rec = N5.run(ctx)
    assert rec.secondary["parquet_load_rate"] == 1.0                      # the old check is blind to the missing field
    assert abs(rec.secondary["parquet_check"] - 2 / 3) < 1e-9
    assert abs(rec.secondary["alt_mean_score"] - (0.9 + 2 / 3) / 2) < 1e-6
    assert "file_name" in rec.notes


# ---- review round 5c, part 2: unscored rows and accepted alternates in the table comparison
from harness import recipes as R   # noqa: E402


def _tbl(rows, header_joined=False):
    return SimpleNamespace(rows=rows, header_joined=header_joined, header_lines=None)


GT = [["Vessel", "Master", "From"], ["Aloha", "Dabel", "Honolulu"], ["Mohican", "Saunders", "Callao"], ["Defender", "Hellingsen", "Seattle"]]


def test_unscored_header_row_is_neither_scored_nor_counted():
    out = _tbl([["x", "y", "z"], *GT[1:]])               # the header was not recovered (names differ)
    base = R.match_table(GT, [out])
    marked = R.match_table(GT, [out], unscored=[0])
    assert base[:4] == (9, 12, 3, 4) and marked[:4] == (9, 9, 3, 3)
    assert marked[4] == 3                                  # column count still checked on body rows
    short = _tbl([["x", "y"], *[r[:2] for r in GT[1:]]])   # lost a column: still counts against the body
    assert R.match_table(GT, [short], unscored=[0])[4] == 0


def test_unscored_row_shifts_alternate_indices_and_header_rows():
    rows, hr, alts = R.apply_marks(GT, 2, unscored=[0], alternates=[{"row": 2, "col": 2, "accepted": ["Kallao"]}])
    assert len(rows) == 3 and hr == 1 and alts == {(1, 2): {"kallao"}}


def test_accepted_alternate_matches_either_reading_and_nothing_else():
    alt = [{"row": 2, "col": 2, "accepted": ["Cal'ao"], "note": "printed"}]
    printed = _tbl([GT[0], GT[1], ["Mohican", "Saunders", "Cal'ao"], GT[3]])
    intended = _tbl(GT)
    other = _tbl([GT[0], GT[1], ["Mohican", "Saunders", "Callo"], GT[3]])
    assert R.match_table(GT, [printed], alternates=alt)[0] == 12
    assert R.match_table(GT, [intended], alternates=alt)[0] == 12
    assert R.match_table(GT, [other], alternates=alt)[0] == 11
    assert R.match_table(GT, [printed])[0] == 11            # without the list only the key's reading counts


def test_alternates_work_on_numeric_cells_and_on_a_joined_header():
    gt = [["Item", "Qty"], ["a", "10"], ["b", "7"]]
    alt = [{"row": 2, "col": 1, "accepted": ["1"]}]
    assert R.match_table(gt, [_tbl([["Item", "Qty"], ["a", "10"], ["b", "1"]])], numeric=True, alternates=alt)[0] == 6
    two = [["", "Qty"], ["Item", "kg"], ["a", "10"], ["b", "7"]]
    out = _tbl([["Item", "Qty kg"], ["a", "10"], ["b", "8"]], header_joined=True)
    got = R.match_table(two, [out], header_rows=2, alternates=[{"row": 3, "col": 1, "accepted": ["8"]}])
    assert got[:4] == (6, 6, 3, 3)
    assert R.match_table(two, [out], header_rows=2)[0] == 5
