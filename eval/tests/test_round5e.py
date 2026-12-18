"""Review round 5e (generated data only): corpus-derived hints, auto mode, official mode per goal."""
import re
import subprocess
import sys
import types
from pathlib import Path

import pytest

EVAL = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(EVAL))
sys.path.insert(0, str(EVAL / "harness"))
from harness import commands as cm, core   # noqa: E402
import run as runmod                        # noqa: E402

TOOLS_TS = EVAL.parent / "src/components/tools/runners/tools.ts"
HINT_FLAGS = {"--kind", "--force"}


def test_strip_removes_flag_and_its_value_only():
    a = ["reflow", "{input}", "--kind", "newspaper", "--format", "md", "--out", "{out}"]
    assert cm.strip_hints("NEWS-03", a) == ["reflow", "{input}", "--format", "md", "--out", "{out}"]
    assert cm.strip_hints("RES-06", ["clean", "{input}", "--out", "{out}", "--force"]) == ["clean", "{input}", "--out", "{out}"]
    assert cm.strip_hints("NEWS-01", a) == a      # a command with no hints is left alone


def test_every_hint_flag_in_the_table_is_listed_as_a_hint():
    """A new --kind or --force added to commands.py without a HINTS entry must fail here."""
    for key, cmd in {**cm.COMMANDS, **cm.EXTRA}.items():
        found = {a for a in cmd.args if a in HINT_FLAGS}
        listed = {h.flag for h in cm.hints_for(key)}
        assert found == listed, f"{key}: flags {found} vs HINTS {listed}"


def test_official_mode_rule():
    assert cm.official_mode("NEWS-01") is None
    for g in ("NEWS-03", "NEWS-04", "BOOK-01", "BOOK-02", "BOOK-03", "MAN-01", "RES-02", "RES-06"):
        assert cm.official_mode(g) == "auto"           # round 6 ruling
    h = cm.Hint("--x", 1, True, "ctl")
    cm.HINTS["ZZ-01"] = (h,)
    assert cm.official_mode("ZZ-01") == "auto"         # round 6 ruling: auto is official even when the UI offers every hint
    old, cm.AUTO_ALWAYS_OFFICIAL = cm.AUTO_ALWAYS_OFFICIAL, False
    try:
        assert cm.official_mode("ZZ-01") == "hinted"   # all offered in the UI
        cm.HINTS["ZZ-01"] = (h, cm.Hint("--y", 0, False, "none"))
        assert cm.official_mode("ZZ-01") == "auto"     # one hint the UI does not offer is enough
    finally:
        del cm.HINTS["ZZ-01"]
        cm.AUTO_ALWAYS_OFFICIAL = old


def test_ui_claims_match_the_react_source():
    src = TOOLS_TS.read_text()
    # Round 6: the UI offers both choices; the claims in HINTS must say so, quoting the real controls.
    kind_src = (EVAL.parent / "src/components/tools/runners/kind.ts").read_text()
    more_src = (EVAL.parent / "src/components/tools/runners/more.ts").read_text()
    assert "id: 'kind'" in kind_src and "KIND_OPTION" in src
    assert re.search(r"id: 'clean'[\s\S]{0,400}?id: 'force'", more_src)
    assert all(h.ui_offered for hs in cm.HINTS.values() for h in hs)
    assert all(h.ui_evidence for hs in cm.HINTS.values() for h in hs)


def _stub_run(monkeypatch, argv_log):
    def fake(full, **kw):
        argv_log.append(full)
        out = Path(full[full.index("--out") + 1]) if "--out" in full else None
        if out is not None:
            out.write_text("x")
        return types.SimpleNamespace(returncode=0, stdout="", stderr="")
    monkeypatch.setattr(subprocess, "run", fake)


def _ctx(tmp_path):
    return core.Ctx("t", tmp_path, core.load_bands(), cache=tmp_path / "cache", results_dir=tmp_path / "res")


def _module(goal, record_out):
    def run(ctx):
        inp = ctx.results_dir / "in.pdf"
        inp.parent.mkdir(parents=True, exist_ok=True)
        inp.write_text("in")
        ctx.cli(goal, inp, tag="a")
        return core.Record("t", goal, "TC-" + goal, 4, "Passed", metric_name="m", metric_value=0.5)
    return types.SimpleNamespace(GOAL=goal, TC="TC-" + goal, run=run)


def test_auto_run_drops_hints_and_hinted_keeps_them(tmp_path, monkeypatch):
    log = []
    _stub_run(monkeypatch, log)
    ctx = _ctx(tmp_path)
    m = _module("NEWS-03", None)
    r_auto = core.run_case(ctx, m)                    # official for NEWS-03 = auto
    r_hint = core.run_case(ctx, m, "hinted")
    assert r_auto.hint_mode == "auto" and r_auto.hint_official
    assert r_hint.hint_mode == "hinted" and not r_hint.hint_official
    assert "--kind" not in log[0] and "--kind" in log[1] and "newspaper" in log[1]
    assert ctx.hints_on is True and ctx.out_suffix == ""     # state restored after each case


def test_goal_without_hints_is_unaffected(tmp_path, monkeypatch):
    log = []
    _stub_run(monkeypatch, log)
    ctx = _ctx(tmp_path)
    r = core.run_case(ctx, _module("NEWS-01", None), "auto")      # a forced mode is ignored when the goal has no hints
    assert r.hint_mode == "" and r.hint_official
    assert "--format" in log[0]


def test_run_with_modes_attaches_other_mode_as_secondary(tmp_path, monkeypatch):
    log = []
    _stub_run(monkeypatch, log)
    ctx = _ctx(tmp_path)
    rec = runmod.run_with_modes(ctx, _module("RES-06", None), "official")
    assert rec.hint_mode == "auto" and rec.secondary["other_mode"] == "hinted"
    assert rec.secondary["other_mode_score"] == 4 and rec.secondary["other_mode_metric"] == "m"
    assert "--force" not in log[0] and "--force" in log[1]
    rec2 = runmod.run_with_modes(ctx, _module("RES-06", None), "on")       # forced: no second run, not official
    assert rec2.hint_mode == "hinted" and not rec2.hint_official and "other_mode" not in rec2.secondary
    rec3 = runmod.run_with_modes(ctx, _module("RES-06", None), "official", other=False)
    assert "other_mode" not in rec3.secondary and rec3.hint_official


def test_rollup_uses_the_official_record(tmp_path, monkeypatch):
    log = []
    _stub_run(monkeypatch, log)
    ctx = _ctx(tmp_path)
    scores = {"auto": 2, "hinted": 5}
    def run(ctx_):
        inp = ctx_.results_dir / "in.pdf"; inp.parent.mkdir(parents=True, exist_ok=True); inp.write_text("in")
        ctx_.cli("MAN-01", inp, tag="a")
        return core.Record("t", "MAN-01", "TC-MAN-01", scores["auto" if not ctx_.hints_on else "hinted"], "Passed", metric_name="m", metric_value=0.1)
    rec = runmod.run_with_modes(ctx, types.SimpleNamespace(GOAL="MAN-01", TC="TC-MAN-01", run=run), "official")
    assert rec.score == 2 and rec.secondary["other_mode_score"] == 5
