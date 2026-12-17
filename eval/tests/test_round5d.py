"""Review round 5d (generated data only): output-name collisions in every case (MISC-03 regression) and the FORM-01 20-form set."""
import ast
import json
import sys
from pathlib import Path

import pytest

EVAL = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(EVAL))
from harness import core, form01_sources as S   # noqa: E402

CASES = sorted((EVAL / "harness/cases").glob("tc_*.py"))
GT = sorted((EVAL / "ground_truth").glob("TC-*.json"))


def _ctx(tmp_path):
    c = core.Ctx("t", tmp_path, core.load_bands(), cache=tmp_path / "cache", results_dir=tmp_path / "res")
    c.begin("MISC-03", "TC-MISC-03")
    return c


def _names():
    """Every file name any case can feed the CLI: ground-truth files, the FORM-01 source list, and a synthetic same-prefix trio."""
    out = {S_["filename"] for S_ in S.load()}
    for p in GT:
        d = json.loads(p.read_text())
        if isinstance(d, dict):
            out |= {f["filename"] for f in d.get("files", []) if isinstance(f, dict) and "filename" in f}
    return sorted(out)


def test_tag_keeps_same_prefix_names_apart():
    a = "sim_christian-heritage_1905_22_index_1905-01-01.pdf"
    b = "sim_christian-heritage_1884-1885_2_index_1884-01-01.pdf"
    c = "sim_christian-heritage_1912_29_index_1912-01-01.pdf"
    assert len({x[:20] for x in (a, b, c)}) == 1     # the old tag: one name for three inputs
    assert len({core.Ctx.tag(x, 20) for x in (a, b, c)}) == 3
    assert core.Ctx.tag(a, 20) == core.Ctx.tag(a, 20)   # deterministic


@pytest.mark.parametrize("n", [12, 14, 16, 20, 24])
def test_tags_unique_over_all_known_input_names(n):
    names = _names()
    assert len(names) >= 40
    tags = [core.Ctx.tag(x, n) for x in names]
    assert len(set(tags)) == len(names)


def test_cli_refuses_two_inputs_with_one_output_name(tmp_path):
    c = _ctx(tmp_path)
    c._stem_inputs["TC-MISC-03-x"] = "one.pdf"
    with pytest.raises(core.Failed, match="one output name"):
        c.cli("MISC-03", tmp_path / "two.pdf", tag="x")


def _tag_values(tree):
    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            for kw in node.keywords:
                if kw.arg == "tag":
                    yield kw.value


@pytest.mark.parametrize("path", CASES, ids=lambda p: p.stem)
def test_no_case_builds_a_tag_by_slicing_a_file_name(path):
    """A tag made as name[:N] collides for files with a common prefix (MISC-03, round 3 and again in 5d). Use ctx.tag(name, N)."""
    tree = ast.parse(path.read_text())
    for val in _tag_values(tree):
        sliced = [n for n in ast.walk(val) if isinstance(n, ast.Subscript) and isinstance(n.slice, ast.Slice)]
        assert not sliced, f"{path.name}: tag built by slicing ({ast.unparse(val)}); use ctx.tag()"


def test_every_cli_call_with_a_per_file_name_uses_ctx_tag():
    """Calls inside a loop over files must carry a tag (or out_name); a bare call in a loop writes one name per input."""
    bad = []
    for path in CASES:
        tree = ast.parse(path.read_text())
        for loop in [n for n in ast.walk(tree) if isinstance(n, (ast.For, ast.comprehension))]:
            for call in [n for n in ast.walk(loop) if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr == "cli"]:
                if not any(k.arg in ("tag", "out_name") for k in call.keywords):
                    bad.append(f"{path.name}:{call.lineno}")
    # the core guard (cli raises on a repeated name with another input) covers calls that pass a fixed name; list them for review
    assert not bad, f"cli calls in a loop without tag/out_name: {bad}"


# ---- FORM-01: 20-form set ------------------------------------------------------------------------
def test_form01_sources_cover_twenty_forms_with_hashes():
    files = S.load()
    assert len(files) == 20
    assert len({f["filename"] for f in files}) == 20
    assert all(len(f["sha256"]) == 64 for f in files)
    assert all(f["text_fields"] + f["checkbox_fields"] > 0 for f in files)


def test_form01_truth_reads_widgets_and_flatten_removes_them(tmp_path):
    from pypdf import PdfWriter
    from pypdf.generic import (ArrayObject, DictionaryObject, FloatObject, NameObject, NumberObject, TextStringObject)
    from harness import formutil as F
    w = PdfWriter()
    page = w.add_blank_page(200, 200)
    annots = ArrayObject()
    for ft, rect, ff in (("/Tx", (10, 10, 100, 30), 0), ("/Btn", (10, 50, 20, 60), 0), ("/Btn", (10, 80, 50, 100), 65536), ("/Ch", (10, 120, 80, 140), 0)):
        d = DictionaryObject({NameObject("/Type"): NameObject("/Annot"), NameObject("/Subtype"): NameObject("/Widget"), NameObject("/FT"): NameObject(ft),
                              NameObject("/Ff"): NumberObject(ff), NameObject("/T"): TextStringObject("f"),
                              NameObject("/Rect"): ArrayObject([FloatObject(x) for x in rect])})
        annots.append(w._add_object(d))
    page[NameObject("/Annots")] = annots
    src = tmp_path / "f.pdf"
    w.write(src)
    t = S.truth_boxes(src)
    assert sorted(b["type"] for b in t) == ["checkbox", "text"]       # choice and push button are not scored
    assert t[0]["box"][1] == pytest.approx(200 - 30)                 # top-left origin
    flat = tmp_path / "flat.pdf"
    F.flatten_form(src, flat)
    assert F.field_boxes(flat) == []
    assert S.sha256(src) == S.sha256(src)
