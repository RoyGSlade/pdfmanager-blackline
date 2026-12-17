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
