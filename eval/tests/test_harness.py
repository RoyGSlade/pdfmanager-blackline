import json, sys
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from harness import metrics as M, degrade as D, recipes as R, core
from harness.cases.tc_news_04 import parse_blocks
from harness.cases.tc_res_05 import score_fields

BANDS = core.load_bands()


def test_cer_wer():
    assert M.cer("hello world", "hello world") == 0
    assert abs(M.cer("abcd", "abce") - 0.25) < 1e-9
    assert M.cer("abc", "") == 1.0 and M.wer("a b", "a c") == 0.5


def test_locate_and_window():
    h = "lorem ipsum " * 20 + "The quick brown fox jumps over the lazy dog" + " dolor" * 20
    assert M.window_for("quick brown fox jumps", h).startswith("quick brown")
    assert M.locate("zzzzzzzz qqqqqqq", h, 80) is None


def test_iou_matching():
    assert M.iou([0, 0, 10, 10], [0, 0, 10, 10]) == 1
    assert M.iou([0, 0, 1, 1], [5, 5, 6, 6]) == 0
    tp, fp, fn, _ = M.match_boxes([[0, 0, 10, 10], [20, 20, 30, 30]], [[1, 1, 10, 10], [50, 50, 60, 60]])
    assert (tp, fp, fn) == (1, 1, 1)
    assert M.prf(1, 1, 1) == (0.5, 0.5, 0.5)


def test_kendall_order():
    s = "alpha one two. beta three four. gamma five six. delta seven eight."
    tau, found = M.order_tau(["alpha one two", "beta three four", "gamma five six", "delta seven eight"], s)
    assert tau == 1.0 and found == 4
    tau2, _ = M.order_tau(["delta seven eight", "gamma five six", "beta three four", "alpha one two"], s)
    assert tau2 == -1.0


def test_ssim_identity_and_noise():
    im = Image.new("L", (200, 200), 255)
    ImageDraw.Draw(im).text((20, 80), "Hello SSIM", fill=0)
    assert M.ssim_images(im, im) == 1.0
    assert M.ssim_images(im, D.speckle(im, 0.03)) < 0.99


def test_band_mapping_lower_and_higher():
    b = BANDS["NEWS-01"]  # CER lower is better
    assert M.map_score(0.02, b) == 5 and M.map_score(0.15, b) == 3 and M.map_score(0.30, b) == 1
    assert M.map_score(0.05, b) == 4
    h = BANDS["MISC-04"]
    assert [M.map_score(v, h) for v in (0.2, 0.55, 0.7, 0.9, 0.96)] == [1, 2, 3, 4, 5]


def test_every_goal_has_monotonic_bands():
    rub = json.loads((Path(__file__).resolve().parents[1] / "rubric.json").read_text())
    assert {g["goal_id"] for g in rub["goals"]} == set(BANDS)
    for gid, b in BANDS.items():
        v = [b["thresholds"][str(i)] for i in range(1, 6)]
        assert v == sorted(v, reverse=b["direction"] == "lower"), gid


def test_caps():
    b = BANDS["BOOK-05"]
    s, hits = M.apply_caps(5, b, {"size_ratio": 6.0})
    assert s == 1 and hits
    assert M.apply_caps(5, b, {"size_ratio": 1.5})[0] == 5


def test_degradation_deterministic():
    im = Image.new("L", (120, 120), 255)
    ImageDraw.Draw(im).text((10, 50), "determinism", fill=0)
    a, b = D.speckle(im, 0.015, "x"), D.speckle(im, 0.015, "x")
    assert np.array_equal(np.asarray(a), np.asarray(b))
    assert not np.array_equal(np.asarray(a), np.asarray(D.speckle(im, 0.015, "y")))
    assert np.asarray(D.bleed(im, 0.3)).min() <= 255


def test_skew_estimate():
    im = Image.new("L", (800, 400), 255)
    d = ImageDraw.Draw(im)
    for y in range(40, 360, 30):
        d.rectangle([40, y, 760, y + 8], fill=0)
    r = D.rotate(im, 3.0)
    assert abs(abs(M.estimate_skew_deg(r)) - 3.0) < 0.5


def test_guardrails():
    g = D.evaluate_guardrails({"cer": {"clean": 0.02, "blur0.6": 0.04}, "residual_deg": {"skew+3": 0.2}})
    assert g["blur_0.6"] is True and g["skew_deskew"] is True and g["speckle"] is None
    assert D.evaluate_guardrails({"cer": {"clean": 0.02, "blur0.6": 0.09}})["blur_0.6"] is False


def test_table_matching():
    t = R.U.Table([["h1", "h2"], ["1.5", "-2"], ["3", "4e-3"]])
    ok, tot, rok, rtot, cons = R.match_table([["h1", "h2"], ["1.5", "−2"], ["3", "4e-3"]], [t])
    assert ok == tot == 6 and rok == rtot == 3
    ok, tot, *_ = R.match_table([["h1", "h2"], ["1.5", "2"]], [t])
    assert ok == 3 and tot == 4


def test_parse_blocks_and_metadata():
    assert parse_blocks({"pages": [{"page": 2, "blocks": [{"bbox": [0, 0, 1, 1], "type": "Advertisement"}]}]}) == [{"page": 2, "box": [0, 0, 1, 1], "label": "ad"}]
    gt = {"title": "A Study", "authors": ["Jane Doe"], "report_number": "NASA/TM-1993-1", "date": "1993-05-01", "abstract": "x y z"}
    s = score_fields(gt, {"title": "A Study", "authors": ["Jane Doe"], "report_number": "nasa/tm-1993-1", "date": "1993-05-01", "abstract": "x y z"})
    assert all(v == 1.0 for v in s.values())


def test_missing_gt_and_cli_are_not_exceptions(tmp_path):
    ctx = core.Ctx("t", Path("/nonexistent"), BANDS, gt_dir=tmp_path, cache=tmp_path / "c", results_dir=tmp_path / "r")
    import importlib
    for name in ("tc_news_01", "tc_form_05", "tc_news_06"):
        rec = core.run_case(ctx, importlib.import_module("harness.cases." + name))
        assert rec.score == 0 and rec.status in ("Blocked", "NoGroundTruth", "Failed")


def test_ground_truth_validation(tmp_path):
    from harness.validate_gt import validate_file
    p = tmp_path / "TC-NEWS-01.json"
    good = {"schema_version": 1, "test_case_id": "TC-NEWS-01", "goal_id": "NEWS-01", "kind": "snippets", "made_by": "x", "date": "2026-12-17", "method": "m",
            "files": [{"filename": "a.pdf", "sha256": "0" * 64, "pages": 1, "items": [{"id": "1", "page": 1, "crop": [0, 0, 1, 1], "dpi": 300, "text": "hi"}]}]}
    p.write_text(json.dumps(good))
    assert validate_file(p) == []
    good["files"][0]["items"][0].pop("text")
    p.write_text(json.dumps(good))
    assert validate_file(p)
