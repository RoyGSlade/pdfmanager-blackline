"""Round 7a (generated data only): NEWS-04 scores macro F1 over labels with >= 5 key boxes (ruling 2026-12-18)."""
import sys, types
from pathlib import Path
EVAL = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(EVAL)); sys.path.insert(0, str(EVAL / "harness"))
from harness import core                    # noqa: E402
from harness.cases import tc_news_04 as T   # noqa: E402


def test_band_carries_the_ruling():
    b = core.load_bands()["NEWS-04"]
    assert b["min_label_support"] == 5 and "2026-12-18" in b["ruling_min_label_support"]


def _run(monkeypatch, tmp_path, items, pred):
    import json
    ctx = core.Ctx("t", tmp_path, core.load_bands(), cache=tmp_path / "c", results_dir=tmp_path / "r")
    monkeypatch.setattr(T.R, "gt_files", lambda c, k: [{"filename": "x.pdf", "items": items}])
    monkeypatch.setattr(ctx, "image_only", lambda fn, pages: (tmp_path / "x.pdf", {1: 1}))
    out = tmp_path / "o.json"; out.write_text(json.dumps({"blocks": pred}))
    monkeypatch.setattr(ctx, "cli", lambda *a, **k: types.SimpleNamespace(out=out))
    captured = {}
    monkeypatch.setattr(ctx, "finish", lambda m, v, sec, n: captured.update(metric=v, sec=sec) or captured)
    return T.run(ctx)


def test_rare_labels_are_reported_not_scored(monkeypatch, tmp_path):
    body = [{"page": 1, "box": [0, i * 20, 100, i * 20 + 10], "label": "body"} for i in range(6)]
    fig = [{"page": 1, "box": [200, 0, 300, 100], "label": "figure"}]          # one box: below support 5
    pred = [dict(b) for b in body]                                              # body perfect, figure missed
    r = _run(monkeypatch, tmp_path, body + fig, pred)
    assert r["metric"] == 1.0                                                   # only body is scored
    assert r["sec"]["labels_scored"] == 1 and r["sec"]["labels"] == 2
    assert r["sec"]["block_f1_all_labels"] == 0.5                               # full macro reported beside it
    assert abs(r["sec"]["block_f1_weighted"] - 6 / 7) < 1e-6


def test_falls_back_to_all_labels_when_none_reach_support(monkeypatch, tmp_path):
    items = [{"page": 1, "box": [0, 0, 10, 10], "label": "body"}, {"page": 1, "box": [50, 0, 60, 10], "label": "ad"}]
    r = _run(monkeypatch, tmp_path, items, [items[0]])
    assert r["sec"]["labels_scored"] == 2 and r["metric"] == 0.5


def test_two_key_entries_from_one_file_get_distinct_tags(monkeypatch, tmp_path):
    """Round 7b: the key holds Portsmouth 1894-06-16 page 1 and page 3 as two entries; they must not share an output name."""
    import json
    ctx = core.Ctx("t", tmp_path, core.load_bands(), cache=tmp_path / "c", results_dir=tmp_path / "r")
    items1 = [{"page": 1, "box": [0, 0, 10, 10], "label": "body"}]
    items3 = [{"page": 3, "box": [0, 0, 10, 10], "label": "body"}]
    monkeypatch.setattr(T.R, "gt_files", lambda c, k: [{"filename": "same.pdf", "items": items1}, {"filename": "same.pdf", "items": items3}])
    monkeypatch.setattr(ctx, "image_only", lambda fn, pages: (tmp_path / f"sub{pages[0]}.pdf", {pages[0]: 1}))
    tags = []
    out = tmp_path / "o.json"; out.write_text(json.dumps({"blocks": [{"page": 1, "box": [0, 0, 10, 10], "label": "body"}]}))
    monkeypatch.setattr(ctx, "cli", lambda *a, **k: tags.append(k["tag"]) or types.SimpleNamespace(out=out))
    monkeypatch.setattr(ctx, "finish", lambda m, v, sec, n: v)
    T.run(ctx)
    assert len(set(tags)) == 2
