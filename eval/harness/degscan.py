"""Real-work inputs for the clean/optimise goals (MAN-05, RES-06): deterministic degraded scans built from
the clean originals, plus registration of a tool's output back onto the clean original.

Review round 2: an output identical to the input measures nothing, so the tool is fed a skewed, speckled
(or bloated) copy and its output is compared with the CLEAN ORIGINAL after registration.
Everything is cached under eval/.cache/degraded (gitignored) and keyed by the source file, pages and recipe.
"""
from __future__ import annotations
import time
import hashlib
from pathlib import Path

import numpy as np
from PIL import Image

from . import degrade as D, pdfutil as U

SKEW_ANGLES = (3.0, -3.0)          # +-3 degrees, alternating by page
SPECKLE_DENSITY = 0.005            # "light speckle" (lowest density of the spec suite)
RECIPE_VERSION = "dg1"


def page_count(path: Path) -> int:
    import pypdfium2 as pdfium
    pdf = pdfium.PdfDocument(str(path))
    try:
        return len(pdf)
    finally:
        pdf.close()


def write_scan_pdf(images: list[Image.Image], path: Path, dpi: int, quality: int) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    ims = [i.convert("L") for i in images]
    # Fixed dates: Pillow otherwise stamps the current time, so the same input gave different bytes.
    fixed = time.gmtime(946684800)  # 2000-01-01T00:00:00Z
    ims[0].save(path, "PDF", resolution=float(dpi), quality=quality, save_all=True, append_images=ims[1:],
                creationDate=fixed, modDate=fixed)
    return path


def degraded_scan(cache: Path, src: Path, *, recipe: str, dpi: int, quality: int, skew: bool, speckle: bool) -> Path:
    """Image-only copy of every page of `src` (a small subset PDF): rendered at `dpi`, optionally rotated
    by +-3 degrees (alternating per page) and sprinkled with 0.5 % salt-and-pepper, saved as a gray JPEG PDF.
    Deterministic: fixed angles and a seed derived from the file name."""
    key = hashlib.sha1(f"{RECIPE_VERSION}|{recipe}|{src.name}|{src.stat().st_size}|{dpi}|{quality}|{skew}|{speckle}".encode()).hexdigest()[:12]
    dst = cache / "degraded" / f"{src.stem[:40]}-{recipe}-{key}.pdf"
    if dst.exists():
        return dst
    ims = []
    for p in range(1, page_count(src) + 1):
        w, h = U.page_size(src, p)
        im = U.render(src, p, dpi).convert("L")
        im = im.resize((round(w * dpi / 72), round(h * dpi / 72)))
        if skew:
            im = D.rotate(im, SKEW_ANGLES[(p - 1) % len(SKEW_ANGLES)])
        if speckle:
            im = D.speckle(im, SPECKLE_DENSITY, f"{src.stem}-p{p}")
        ims.append(im)
    tmp = dst.with_suffix(".tmp")
    write_scan_pdf(ims, tmp, dpi, quality)
    tmp.rename(dst)
    return dst


# ------------------------------------------------------------------ registration
def _prep(im: Image.Image, scale: float) -> np.ndarray:
    import cv2
    g = np.asarray(im.convert("L"), dtype=np.float32)
    if scale != 1.0:
        g = cv2.resize(g, (max(8, int(g.shape[1] * scale)), max(8, int(g.shape[0] * scale))), interpolation=cv2.INTER_AREA)
    g = 255.0 - g
    return cv2.GaussianBlur(g, (0, 0), 3.0) / 255.0


def register(ref: Image.Image, mov: Image.Image) -> tuple[np.ndarray, float]:
    """Euclidean (rotation + shift) registration of `mov` onto `ref` (same pixel size), coarse to fine ECC.
    Returns (2x3 warp at full resolution mapping ref coordinates into mov, rotation in degrees).
    The rotation is the skew of `mov` relative to `ref`; with `ref` the level original it is the residual skew."""
    import cv2
    if mov.size != ref.size:
        mov = mov.resize(ref.size)
    warp = np.eye(2, 3, dtype=np.float32)
    crit = (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 200, 1e-6)
    for scale in (0.125, 0.25, 0.5):
        a, b = _prep(ref, scale), _prep(mov, scale)
        if scale != 0.125:
            warp[:, 2] *= 2.0
        try:
            _, warp = cv2.findTransformECC(a, b, warp, cv2.MOTION_EUCLIDEAN, crit, None, 5)
        except cv2.error:
            break
    warp[:, 2] *= 2.0   # 0.5 scale -> full resolution
    ang = float(np.degrees(np.arctan2(warp[1, 0], warp[0, 0])))
    return warp, ang


SNAP_DEG = 0.02   # review round 4c: below this angle only a whole-pixel shift is applied (0.02 deg is under 0.3 px across a 750 px crop)


def apply_registration(mov: Image.Image, warp: np.ndarray, size, snap_deg: float = SNAP_DEG) -> Image.Image:
    """Warp `mov` by the rigid registration (rotation + shift). Review round 4c: the rotation is ALWAYS applied unless it is under `snap_deg`.
    The earlier cut-off of 0.15 deg threw away the rotation of a level output against a reference page that is itself tilted 0.05 to 0.15 deg
    (two seal / small-print pages of the corpus), which cost about 0.3 SSIM per such page for nothing the tool did."""
    import cv2
    g = np.asarray(mov.convert("L").resize(size))
    ang = abs(float(np.degrees(np.arctan2(warp[1, 0], warp[0, 0]))))
    if ang < snap_deg:
        # already aligned: only a whole-pixel shift, so a tool that did its job is not blurred by the registration itself
        warp = np.array([[1, 0, round(float(warp[0, 2]))], [0, 1, round(float(warp[1, 2]))]], dtype=np.float32)
        flag = cv2.INTER_NEAREST
    else:
        flag = cv2.INTER_CUBIC
    out = cv2.warpAffine(g, warp, size, flags=flag + cv2.WARP_INVERSE_MAP, borderMode=cv2.BORDER_CONSTANT, borderValue=255)
    return Image.fromarray(out, "L")


def crop_px(im: Image.Image, box_pts, dpi: int) -> Image.Image:
    k = dpi / 72
    x0, y0, x1, y1 = [int(round(v * k)) for v in box_pts]
    return im.crop((max(0, x0), max(0, y0), min(im.width, x1), min(im.height, y1)))


def page_ssim(ref_pdf: Path, ref_page: int, other_pdf: Path, other_page: int, boxes, dpi: int = 150, snap_deg: float = SNAP_DEG):
    """Register the page of `other_pdf` onto the page of `ref_pdf`, then SSIM each box (PDF points).
    Returns ([ssim per box], residual_deg)."""
    from . import metrics as M
    ref = U.render(ref_pdf, ref_page, dpi).convert("L")
    mov = U.render(other_pdf, other_page, dpi).convert("L")
    warp, ang = register(ref, mov)
    aligned = apply_registration(mov, warp, ref.size, snap_deg)
    return [M.ssim_images(crop_px(ref, b, dpi), crop_px(aligned, b, dpi)) for b in boxes], ang


# ------------------------------------------------------------------ vector fixture (secondary pass-through check)
def vector_fixture(path: Path) -> Path:
    """A one-page born-digital PDF (text, lines, a circle and a filled box, no image): `clean` must leave it untouched."""
    import pikepdf
    path.parent.mkdir(parents=True, exist_ok=True)
    pdf = pikepdf.new()
    pdf.add_blank_page(page_size=(612, 792))
    pg = pdf.pages[0]
    font = pdf.make_indirect(pikepdf.Dictionary(Type=pikepdf.Name.Font, Subtype=pikepdf.Name.Type1, BaseFont=pikepdf.Name.Helvetica))
    pg.Resources = pikepdf.Dictionary(Font=pikepdf.Dictionary(F1=font))
    ops = ("0.5 w 72 700 m 540 700 l S 72 650 200 30 re S 0.8 g 300 600 100 60 re f 0 g "
           "320 500 m 340 540 380 540 400 500 c 440 460 360 440 320 500 c S "
           "BT /F1 14 Tf 76 660 Td (Vector figure: fine hairlines and text) Tj ET "
           "0.25 w 72 400 m 540 380 l S 72 380 m 540 400 l S")
    pg.Contents = pdf.make_stream(ops.encode())
    pdf.save(str(path), deterministic_id=True)
    return path


def same_render(a: Path, b: Path, dpi: int = 150) -> float:
    """SSIM of page 1 of two PDFs at `dpi` (1.0 = pixel-identical render)."""
    from . import metrics as M
    return M.ssim_images(U.render(a, 1, dpi), U.render(b, 1, dpi))


def content_streams_equal(a: Path, b: Path) -> bool:
    import pikepdf
    with pikepdf.open(str(a)) as x, pikepdf.open(str(b)) as y:
        if len(x.pages) != len(y.pages):
            return False
        return all(p.Contents.read_bytes() == q.Contents.read_bytes() for p, q in zip(x.pages, y.pages)
                   if not isinstance(p.Contents, pikepdf.Array) and not isinstance(q.Contents, pikepdf.Array))


# ------------------------------------------------------------------ absolute skew (review round 3)
def page_skew(im: Image.Image, max_deg: float = 5.0) -> float:
    """The page's OWN skew in degrees (positive = content rotated counter-clockwise), from the page content alone: no reference page.
    Ink is binarised (Otsu), big blobs (seals, plates, scan edges: over 1.2 % of the page) are dropped, the rest is rotated through a
    range of angles and the angle whose row profile is sharpest (largest variance of the row sums) wins; coarse 0.25 deg steps, then 0.02 deg.
    Review round 3: the residual of MAN-05 is this value on the OUTPUT page, so a tool that levels a page that was tilted in the original
    is not charged for the original's tilt."""
    import cv2
    g = np.asarray(im.convert("L"))
    scale = 1000.0 / max(g.shape)
    if scale < 1.0:
        g = cv2.resize(g, (int(g.shape[1] * scale), int(g.shape[0] * scale)), interpolation=cv2.INTER_AREA)
    # local threshold: a grey photographed cover has no global ink/paper split, but print is darker than its own neighbourhood
    bw = cv2.adaptiveThreshold(cv2.GaussianBlur(g, (0, 0), 0.8), 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, 31, 12)
    n, lab, stats, _ = cv2.connectedComponentsWithStats(bw, connectivity=8)
    big = stats[:, cv2.CC_STAT_AREA] > 0.012 * bw.size
    big[0] = False
    bw = np.where(big[lab], 0, bw).astype(np.uint8)
    # a margin of the page edge is scanner shadow: ignore it
    m = int(0.04 * min(bw.shape))
    bw = bw[m:-m, m:-m]
    h, w = bw.shape
    if int(bw.sum()) < 255 * 200:
        return 0.0
    ctr = (w / 2.0, h / 2.0)

    def sharp(a: float) -> float:
        M = cv2.getRotationMatrix2D(ctr, -a, 1.0)       # a > 0: content is rotated counter-clockwise, rotate it back
        r = cv2.warpAffine(bw, M, (w, h), flags=cv2.INTER_LINEAR).sum(axis=1, dtype=np.float64)
        return float(np.var(np.diff(r)))

    coarse = np.arange(-max_deg, max_deg + 1e-9, 0.25)
    best = max(coarse, key=sharp)
    fine = np.arange(best - 0.25, best + 0.25 + 1e-9, 0.02)
    return float(max(fine, key=sharp))
