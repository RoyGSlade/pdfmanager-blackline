"""Review round 2 harness changes, tested on generated data only (no corpus, no CLI): degraded inputs, registration,
MAN-05 / RES-06 with stand-in tools, did_work, LOW-N for files-and-pages goals, indicative-only goals."""
import io
import json
import shutil
import sys
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest
from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from harness import core, degscan as G, degrade as D, pdfutil as U   # noqa: E402
from harness.cases import tc_man_05 as M5, tc_res_06 as R6   # noqa: E402
import run as runmod   # noqa: E402

BANDS = core.load_bands()
CROP = [100, 520, 400, 720]


def _page(dpi=150) -> Image.Image:
    """A synthetic scan: text-like lines and a figure (circle, cross, hairlines) inside CROP."""
    w, h = round(612 * dpi / 72), round(792 * dpi / 72)
    im = Image.new("L", (w, h), 255)
    d = ImageDraw.Draw(im)
    k = dpi / 72
    for i in range(30):
        y = (60 + i * 14) * k
        for j in range(9):
            d.rectangle([(72 + j * 55) * k, y, (72 + j * 55 + 40 + (i * 7 + j * 13) % 10) * k, y + 5 * k], fill=40)
    x0, y0, x1, y1 = [v * k for v in CROP]
    d.ellipse([x0 + 20 * k, y0 + 20 * k, x1 - 20 * k, y1 - 20 * k], outline=0, width=max(2, round(1.5 * k)))
    d.line([x0 + 20 * k, y0 + 20 * k, x1 - 20 * k, y1 - 20 * k], fill=0, width=2)
    d.line([x0 + 20 * k, y1 - 20 * k, x1 - 20 * k, y0 + 20 * k], fill=0, width=1)
    return im


def _make_original(tmp_path) -> Path:
    return G.write_scan_pdf([_page(), _page()], tmp_path / "orig.pdf", 150, 95)


def _ctx(tmp_path, goal, tc, tool):
    ctx = core.Ctx("t", tmp_path / "corpus", BANDS, gt_dir=tmp_path / "gt", cache=tmp_path / "cache", results_dir=tmp_path / "res")
    ctx.begin(goal, tc)
    orig = _make_original(tmp_path)
    data = {"kind": "figures", "files": [{"filename": "fake.pdf", "items": [{"id": "f1", "page": 1, "crop": CROP, "caption": ""},
                                                                          {"id": "f2", "page": 2, "crop": CROP, "caption": ""}]}]}
    ctx.gt = lambda *a, **k: data
    ctx.subset = lambda name, pages, strip_text=False: (orig, {1: 1, 2: 2})
    counter = {"n": 0}

    def cli(key, input=None, out_name=None, pages=None, timeout=None, check=True, passthrough=False, **fmt):
        counter["n"] += 1
        out = ctx.outdir / f"out{counter['n']}.pdf"
        tool(Path(input), out, key)
        res = core.CliResult(0, "", "", 0.1, out, ["fake"])
        if not passthrough:
            ctx.runs.append(ctx._work_of(input, res))
        return res
    ctx.cli = cli
    return ctx


def identity(src, out, key):
    shutil.copy(src, out)


def deskewing(src, out, key):
    """Stand-in for a perfect deskewer: rotate each page back by the angle the harness applied (when the input is skewed)."""
    n = G.page_count(src)
    ims = []
    for p in range(1, n + 1):
        im = U.render(src, p, 150).convert("L")
        if "skew" in src.name:
            im = D.rotate(im, -G.SKEW_ANGLES[(p - 1) % 2])
        ims.append(im)
    G.write_scan_pdf(ims, out, 150, 95)


def recompress(src, out, key):
    """Stand-in compressor: render at 150 DPI, JPEG quality 50."""
    ims = [U.render(src, p, 150).convert("L") for p in range(1, G.page_count(src) + 1)]
    G.write_scan_pdf(ims, out, 150, 50)


# ------------------------------------------------------------------ degraded inputs and registration
def test_degraded_scan_is_deterministic_and_skews(tmp_path):
    orig = _make_original(tmp_path)
    a = G.degraded_scan(tmp_path / "c1", orig, recipe="skew3-speckle", dpi=150, quality=90, skew=True, speckle=True)
    b = G.degraded_scan(tmp_path / "c2", orig, recipe="skew3-speckle", dpi=150, quality=90, skew=True, speckle=True)
    assert a.read_bytes() == b.read_bytes() and "degraded" in str(a)
    assert G.page_count(a) == 2
    sk = [M.estimate_skew_deg(U.render(a, p, 100)) for p in (1, 2)] if (M := __import__("harness.metrics", fromlist=["x"])) else []
    assert sk[0] * sk[1] < 0 and all(2.0 < abs(x) < 4.0 for x in sk)   # alternating +-3 degrees


def test_registration_recovers_rotation_and_shift():
    ref = _page()
    for ang in (3.0, -3.0, 1.0):
        mov = D.rotate(ref, ang).transform(ref.size, Image.AFFINE, (1, 0, -6, 0, 1, 4), fillcolor=255)
        warp, got = G.register(ref, mov)
        assert abs(abs(got) - abs(ang)) < 0.15
        al = G.apply_registration(mov, warp, ref.size)
        from harness import metrics as M
        assert M.ssim_images(G.crop_px(ref, CROP, 150), G.crop_px(al, CROP, 150)) > 0.8


def test_page_ssim_identity_and_damage(tmp_path):
    orig = _make_original(tmp_path)
    s, ang = G.page_ssim(orig, 1, orig, 1, [CROP])
    assert s[0] > 0.99 and abs(ang) < 0.05
    blank = G.write_scan_pdf([Image.new("L", _page().size, 0)] * 2, tmp_path / "blank.pdf", 150, 90)
    s2, _ = G.page_ssim(orig, 1, blank, 1, [CROP])
    assert s2[0] < 0.6


def test_vector_fixture_untouched_checks(tmp_path):
    v = G.vector_fixture(tmp_path / "v.pdf")
    c = tmp_path / "copy.pdf"
    shutil.copy(v, c)
    assert G.content_streams_equal(v, c) and G.same_render(v, c) >= 0.999
    other = G.write_scan_pdf([_page()], tmp_path / "o.pdf", 150, 90)
    assert not G.same_render(v, other) >= 0.999


# ------------------------------------------------------------------ MAN-05
def test_man05_unchanged_output_no_longer_scores_five(tmp_path):
    ctx = _ctx(tmp_path, "MAN-05", "TC-MAN-05", identity)
    rec = M5.run(ctx)
    assert rec.did_work is False and rec.score <= 3
    assert rec.secondary["residual_skew_deg"] > 2.5 and rec.secondary["vector_untouched"] == 1
    assert rec.metric_value < 1.0
    assert any("residual_skew_deg" in n or "cap" in n for n in rec.notes.split("; "))


def test_man05_real_deskew_is_rewarded(tmp_path):
    ctx = _ctx(tmp_path, "MAN-05", "TC-MAN-05", deskewing)
    rec = M5.run(ctx)
    base = _ctx(tmp_path, "MAN-05", "TC-MAN-05", identity)
    worse = M5.run(base)
    assert rec.secondary["residual_skew_deg"] < 0.5 and rec.did_work is True
    assert not any(n.startswith("cap residual_skew_deg") for n in rec.notes.split("; "))
    assert worse.score <= 3 and worse.secondary["residual_skew_deg"] > 2.5
    assert rec.metric_value >= worse.metric_value - 0.05   # a tool that only straightens the page loses little against the registered do-nothing baseline


# ------------------------------------------------------------------ RES-06
def test_res06_identity_fails_size_target(tmp_path):
    ctx = _ctx(tmp_path, "RES-06", "TC-RES-06", identity)
    rec = R6.run(ctx)
    assert rec.did_work is False and rec.score <= 3 and rec.secondary["size_ratio"] > 0.8


def test_res06_compression_must_reach_ratio_and_keep_figures(tmp_path):
    ctx = _ctx(tmp_path, "RES-06", "TC-RES-06", recompress)
    rec = R6.run(ctx)
    assert rec.secondary["size_ratio"] <= 0.8 and rec.did_work is True
    assert rec.metric_value > 0.8 and rec.secondary["clipped_borders"] == 0


def test_bands_keep_sheet_anchors_and_add_caps():
    for g in ("MAN-05", "RES-06"):
        b = BANDS[g]
        assert b["thresholds"]["5"] == 0.96 and b["thresholds"]["3"] == 0.85
    assert any(c["metric"] == "residual_skew_deg" and c["max_score"] == 3 for c in BANDS["MAN-05"]["caps"])
    assert any(c["metric"] == "size_ratio" and c["value"] == 0.8 for c in BANDS["RES-06"]["caps"])


# ------------------------------------------------------------------ did_work (generic)
def _gctx(tmp_path, goal="NEWS-02", tc="TC-NEWS-02"):
    ctx = core.Ctx("t", tmp_path / "corpus", BANDS, gt_dir=tmp_path / "gt", cache=tmp_path / "cache", results_dir=tmp_path / "res")
    ctx.begin(goal, tc)
    return ctx


def test_did_work_identical_output_is_false(tmp_path):
    ctx = _gctx(tmp_path, "FORM-05", "TC-FORM-05")
    src = _make_original(tmp_path)
    out = ctx.outdir / "o.pdf"
    shutil.copy(src, out)
    ctx.runs.append(ctx._work_of(src, core.CliResult(0, "", "", 0.1, out, [])))
    rec = ctx.finish("ssim", 1.0, {}, n=30)
    assert rec.did_work is False and "identical" in rec.did_work_detail and "did_work=false" in rec.notes
    assert runmod.did_work_flags([rec]) == [rec]


def test_did_work_changed_output_is_true_and_passthrough_runs_are_exempt(tmp_path):
    ctx = _gctx(tmp_path, "FORM-05", "TC-FORM-05")
    src = _make_original(tmp_path)
    out = ctx.outdir / "o.pdf"
    G.write_scan_pdf([_page()], out, 150, 60)
    ctx.runs.append(ctx._work_of(src, core.CliResult(0, "", "", 0.1, out, [])))
    rec = ctx.finish("ssim", 1.0, {}, n=30)
    assert rec.did_work is True and runmod.did_work_flags([rec]) == []


def test_did_work_searchable_needs_a_text_layer(tmp_path):
    ctx = _gctx(tmp_path, "NEWS-02", "TC-NEWS-02")
    src = _make_original(tmp_path)
    out = ctx.outdir / "o.pdf"
    G.write_scan_pdf([_page()], out, 150, 60)   # different bytes, but no text layer: not a searchable PDF
    ctx.runs.append(ctx._work_of(src, core.CliResult(0, "", "", 0.1, out, [])))
    rec = ctx.finish("phrase_hit_rate", 0.99, {}, n=30)
    assert rec.did_work is False and "no text layer" in rec.did_work_detail


def test_did_work_folder_outputs_and_empty_outputs(tmp_path):
    ctx = _gctx(tmp_path, "MISC-05", "TC-MISC-05")
    d = ctx.outdir / "run1.d"
    d.mkdir()
    ctx.runs.append(ctx._work_of(None, core.CliResult(0, "", "", 0.1, d, [])))
    assert ctx.finish("manifest_accuracy", 1.0, {}, n=30).did_work is False   # empty folder
    ctx = _gctx(tmp_path, "MISC-05", "TC-MISC-05")
    (ctx.outdir / "run1.d").mkdir()
    (ctx.outdir / "run1.d" / "manifest.csv").write_text("a,b\n")
    ctx.runs.append(ctx._work_of(None, core.CliResult(0, "", "", 0.1, ctx.outdir / "run1.d", [])))
    assert ctx.finish("manifest_accuracy", 1.0, {}, n=30).did_work is True


# ------------------------------------------------------------------ LOW-N for files-and-pages goals, indicative-only goals
def test_files_and_pages_goal_drops_low_n_only_when_every_sample_file_used(tmp_path):
    ctx = _gctx(tmp_path, "FORM-05", "TC-FORM-05")
    for f in ("irs_f941.pdf", "irs_f8949.pdf"):
        ctx.files_used.add(f)
    ctx.cli_pages = 5
    rec = ctx.finish("ssim", 0.99, {}, n=7)
    assert rec.low_n and rec.files_used == "2/3" and rec.notes.startswith("n=2/3 files, 5 pages; LOW-N")
    ctx = _gctx(tmp_path, "FORM-05", "TC-FORM-05")
    ctx.files_used.update(("irs_f941.pdf", "irs_f8949.pdf", "irs_f4506t.pdf"))
    ctx.cli_pages = 9
    rec = ctx.finish("ssim", 0.99, {}, n=7)
    assert not rec.low_n and rec.notes.startswith("n=3/3 files, 9 pages") and "LOW-N" not in rec.notes
    assert runmod.n_label(rec) == "n=3/3 files, 9 pages"


def test_indicative_only_goals(tmp_path):
    for goal in ("BOOK-04", "BOOK-06", "RES-05"):
        ctx = _gctx(tmp_path, goal, "TC-" + goal)
        rec = ctx.finish("m", 0.5, {}, n=13)
        assert rec.indicative_only and "indicative only" in rec.notes
    assert not _gctx(tmp_path, "NEWS-01", "TC-NEWS-01").finish("cer", 0.04, {}, n=7).indicative_only


def test_rollup_prints_files_pages_and_did_work(tmp_path, capsys):
    rub = json.loads((Path(__file__).resolve().parents[1] / "rubric.json").read_text())
    rec = core.Record("t", "MAN-05", "TC-MAN-05", 5, "Passed", "figure_ssim", 1.0, n=5, low_n=True, did_work=False,
                      did_work_detail="identical", files_used="1/2", pages_used=4)
    rows, _, _ = runmod.rollup([rec], rub["goals"])
    man = next(r for r in rows if "MAN-05(n=1/2 files, 4 pages)" in r["low_n"])
    assert man


# ------------------------------------------------------------------ BOOK-02: soft hyphen left with a displaced second half
def test_book02_counts_unjoined_soft_hyphen_even_when_next_fragment_is_displaced():
    from harness.cases import tc_book_02 as B2
    item = {"hyphen_type": "soft", "joined": "disproves", "fragment": "dis-", "next_fragment": "proves"}
    good, un = B2.site_results([item], "an unconscious proves this. All history dis-No one is more desirous")
    assert good == [0.0] and un == 1
    good, un = B2.site_results([item], "All history disproves this. No one is more desirous")
    assert good == [1.0] and un == 0


# ------------------------------------------------------------------ coordinator defects: BOOK-05 probes, RES-03 normalisation
def test_book05_probes_come_from_page_images_not_the_text_layer():
    from harness.cases import tc_book_05 as B5
    for name in B5.FILES:
        words = B5.PROBES["files"][name]["words"]
        assert words and all(len(w) >= 6 and w == w.lower() for w in words)


def test_res03_raw_comparison_matches_unicode_tokens_but_not_flattened_ones():
    from harness.cases import tc_res_03 as R3
    tok = "y = [y1, y2]ᵀ and 0.008 m³/s"
    assert tok in R3._ws("y =  [y1, y2]ᵀ\nand 0.008 m³/s")
    assert tok not in R3._ws("y = [y1, y2]T and 0.008 m3/s")


# ------------------------------------------------------------------ coordinator defect: greedy row matching in match_table
def test_match_table_assigns_rows_one_to_one_not_greedily():
    from harness import recipes as RC
    gt = [["Chapter 1", "5"], ["Chapter 2", "9"]]
    t = SimpleNamespace(rows=[["Chapter 2", "9"]])
    ok, total, rows_ok, rows_total, _ = RC.match_table(gt, [t])
    assert (ok, total, rows_ok) == (2, 4, 1)      # the single extracted row goes to the GT row it actually equals
    # an extracted row is never matched twice
    t2 = SimpleNamespace(rows=[["Chapter 1", "5"]])
    ok2, *_ = RC.match_table([["Chapter 1", "5"], ["Chapter 1", "5"]], [t2])
    assert ok2 == 2


def test_match_table_per_cell_rule_unchanged():
    from harness import recipes as RC
    t = SimpleNamespace(rows=[["Introdvction", "5"], ["Chapter 2", "9"]])
    ok, total, rows_ok, _, _ = RC.match_table([["Introduction", "5"], ["Chapter 2", "9"]], [t])
    assert ok == 3 and total == 4 and rows_ok == 1      # a garbled label is still a wrong cell


def test_man01_subset_includes_every_page_an_item_spans():
    from harness.cases import tc_man_01 as M1
    items = [{"page": 8, "steps": [], "callouts": []}, {"page": 27, "steps": [], "callouts": [{"page": 28, "type": "NOTE", "text_start": "x"}]}]
    assert M1.item_pages(items) == [8, 9, 27, 28]


def test_book03_unbroken_folds_typography_and_tries_every_occurrence():
    from harness.cases import tc_book_03 as B3
    sent = 'He said "wait for me" — and then he left the house at once, quietly.'
    assert B3.unbroken(sent, 'He said “wait for me” - and then he left the house at once, quietly.')
    # the opening words appear first in a caption, then intact in the verse
    text = "He said wait for me\n\nCAPTION He said wait for me\n\nFrame\n\nHe said wait for me and then he left the house at once, quietly."
    assert B3.unbroken("He said wait for me and then he left the house at once, quietly.", text)
    # still strict: a blank line or a page number inside the sentence breaks it
    assert not B3.unbroken("He said wait for me and then he left the house at once, quietly.",
                           "He said wait for me and then\n\nhe left the house at once, quietly.")
    assert not B3.unbroken("He said wait for me and then he left the house at once, quietly.",
                           "He said wait for me and\n12\nthen he left the house at once, quietly.")


def test_book03_noise_stanza_number_is_not_found_inside_a_date():
    from harness.cases import tc_book_03 as B3
    text = "Mother, Home.\n\nMOTHER! Name that ever brings\n\nNorfolk, Va., Mar. 1, 1880.\n—Copyright, 1880, by J. H. Dawson.\n"
    for n in "1234":
        assert not B3.leaked(n, text)                       # old substring test: "1" matched 1880 and could never pass
    assert B3.leaked("1", "Mother\n1\nMOTHER! Name")        # stanza number on its own line
    assert B3.leaked("2", "end of stanza\n2 HOME! What glowing visions rise!\nChildhood")   # number opening the line before a word
    assert not B3.leaked("2", "Childhood, 2 days later\nHome")      # inside running text is not a stanza number
    assert B3.leaked("PAGE", "x\nPAGE\ny") and not B3.leaked("PAGE", "see PAGES here")      # other items: whole-text match on word edges
    assert B3.leaked("5983", "pencil 5983 L") and not B3.leaked("5983", "15983")


def test_book03_unbroken_treats_a_dash_as_a_word_gap_not_content():
    from harness.cases import tc_book_03 as B3
    book = "I can't forget—— Just at this point another form appears,—"
    assert B3.unbroken(book, "I can't forget Just at this point another form appears,")    # the dash was not read
    assert B3.unbroken(book, "I can't forget—Just at this point another form appears,—")
    # a break next to the dash still counts as a break
    assert not B3.unbroken(book, "I can't forget—\n\nJust at this point another form appears,")
    assert not B3.unbroken(book, "I can't forget—\n12\nJust at this point another form appears,")


def test_book01_a_chapter_title_kept_on_its_first_page_is_not_a_leftover_header():
    from harness.cases import tc_book_01 as B1
    it = {"pattern": "POISE, POSITION and GESTURE DEFINED", "pages": [17, 19], "keep_pages": [16]}
    title = "# CHAPTER I\n\nPOISE, POSITION and GESTURE DEFINED\n\nbody text\n"
    assert B1.leftover(it, title, {16, 17, 19}) == 0                                          # the kept chapter title only
    assert B1.leftover(it, title + "POISE, POSITION and GESTURE DEFINED\n", {16, 17, 19}) == 1   # plus a real leftover header
    assert B1.leftover(it, title, {17, 19}) == 1                                              # page 16 not in the subset: no allowance
    assert B1.leftover({"pattern": it["pattern"], "pages": [17]}, title, {16, 17}) == 1       # no keep_pages: unchanged behaviour
