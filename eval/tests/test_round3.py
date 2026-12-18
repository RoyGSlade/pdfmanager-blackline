"""Review round 3 harness changes, generated data only: output-stem collisions (MISC-03), locate (MAN-01), absolute skew (MAN-05)."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from harness import core   # noqa: E402


def _ctx(tmp_path):
    c = core.Ctx("t", tmp_path, core.load_bands(), cache=tmp_path / "cache", results_dir=tmp_path / "res")
    c.begin("MISC-03", "TC-MISC-03")
    return c


def test_output_stems_do_not_collide(tmp_path):
    c = _ctx(tmp_path)
    a = c.unique_stem("TC-MISC-03-sim_christian-herita", Path("sim_christian-heritage_1905.pdf"))
    b = c.unique_stem("TC-MISC-03-sim_christian-herita", Path("sim_christian-heritage_1884.pdf"))
    d = c.unique_stem("TC-MISC-03-sim_christian-herita", Path("sim_christian-heritage_1884.pdf"))
    assert a == "TC-MISC-03-sim_christian-herita"
    assert len({a, b, d}) == 3
    c.begin("MISC-03", "TC-MISC-03")      # a new test starts with a clean slate
    assert c.unique_stem("x", None) == "x"


# ---- MAN-01: locate offsets and ties -------------------------------------------------------------
from harness import metrics as M   # noqa: E402


def test_locate_offset_is_into_normalised_text_and_ties_follow_position():
    raw = "Intro\n\n\n(1) Squad leader.\n\n\n(2) Assistant squad leader.\n\n\nNOTE.\n\n\nIf the gun jams, clear it by hand now.\n\n\n(3) Rifleman.\n\n\nLater: Squad leader. again\n\n\n(2) Assistant squad leader.—other item"
    n = M.norm_text(raw)
    loc = M.locate("If the gun jams, clear it", raw, 90.0)
    assert n[loc[0]:loc[0] + 12] == "If the gun j"            # the offset indexes the normalised text
    assert raw[loc[0]:loc[0] + 12] != "If the gun j"           # and drifts in the raw text (one char per blank line)
    first = M.locate("(2) Assistant squad leader.", raw, 90.0, after=0)
    later = M.locate("(2) Assistant squad leader.", raw, 90.0, after=first[0] + 1)
    assert first[0] < later[0]                                   # equal-score windows: `after` walks forward, not by luck
    assert M.locate("(2) Assistant squad leader.", raw, 90.0, near=n.rindex("(2) Assistant"))[0] == later[0]


def test_man01_callout_check_reads_the_normalised_window(tmp_path, monkeypatch):
    from harness.cases import tc_man_01 as T
    text = "\n\n".join(["filler paragraph number %d with some words" % i for i in range(40)]) + "\n\n> **NOTE:** If the machine gun is on mount M32, No. 5 must climb.\n\n(2) No. 6.—Dismounts."
    gt = {"files": [{"filename": "x.pdf", "items": [{"page": 1, "steps": [{"number": "(1)", "text_start": "filler paragraph number 3"}, {"number": "(2)", "text_start": "(2) No. 6.—Dismounts"}],
                                                  "callouts": [{"type": "NOTE", "text_start": "If the machine gun is on mount M32", "page": 1}]}]}]}
    out = tmp_path / "o.md"; out.write_text(text)
    ctx = type("C", (), {})()
    ctx.tag = core.Ctx.tag
    monkeypatch.setattr(T.R, "gt_files", lambda c, k: gt["files"])
    monkeypatch.setattr(T.R, "limit_pages", lambda p, n: p)
    ctx.subset = lambda n, p, strip_text=False: (tmp_path / "s.pdf", {1: 1})
    ctx.cli = lambda *a, **k: type("R", (), {"out": out})()
    ctx.finish = lambda name, val, sec, n=None: (val, sec)
    val, sec = T.run(ctx)
    assert sec["callout_preservation"] == 1.0 and sec["step_order_accuracy"] == 1.0


# ---- MAN-05: absolute page skew -------------------------------------------------------------------
from harness import degscan as G, degrade as D   # noqa: E402
import test_round2 as T2   # noqa: E402


def test_page_skew_is_absolute_and_signed():
    pg = T2._page(150)
    assert abs(G.page_skew(pg)) < 0.1
    for a in (3.0, -3.0, 1.5):
        assert abs(G.page_skew(D.rotate(pg, a)) - a) < 0.15


def test_tilted_original_levelled_by_tool_has_no_residual():
    """An original tilted 1.5 deg: a tool that levels it must read ~0 residual (the old registration-to-original angle read 1.5)."""
    tilted = D.rotate(T2._page(150), 1.5)
    levelled = T2._page(150)
    assert abs(G.page_skew(levelled)) < 0.5 <= abs(G.page_skew(tilted))
    _, rel = G.register(tilted, levelled)
    assert abs(rel) > 1.0      # the old measure: relative to the tilted original it looked skewed
