"""Review round 4c, generated data only: MAN-05 registers the output onto the reference with a rigid transform that always includes the rotation
(no 0.15 deg cut-off), so a level output is not charged for a reference page that is itself tilted a fraction of a degree; content loss and an
un-levelled page still score low."""
import sys
from pathlib import Path

import numpy as np
import pytest
from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from harness import core, degscan as G, degrade as D, metrics as M   # noqa: E402
from harness.cases import tc_man_05 as M5   # noqa: E402
from tests import test_round2 as T2   # noqa: E402

CROP, BANDS = T2.CROP, T2.BANDS


def _fine_page(dpi=150) -> Image.Image:
    """Like T2._page but the figure has fine hatching (as a seal does): a half-pixel mismatch shows in SSIM."""
    im = T2._page(dpi)
    d = ImageDraw.Draw(im)
    k = dpi / 72
    x0, y0, x1, y1 = [v * k for v in CROP]
    for i in range(0, int(x1 - x0) - int(30 * k), max(3, int(2.5 * k))):
        d.line([x0 + 15 * k + i, y0 + 60 * k, x0 + 15 * k + i, y1 - 60 * k], fill=60, width=1)
    return im


def _shaded_page(dpi=150) -> Image.Image:
    """A page whose figure is a smooth grey photograph-like disc: a black-and-white conversion destroys it."""
    im = T2._page(dpi)
    k = dpi / 72
    x0, y0, x1, y1 = [int(v * k) for v in CROP]
    yy, xx = np.mgrid[y0:y1, x0:x1]
    r = np.hypot(xx - (x0 + x1) / 2, yy - (y0 + y1) / 2) / ((x1 - x0) / 2.2)
    a = np.asarray(im).copy()
    tex = np.random.default_rng(7).normal(0, 22, r.shape)           # photographic grain: grey tones with texture
    a[y0:y1, x0:x1] = np.clip(60 + 170 * r + tex, 0, 235).astype(np.uint8)
    return Image.fromarray(a, "L")


def _pdf(tmp_path, name, ims):
    return G.write_scan_pdf(ims, tmp_path / name, 150, 95)


def _fig_ssim(ref_pdf, other_pdf, snap=None):
    kw = {} if snap is None else {"snap_deg": snap}
    s, _ = G.page_ssim(ref_pdf, 1, other_pdf, 1, [CROP], **kw)
    return s[0]


def test_level_output_against_a_slightly_tilted_reference_is_registered(tmp_path):
    level = _fine_page()
    ref = _pdf(tmp_path, "ref.pdf", [D.rotate(level, 0.12)])     # the reference page is tilted 0.12 deg
    out = _pdf(tmp_path, "out.pdf", [level])                      # the tool's output is level
    old, new = _fig_ssim(ref, out, snap=0.15), _fig_ssim(ref, out)
    assert old < 0.8                                              # the old cut-off dropped the rotation and charged 0.3 or more
    assert new > 0.9 and new > old + 0.15


def test_registration_still_covers_larger_tilt_and_shift(tmp_path):
    level = _fine_page()
    ref = _pdf(tmp_path, "ref.pdf", [level])
    for ang in (3.0, -1.5, 0.3):
        mov = D.rotate(level, ang).transform(level.size, Image.AFFINE, (1, 0, -5, 0, 1, 3), fillcolor=255)
        assert _fig_ssim(ref, _pdf(tmp_path, f"m{ang}.pdf", [mov])) > 0.85


def test_snap_keeps_a_level_page_unblurred(tmp_path):
    level = _fine_page()
    ref = _pdf(tmp_path, "ref.pdf", [level])
    assert _fig_ssim(ref, _pdf(tmp_path, "same.pdf", [level])) > 0.99


def test_black_and_white_output_still_scores_low_under_the_new_registration(tmp_path):
    shaded = _shaded_page()
    ref = _pdf(tmp_path, "ref.pdf", [D.rotate(shaded, 0.12)])     # tilted reference: the registration has every chance to help
    bw = shaded.point(lambda v: 255 if v > 128 else 0)
    ss = _fig_ssim(ref, _pdf(tmp_path, "bw.pdf", [bw]))
    assert ss < 0.6
    grey = _fig_ssim(ref, _pdf(tmp_path, "grey.pdf", [shaded]))   # the same page left in grey scores well: the drop is the thresholding
    assert grey > 0.9 and ss < grey - 0.25


def test_blurred_output_does_not_gain_from_the_resampling(tmp_path):
    from PIL import ImageFilter
    level = _fine_page()
    ref = _pdf(tmp_path, "ref.pdf", [level])
    blurred = level.filter(ImageFilter.GaussianBlur(2.0))
    assert _fig_ssim(ref, _pdf(tmp_path, "b.pdf", [blurred])) < 0.8


def test_passthrough_of_the_degraded_input_does_not_score_as_a_cleaned_page(tmp_path):
    ctx = T2._ctx(tmp_path, "MAN-05", "TC-MAN-05", T2.identity)
    rec = M5.run(ctx)
    assert rec.did_work is False and rec.score <= 3 and rec.secondary["residual_skew_deg"] > 2.5


def test_residual_skew_cap_binds_for_an_unlevelled_output_even_with_perfect_content(tmp_path):
    """Content is perfect after registration (SSIM would earn a 4 or 5), but the page is still tilted 3 deg: capped at 3."""
    def keeps_tilt(src, out, key):
        ims = [D.rotate(T2._page(), 3.0)] * G.page_count(src)
        G.write_scan_pdf(ims, out, 150, 95)
    rec = M5.run(T2._ctx(tmp_path, "MAN-05", "TC-MAN-05", keeps_tilt))
    uncapped = core.map_score(rec.metric_value, BANDS["MAN-05"])
    assert rec.metric_value >= 0.905 and uncapped >= 4        # registration recovers the content
    assert rec.secondary["residual_skew_deg"] > 2.5
    assert rec.score == 3                                      # the absolute skew cap still binds
