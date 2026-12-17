"""Review round 4 harness changes, generated data only: MISC-01 one-to-one entries, RES-01 multi-line headers, MISC-03 stems."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from harness import recipes as R, pdfutil as U   # noqa: E402
from harness.cases import tc_misc_01, tc_misc_03   # noqa: E402


def _item(entry, ref):
    return {"entry": entry, "page_refs": [ref]}


def _entry(heading, label, number="4000"):
    return {"heading": heading, "pageLabel": label, "number": number, "description": "Stradivarius model.", "price": "$5"}


def test_same_name_twice_is_matched_one_to_one():
    items = [_item("Jacques Boquay, Paris, 1732", "25"), _item("Jacques Boquay, Paris, 1732", "26")]
    both = {"entries": [_entry("JACQUES BOQUAY, PARIS, 1732", "25"), _entry("JACQUES BOQUAY, PARIS, 1732", "26")]}
    assert tc_misc_01.score_entries(items, both) == 2
    # only one output entry: it can answer one item, never both
    one = {"entries": [_entry("JACQUES BOQUAY, PARIS, 1732", "25")]}
    assert tc_misc_01.score_entries(items, one) == 1
    # a missing entry or a wrong reference still fails
    wrong = {"entries": [_entry("JACQUES BOQUAY, PARIS, 1732", "25"), _entry("JACQUES BOQUAY, PARIS, 1732", "27")]}
    assert tc_misc_01.score_entries(items, wrong) == 1


def test_page_reference_is_read_from_the_entry_not_a_late_window():
    # heading longer than the needle by two OCR characters, number right after: no digit can be swallowed
    d = {"entries": [_entry("MartTtio ALBANI, BoLzaNo, 1740", "28", "4449"), _entry("Other Maker, Rome, 1700", "29", "4450")]}
    assert tc_misc_01.score_entries([_item("Mattio Albani, Bolzano, 1740", "28")], d) == 1
    # the number or description of the entry is not accepted as the reference when pageLabel disagrees
    d2 = {"entries": [_entry("Mattio Albani, Bolzano, 1740", "27", "28")]}
    assert tc_misc_01.score_entries([_item("Mattio Albani, Bolzano, 1740", "28")], d2) == 0


def test_catalog_plain_text_fallback_unchanged():
    assert tc_misc_01.score_entries([_item("Mattio Albani, Bolzano, 1740", "28")], "MATTIO ALBANI, BOLZANO, 1740 28 4449 fine") == 1


GT_HEAD = [["r/R", "Twist", "c", "0.25c Position ΔX"], ["-", "(deg)", "(in)", "(in)"], ["0.1", "8.2", "5.45", "9.3"]]


def test_two_line_header_is_one_header_per_column_for_joined_tables():
    assert R.join_header_rows(GT_HEAD, 2)[0] == ["r/R -", "Twist (deg)", "c (in)", "0.25c Position ΔX (in)"]
    assert R.join_header_rows(GT_HEAD, 1) == GT_HEAD
    joined = U.Table([["r/R -", "Twist (deg)", "c (in)", "0.25c Position ΔX (in)"], ["0.1", "8.2", "5.45", "9.3"]], header_joined=True)
    ok, tot, rows_ok, rows_tot, _ = R.match_table(GT_HEAD, [joined], header_rows=2)
    assert (ok, tot, rows_ok, rows_tot) == (8, 8, 2, 2)
    # the tool's own line split is layout: a wrong header cell still fails
    bad = U.Table([["r/R -", "Twist (deg)", "c (in)", "AX (in)"], ["0.1", "8.2", "5.45", "9.3"]], header_joined=True)
    assert R.match_table(GT_HEAD, [bad], header_rows=2)[0] == 7
    # a table that is not marked joined keeps the ground truth rows as printed (two header rows)
    raw = U.Table([GT_HEAD[0], GT_HEAD[1], GT_HEAD[2]])
    assert R.match_table(GT_HEAD, [raw], header_rows=2)[:2] == (12, 12)


def test_pdfmanager_tables_marks_header_joined():
    data = {"tables": [{"page": 1, "header": ["a", "b"], "rows": [[{"text": "1"}, {"text": "2"}]]}, {"page": 2, "header": [], "rows": [[{"text": "1"}]]}]}
    t = U.pdfmanager_tables(data, "x")
    assert t[0].header_joined and t[0].rows[0] == ["a", "b"] and not t[1].header_joined


def test_unprinted_sub_entry_stem():
    assert tc_misc_03.same_entry("catholic church—idea of education", "catholic church becomes protestant—idea of education")
    assert tc_misc_03.same_entry("cramer—portrait", "cramer (mrs. mary grant), address—portrait")
    assert tc_misc_03.same_entry("america—pope appeals to", "america—pope appeals to")
    assert not tc_misc_03.same_entry("cramer—portrait", "crowley (father)—portrait")        # another parent
    assert not tc_misc_03.same_entry("cramer—portrait", "cramer (mrs. mary grant), address—kindness")   # another sub-entry
    assert not tc_misc_03.same_entry("bible for all", "bible—destroying")


# ---- round 4b: group / spanning header labels cap RES-01 and NEWS-05 (Fable review round 4)
def _gt_two_level():
    return [["r/R", "0.25c Position ΔX", "0.25c Position ΔY", "Airfoil"], ["-", "(in)", "(in)", "-"], ["0.1", "9.3", "0", "RC"]]


def test_group_labels_prefix_and_span_rules():
    assert R.group_labels(_gt_two_level(), 2) == [("0.25c Position", [1, 2])]
    gt = [["ARRIVE", "", "LEAVE", ""], ["From A", "", "For B", ""], ["Aus", "Feb 1", "Mar", "Feb 3"]]
    assert R.group_labels(gt, 2) == [("ARRIVE", [0, 1]), ("LEAVE", [2, 3])]
    assert R.group_labels(gt, 1) == []          # single-header table: no group labels
    assert R.group_labels([["a", "b"], ["c", "d"]], 2) == []


def test_missing_group_label_is_counted_and_found_in_either_header_form():
    gt = _gt_two_level()
    dropped = U.Table([["r/R -", "ΔX (in)", "ΔY (in)", "Airfoil -"]], header_joined=True, header_lines=[["r/R", "ΔX", "ΔY", "Airfoil"], ["-", "(in)", "(in)", "-"]])
    assert R.group_labels_missing(gt, 2, dropped) == (1, ["0.25c Position"])
    assert R.group_labels_missing(gt, 2, None) == (1, ["0.25c Position"])
    joined = U.Table([["r/R -", "0.25c Position ΔX (in)", "ΔY (in)", "Airfoil -"]], header_joined=True)
    assert R.group_labels_missing(gt, 2, joined)[1] == []
    lines_only = U.Table([["r/R -", "ΔX (in)", "ΔY (in)", "Airfoil -"]], header_joined=True, header_lines=[["", "0.25c Position", "", ""], ["r/R", "ΔX", "ΔY", "Airfoil"]])
    assert R.group_labels_missing(gt, 2, lines_only)[1] == []
    plain = U.Table([gt[0], gt[1], gt[2]])       # CSV table read as printed (not joined)
    assert R.group_labels_missing(gt, 2, plain)[1] == []


def test_match_table_reports_missing_labels_and_cap_applies():
    import json
    from harness import metrics as M
    gt = _gt_two_level()
    t = U.Table([["r/R -", "ΔX (in)", "ΔY (in)", "Airfoil -"], ["0.1", "9.3", "0", "RC"]], header_joined=True)
    rep: dict = {}
    R.match_table(gt, [t], header_rows=2, report=rep)
    assert rep["group_labels"] == 1 and rep["missing"] == ["0.25c Position"]
    bands = json.loads((Path(__file__).resolve().parents[1] / "bands.json").read_text())["goals"]
    for goal in ("RES-01", "NEWS-05"):
        score, hit = M.apply_caps(5, bands[goal], {"missing_group_labels": 1, "parquet_load_rate": 1.0})
        assert score == 4 and "Fable review round 4" in hit[0]
        assert M.apply_caps(5, bands[goal], {"missing_group_labels": 0, "parquet_load_rate": 1.0})[0] == 5
