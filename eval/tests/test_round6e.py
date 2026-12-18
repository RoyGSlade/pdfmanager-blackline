"""Review round 6e: NEWS-06 states where its text came from (the pipeline's own report) and carries a secondary run with the text
layer stripped. Generated fixtures only; no eval goal is run."""
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from harness import core, textfix as TF, batchcheck as B   # noqa: E402
from harness.cases import tc_news_06   # noqa: E402

BANDS = core.load_bands()
HEAD = "file,status,sha256,bytes,pages,pages_read,pages_ocr,pages_text_layer,pages_timed_out,words,blocks,recovered,outputs,note,pages_replaced"


def write_summary(d: Path, rows, header=HEAD):
    d.mkdir(parents=True, exist_ok=True)
    (d / "summary.csv").write_text(header + "\n" + "\n".join(rows) + "\n")


def test_report_zero_ocr(tmp_path):
    write_summary(tmp_path, ["a.pdf,ok,x,1,10,10,0,10,0,5,5,false,3,kept,0", "b.pdf,ok,y,1,14,14,0,14,0,5,5,false,3,kept,0"])
    r = B.pipeline_text_report(tmp_path)
    assert r["known"] and (r["pages"], r["ocr"], r["text_layer"], r["replaced"]) == (24, 0, 24, 0)
    assert r["sentence"] == "OCR ran on 0 of 24 pages; text is the archive's own layer"


def test_report_mixed_and_replaced(tmp_path):
    write_summary(tmp_path, ["a.pdf,ok,x,1,10,10,4,6,0,5,5,false,3,n,0", "b.pdf,ok,y,1,14,14,14,0,0,5,5,false,3,n,3"])
    r = B.pipeline_text_report(tmp_path)
    assert (r["ocr"], r["text_layer"], r["replaced"]) == (18, 6, 3)
    assert r["sentence"].startswith("OCR ran on 18 of 24 pages; the archive's own layer was used on 6 pages")
    assert "REPLACED on 3 pages" in r["sentence"]


def test_report_is_not_inferred_when_the_pipeline_does_not_say(tmp_path):
    assert B.pipeline_text_report(tmp_path)["known"] is False                      # no summary.csv
    old = "file,status,sha256,bytes,pages,pages_read,pages_ocr,pages_timed_out,words,blocks,recovered,outputs,note"
    write_summary(tmp_path / "old", ["a.pdf,ok,x,1,10,10,10,0,5,5,false,3,n"], header=old)   # older pipeline: no pages_text_layer column
    r = B.pipeline_text_report(tmp_path / "old")
    assert r["known"] is False and "not reported" in r["sentence"]
    write_summary(tmp_path / "nocol", ["a.pdf,ok,x,1,10,10,0,10,0,5,5,false,3,n"], header=HEAD.rsplit(",", 1)[0])
    r = B.pipeline_text_report(tmp_path / "nocol")
    assert r["known"] and r["replaced"] is None and "REPLACED" not in r["sentence"]


def _ctx(tmp_path, monkeypatch, ocr_pages_for_stripped):
    ctx = core.Ctx("t", tmp_path / "corpus", BANDS, gt_dir=tmp_path / "gt", cache=tmp_path / "cache", results_dir=tmp_path / "res")
    ctx.begin("NEWS-06", "TC-NEWS-06")
    srcs = {}
    for i, f in enumerate(tc_news_06.FILES):
        p = tmp_path / f"src{i}.pdf"
        TF.make_text_scan(p, 2, 0.0)
        srcs[f] = p
    monkeypatch.setattr(ctx, "pdf", lambda f: srcs[f])

    def fake_run(full, **kw):
        outdir = Path(full[full.index("--out") + 1])
        indir = Path(full[full.index("pipeline") + 1])
        stripped = "in-stripped" in str(indir)
        rows = []
        for f in sorted(indir.glob("*.pdf")):
            (outdir / f.stem[:30]).mkdir(parents=True, exist_ok=True)
            (outdir / f.stem[:30] / (f.stem[:30] + ".txt")).write_text("x")
            ocr = 2 if stripped else 0
            rows.append(f"{f.name},ok,x,1,2,2,{ocr},{2 - ocr},0,5,5,false,1,n,0")
        write_summary(outdir, rows)
        return subprocess.CompletedProcess(full, 0, "", "")
    monkeypatch.setattr(core.subprocess, "run", fake_run)
    return ctx


def test_secondary_stripped_run_is_reported_and_never_scored(tmp_path, monkeypatch):
    ctx = _ctx(tmp_path, monkeypatch, 2)
    rec = tc_news_06.run(ctx)
    s = rec.secondary
    assert s["ocr_pages"] == 0 and s["text_layer_pages"] == 10 and s["pages_replaced"] == 0
    assert s["stripped_completed"] == 1.0 and s["stripped_ocr_pages"] == 10 and "stripped_s_per_page" in s
    assert "OCR ran on 0 of 10 pages; text is the archive's own layer" in rec.notes
    assert "secondary run, text layer stripped" in rec.notes and "(not scored)" in rec.notes
    # the official numbers are the first run's only: the stripped run is not in the timing, the run list or the survival list
    assert rec.metric_name == "completion_rate" and rec.metric_value == 1.0
    assert len(ctx.runs) == 2 and not any("stripped.d" in str(r) for r in ctx.runs)       # run1 and run2 only
    assert all(r["words"] > 0 for r in ctx.survival)     # survival of the stripped input (0 words, junk pages) was dropped
    assert "text_pages_no_usable_input" not in s


def test_stripped_input_really_has_no_text(tmp_path, monkeypatch):
    ctx = _ctx(tmp_path, monkeypatch, 2)
    B.stripped_run(ctx, "NEWS-06", tc_news_06.FILES)
    from harness.textsurvival import pdf_pages
    for link in (ctx.outdir / "in-stripped").glob("*.pdf"):
        assert sum(map(len, pdf_pages(link))) == 0
