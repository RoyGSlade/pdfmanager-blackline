"""Parsers added when the harness was wired to the real CLI (synthetic outputs in the documented shapes)."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from harness import pdfutil as U, commands as cmdtab, core  # noqa: E402
from harness.cases import tc_news_04, tc_man_04, tc_misc_01, tc_misc_03, tc_res_05  # noqa: E402


def test_pdfmanager_tables_json_header_plus_rows(tmp_path):
    d = {"recordType": "pdfmanager.tables", "tables": [{"page": 3, "header": ["A", "B"], "headerRows": [["A", ""], ["", "B"]],
         "rows": [[{"text": "1", "kind": "number"}, {"text": "x", "kind": "text"}]]}]}
    (tmp_path / "f.tables.json").write_text(json.dumps(d))
    (tmp_path / "f.table-1.csv").write_text("A,B\n1,x\n")
    t = U.load_tables(tmp_path)
    assert len(t) == 1 and t[0].rows == [["A", "B"], ["1", "x"]] and t[0].page == 3
    assert U.load_tables(tmp_path / "f.tables.json")[0].rows == t[0].rows      # the picked file stands for its folder


def test_listing_rows_become_label_plus_values(tmp_path):
    p = tmp_path / "l.json"
    p.write_text(json.dumps({"recordType": "pdfmanager.listing", "rows": [
        {"page": 2, "label": "Adams", "values": ["10", "20"]}, {"page": 2, "label": "Bell", "values": ["3"]}]}))
    t = U.load_tables(p)
    assert t[0].rows == [["Adams", "10", "20"], ["Bell", "3"]]


def test_blocks_manifest_prefers_bbox_list_over_box_dict():
    data = {"pages": [{"page": 1, "blocks": [{"type": "headline", "box": {"x": 1, "y": 2, "w": 10, "h": 5}, "bbox": [1, 2, 11, 7]}]}]}
    b = tc_news_04.parse_blocks(data)
    assert b == [{"page": 1, "box": [1.0, 2.0, 11.0, 7.0], "label": "headline"}]
    only_dict = {"pages": [{"page": 1, "blocks": [{"type": "ad", "box": {"x": 1, "y": 2, "w": 10, "h": 5}}]}]}
    assert tc_news_04.parse_blocks(only_dict)[0]["box"] == [1.0, 2.0, 11.0, 7.0]


def test_split_index_camel_case_ranges():
    idx = {"sections": [{"startPage": 3, "endPage": 5}, {"startPage": 1, "endPage": 2}]}
    assert tc_man_04.ranges_from_index(idx) == [(1, 2), (3, 5)]


def test_catalog_text_puts_page_label_right_after_heading():
    d = {"entries": [{"heading": "Stradivarius, 1698", "number": "4481", "description": "violin", "price": "$7,500", "pageLabel": "11"}]}
    assert tc_misc_01.catalog_text(d).startswith("Stradivarius, 1698 11 4481")


def test_index_groups_read_heading_and_page_dicts():
    d = {"groups": [{"letter": "a", "entries": [{"heading": "Adams", "pages": [{"text": "12", "from": 12}]}]}]}
    g = tc_misc_03.flatten(d)
    assert g == [("A", [("adams", {"12"})])]


def test_metadata_year_only_truth_scored_at_its_own_precision():
    gt = {"title": "t", "authors": ["A B"], "report_number": "L5H11a", "date": "1946", "abstract": "x"}
    got = {"title": "t", "authors": ["A B"], "reportId": "NACA-ARR-L5H11a", "date": "1946-08", "abstract": "x"}
    s = tc_res_05.score_fields(gt, got)
    assert s["date"] == 1.0 and s["report_number"] == 1.0
    assert tc_res_05.score_fields(gt, {**got, "date": "1947-01"})["date"] == 0.0


def test_every_goal_has_a_command_and_puts_the_pdf_first():
    for key, c in cmdtab.COMMANDS.items():
        assert c.args[0] != "{input}"
        if c.args[0] != "batch":  # batch <command> <dir>
            assert c.args[1] in ("{input}", "{indir}"), key
    assert "ocr" in cmdtab.COMMANDS["NEWS-01"].args and "--optimize" not in cmdtab.COMMANDS["BOOK-05"].args


def test_pick_resolves_the_one_output_file(tmp_path, monkeypatch):
    import subprocess

    class CP:
        returncode, stdout, stderr = 0, "", ""

    def fake(cmd, **kw):
        out = Path(cmd[cmd.index("--out-dir") + 1])
        (out / "x.tables.json").write_text("{}")
        return CP()

    monkeypatch.setattr(subprocess, "run", fake)
    ctx = core.Ctx("t", tmp_path, {}, gt_dir=tmp_path, cache=tmp_path / "c", results_dir=tmp_path / "r")
    ctx.begin("RES-01", "TC-RES-01")
    r = ctx.cli("RES-01", tmp_path / "in.pdf")
    assert r.out.name == "x.tables.json" and r.dir.name.endswith(".d")
