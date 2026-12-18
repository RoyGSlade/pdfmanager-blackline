"""Synthetic degradation suite (spec section 2). Deterministic: every random draw uses a fixed seed.

Parameters and guardrails from the sheet:
  blur       sigma 0.6, 1.0, 1.5 px      CER delta <= +3 pts at sigma 0.6
  skew       +-1.5, +-3, +-5 deg         deskew recovers to < 0.5 deg residual
  speckle    density 0.5, 1.5, 3.0 %     suppression without erasing punctuation
  bleed      alpha 0.15..0.30 inverted verso   background normalised; text intact
  lowdpi     300 -> 150 -> 100           key identifiers and headings stay searchable
"""
from __future__ import annotations
import hashlib
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

BLUR = [0.6, 1.0, 1.5]
SKEW = [-5.0, -3.0, -1.5, 1.5, 3.0, 5.0]
SPECKLE = [0.005, 0.015, 0.03]
BLEED = [0.15, 0.225, 0.30]
DPIS = [150, 100]   # from the 300 DPI source

GUARD = {
    "blur_cer_delta_max_at_0.6": 0.03,
    "skew_residual_max_deg": 0.5,
    "speckle_punct_recall_delta_max": 0.05,
    "speckle_cer_delta_max": 0.05,
    "bleed_cer_delta_max": 0.03,
    "lowdpi_term_recall_min_ratio": 0.9,
}


def _rng(name: str) -> np.random.Generator:
    return np.random.default_rng(int(hashlib.sha1(name.encode()).hexdigest()[:8], 16))


def blur(img: Image.Image, sigma: float) -> Image.Image:
    return img.convert("L").filter(ImageFilter.GaussianBlur(sigma))


def rotate(img: Image.Image, angle: float) -> Image.Image:
    return img.convert("L").rotate(angle, resample=Image.BICUBIC, expand=False, fillcolor=255)


def speckle(img: Image.Image, density: float, seed_name: str = "speckle") -> Image.Image:
    a = np.asarray(img.convert("L")).copy()
    r = _rng(f"{seed_name}-{density}")
    m = r.random(a.shape)
    a[m < density / 2] = 0
    a[(m >= density / 2) & (m < density)] = 255
    return Image.fromarray(a, "L")


def bleed(img: Image.Image, alpha: float) -> Image.Image:
    """Multiply a ghost of the mirrored, inverted verso into the page."""
    g = img.convert("L")
    verso = g.transpose(Image.FLIP_LEFT_RIGHT)
    ghost = 255 - alpha * (255 - np.asarray(verso, dtype=np.float32))
    out = np.asarray(g, dtype=np.float32) * ghost / 255.0
    return Image.fromarray(np.clip(out, 0, 255).astype(np.uint8), "L")


def downscale_dpi(img: Image.Image, from_dpi: int, to_dpi: int) -> Image.Image:
    f = to_dpi / from_dpi
    return img.convert("L").resize((max(1, int(img.width * f)), max(1, int(img.height * f))), Image.LANCZOS)


def to_pdf(img: Image.Image, path: Path, dpi: int) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    img.convert("L").save(path, "PDF", resolution=float(dpi))
    return path


def make_variants(src: Image.Image, base_name: str, outdir: Path, dpi: int = 300) -> list[dict]:
    """Write clean + every degraded variant as an image-only PDF. Returns [{name,type,param,path}]."""
    v = [("clean", "clean", 0.0, src.convert("L"), dpi)]
    v += [(f"blur{s}", "blur", s, blur(src, s), dpi) for s in BLUR]
    v += [(f"skew{a:+}", "skew", a, rotate(src, a), dpi) for a in SKEW]
    v += [(f"speckle{d}", "speckle", d, speckle(src, d, base_name), dpi) for d in SPECKLE]
    v += [(f"bleed{a}", "bleed", a, bleed(src, a), dpi) for a in BLEED]
    v += [(f"dpi{d}", "lowdpi", float(d), downscale_dpi(src, 300, d), d) for d in DPIS]
    out = []
    for name, typ, param, im, d in v:
        p = to_pdf(im, outdir / f"{base_name}-{name}.pdf", d)
        out.append({"name": name, "type": typ, "param": param, "path": p})
    return out


def punct_recall(ref: str, hyp: str) -> float:
    ref_p = [c for c in ref if c in ".,;:!?'\"-()"]
    if not ref_p:
        return 1.0
    from collections import Counter
    rc, hc = Counter(ref_p), Counter(c for c in hyp if c in ".,;:!?'\"-()")
    return sum(min(rc[c], hc[c]) for c in rc) / len(ref_p)


def evaluate_guardrails(m: dict) -> dict:
    """m: {'cer': {variant_name: cer}, 'punct': {variant: recall}, 'residual_deg': {variant: deg}, 'term_recall': {variant: r}}
    Returns {guardrail_name: True/False/None (None = not measured)}."""
    cer, punct, resid, tr = m.get("cer", {}), m.get("punct", {}), m.get("residual_deg", {}), m.get("term_recall", {})
    res: dict = {}
    c0 = cer.get("clean")
    res["blur_0.6"] = None if c0 is None or "blur0.6" not in cer else cer["blur0.6"] - c0 <= GUARD["blur_cer_delta_max_at_0.6"]
    sk = [v for k, v in resid.items() if k.startswith("skew")]
    res["skew_deskew"] = None if not sk else all(abs(v) < GUARD["skew_residual_max_deg"] for v in sk)
    if c0 is None or not any(k.startswith("speckle") for k in cer):
        res["speckle"] = None
    else:
        p0 = punct.get("clean", 1.0)
        res["speckle"] = all(cer[k] - c0 <= GUARD["speckle_cer_delta_max"] and p0 - punct.get(k, 0.0) <= GUARD["speckle_punct_recall_delta_max"]
                             for k in cer if k.startswith("speckle"))
    res["bleed"] = None if c0 is None or not any(k.startswith("bleed") for k in cer) else all(
        cer[k] - c0 <= GUARD["bleed_cer_delta_max"] for k in cer if k.startswith("bleed"))
    t0 = tr.get("clean")
    res["lowdpi_search"] = None if not t0 or not any(k.startswith("dpi") for k in tr) else all(
        tr[k] >= GUARD["lowdpi_term_recall_min_ratio"] * t0 for k in tr if k.startswith("dpi"))
    return res
