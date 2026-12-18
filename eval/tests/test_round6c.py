"""Review round 6c: text survival. Generated fixtures only (a scan with a hidden OCR text layer; no corpus file).
A "tool" that drops the layer must be capped at 2 through bands.json/apply_caps; a tool that keeps it must not be.
The cap adds a limit for destroyed text; it changes no goal's metric."""
import shutil
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from harness import core, commands as C, textfix as TF, textsurvival as T   # noqa: E402

BANDS = core.load_bands()
REWRITING_GOALS = sorted({C.goal_of(k) for k, c in {**C.COMMANDS, **C.EXTRA}.items() if c.args[0] in core.REWRITE_COMMANDS and C.goal_of(k) != "DEGRADE"})


def drops_text(src: Path, out: Path):
    """Stand-in for a tool that rewrites the page and loses the hidden layer (what clean did): same image, no text."""
    n = T.pdf_pages(src)
    TF.make_text_scan(out, len(n), skew_deg=SKEW[src.name], hidden_text=False)


def keeps_text(src: Path, out: Path):
    """Stand-in for a tool that rewrites the file and keeps everything (pikepdf save)."""
    import pikepdf
    with pikepdf.open(str(src)) as pdf:
        pdf.save(str(out))


SKEW = {}


def _scan(tmp_path, skew):
    p = tmp_path / f"scan-{skew:g}.pdf"
    words = TF.make_text_scan(p, 2, skew)
    SKEW[p.name] = skew
    return p, words


def _record(tmp_path, goal, tool, skew):
    """A record for `goal` whose only run is `tool` on a scan with a hidden text layer, finished through Ctx.finish (the real cap path)."""
    ctx = core.Ctx("t", tmp_path / "corpus", BANDS, gt_dir=tmp_path / "gt", cache=tmp_path / "cache", results_dir=tmp_path / "res")
    ctx.begin(goal, "TC-" + goal)
    src, _ = _scan(tmp_path, skew)
    out = tmp_path / "out.pdf"
    tool(src, out)
    ctx.survival.append(T.survival(src, out))
    ctx.work(True, "stand-in tool ran")
    best = max(BANDS[goal]["thresholds"], key=int)
    value = float(BANDS[goal]["thresholds"][best])    # a metric value that earns a 5
    return ctx.finish(BANDS[goal]["metric"], value, {"n": 50}, n=50)


def test_fixture_has_a_hidden_text_layer_that_pdfium_reads(tmp_path):
    for skew in (0.0, 3.0):
        p, words = _scan(tmp_path, skew)
        got = T.pdf_pages(p)
        assert [len(g) for g in got] == [len(w) for w in words]
        assert got[0][:5] == [T.norm_word(w) for w in words[0][:5]]
        # the page really is an image with the text invisible: no text drawn, the visible content is the scan
        nt = tmp_path / "notext.pdf"
        TF.make_text_scan(nt, 2, skew, hidden_text=False)
        assert sum(map(len, T.pdf_pages(nt))) == 0


@pytest.mark.parametrize("skew", [0.0, 3.0])
def test_a_tool_that_drops_the_hidden_text_is_capped_at_two(tmp_path, skew):
    for goal in ("MAN-05", "RES-06", "NEWS-02"):
        rec = _record(tmp_path, goal, drops_text, skew)
        assert rec.secondary["text_lost_share"] > 0.99 and rec.secondary["text_words_in"] > 100
        assert rec.score == 2, rec.notes
        assert "text_lost_share" in rec.notes and "cap text_lost_share>0.02" in rec.notes   # the reason is recorded


@pytest.mark.parametrize("skew", [0.0, 3.0])
def test_a_tool_that_keeps_the_hidden_text_is_not_capped(tmp_path, skew):
    for goal in ("MAN-05", "RES-06", "NEWS-02"):
        rec = _record(tmp_path, goal, keeps_text, skew)
        assert rec.secondary["text_lost_share"] == 0.0 and rec.secondary["text_words_in"] > 100
        assert rec.score == 5, rec.notes
        assert "cap text_lost_share" not in rec.notes


def test_two_percent_boundary(tmp_path):
    """3 of 154 words lost (1.9 %) is not capped, 4 of 154 (2.6 %) is: the cap is strictly more than 2 %."""
    a = {"metric": "text_lost_share", "op": ">", "value": 0.02, "max_score": 2, "why": "x"}
    band = {"caps": [a]}
    assert core.apply_caps(5, band, {"text_lost_share": 3 / 154})[0] == 5
    assert core.apply_caps(5, band, {"text_lost_share": 4 / 154})[0] == 2
    words = [f"w{i}" for i in range(150)]
    assert T.lost_words([words], [words[3:]])[1] == 3 and T.lost_words([words], [words[3:]])[2][0][0] == 150


def test_words_are_normalised_and_counted_as_a_multiset():
    assert T.norm_words("Harbor, COUNCIL -- 'Ledger'! 1,200 été") == ["harbor", "council", "ledger", "1200", "été"]
    assert T.lost_words([["a", "a", "b"]], [["a", "b"]])[1] == 1          # one of two a's lost
    assert T.lost_words([["a", "b"]], [["b", "a", "c"]])[1] == 0          # extra output words and other order cost nothing


def test_redaction_targets_are_not_counted_as_lost(tmp_path):
    """Words of the targets may disappear; any other lost word is counted."""
    ins = [["ssn", "987654321", "name", "john", "smith", "paid", "ten", "dollars"]]
    assert T.drop_phrases(ins[0], ["987-65-4321", "John Smith"]) == ["ssn", "name", "paid", "ten", "dollars"]
    p, _ = _scan(tmp_path, 0.0)
    pg = T.pdf_pages(p)[0]
    target = " ".join(pg[10:12])
    s_ok = T.lost_words([T.drop_phrases(pg, [target])], [pg[:10] + pg[12:]])
    assert s_ok[1] == 0
    s_bad = T.lost_words([T.drop_phrases(pg, [target])], [pg[:10] + pg[14:]])    # two further words gone
    assert s_bad[1] == 2


def test_survival_on_real_pdfs_skips_changed_regions(tmp_path):
    p, _ = _scan(tmp_path, 0.0)
    out = tmp_path / "o.pdf"
    TF.make_text_scan(out, 2, 0.0, hidden_text=False)
    whole = T.survival(p, out)
    assert whole["lost_share"] > 0.99
    import pypdfium2 as pdfium
    h = pdfium.PdfDocument(str(p))[0].get_size()
    everywhere = {1: [(0, 0, 10000, 10000)], 2: [(0, 0, 10000, 10000)]}
    skipped = T.survival(p, out, regions=everywhere)
    assert skipped["words"] == 0 and skipped["lost"] == 0 and h[0] > 0       # every word is inside a "changed region": nothing is owed


def test_pages_matched_one_to_one_and_folders_use_the_best_count(tmp_path):
    p, _ = _scan(tmp_path, 0.0)
    two = tmp_path / "two"
    two.mkdir()
    keeps_text(p, two / "a.pdf")
    (two / "b.txt").write_text(" ".join(w for pg in T.pdf_pages(p) for w in pg))
    s = T.survival(p, two)
    assert s["lost"] == 0 and s["words"] > 300
    empty = tmp_path / "empty"
    empty.mkdir()
    assert T.survival(p, empty)["lost_share"] == 1.0


def test_every_goal_that_runs_a_page_rewriting_command_carries_the_cap():
    must = {"NEWS-02", "NEWS-06", "BOOK-05", "BOOK-06", "MAN-04", "MAN-05", "MAN-06", "FORM-01", "FORM-02", "FORM-04", "FORM-05",
            "FORM-06", "RES-04", "RES-06", "MISC-04", "MISC-05"}
    assert must <= set(REWRITING_GOALS)
    for g in REWRITING_GOALS + ["NEWS-01"]:    # NEWS-01 runs `clean` as DEGRADE:deskew on its stress variants
        caps = [c for c in BANDS[g]["caps"] if c["metric"] == "text_lost_share"]
        assert len(caps) == 1 and caps[0]["op"] == ">" and caps[0]["value"] == 0.02 and caps[0]["max_score"] == 2, g


def test_hook_measures_a_cli_run(tmp_path, monkeypatch):
    """Ctx.cli measures every run of a page-rewriting command: here a fake npm that drops the text layer, then one that keeps it."""
    import subprocess
    ctx = core.Ctx("t", tmp_path / "corpus", BANDS, gt_dir=tmp_path / "gt", cache=tmp_path / "cache", results_dir=tmp_path / "res")
    ctx.begin("MAN-05", "TC-MAN-05")
    src, _ = _scan(tmp_path, 3.0)
    mode = {"drop": True}

    def fake_run(full, **kw):
        out = Path(full[full.index("--out") + 1])
        (drops_text if mode["drop"] else keeps_text)(Path(full[6]), out)
        return subprocess.CompletedProcess(full, 0, "", "")
    monkeypatch.setattr(core.subprocess, "run", fake_run)
    ctx.cli("MAN-05", src, tag="a")
    assert ctx.survival[-1]["lost_share"] > 0.99
    mode["drop"] = False
    ctx.cli("MAN-05", src, tag="b")
    assert ctx.survival[-1]["lost_share"] == 0.0
    assert len(ctx.survival) == 2


def test_folder_outputs_with_a_picked_file_are_measured_by_their_pdfs(tmp_path):
    """split writes sections as PDFs plus index.json; the case picks index.json, the check still reads the PDFs of the folder."""
    ctx = core.Ctx("t", tmp_path / "corpus", BANDS, gt_dir=tmp_path / "gt", cache=tmp_path / "cache", results_dir=tmp_path / "res")
    ctx.begin("MAN-04", "TC-MAN-04")
    src, _ = _scan(tmp_path, 0.0)
    d = tmp_path / "split.d" / "name"
    d.mkdir(parents=True)
    (d / "index.json").write_text("{}")
    drops_text(src, d / "01-a.pdf")
    ctx._check_survival(src, None, core.CliResult(0, "", "", 0.1, d / "index.json", ["x"], tmp_path / "split.d"), None)
    assert ctx.survival[-1]["lost_share"] > 0.99
    keeps_text(src, d / "01-a.pdf")
    ctx._check_survival(src, None, core.CliResult(0, "", "", 0.1, d / "index.json", ["x"], tmp_path / "split.d"), None)
    assert ctx.survival[-1]["lost_share"] == 0.0
