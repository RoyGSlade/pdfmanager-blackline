"""Generated fixtures for the text-survival check (review round 6c): a scan page (an image) that carries a hidden OCR text layer
(render mode 3, as an OCR'd archive scan does), level or skewed. Deterministic: fixed vocabulary, fixed dates, no randomness.
No corpus file is used or written."""
from __future__ import annotations
import io
import math
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

VOCAB = ("harbor council ledger postage tuesday commerce vessel arrived quarterly treasury notice county railway "
         "steamer freight market wheat summer winter evening morning bridge garrison telegraph delegate petition "
         "minister mayor orchard canal lumber cotton harvest county school lantern depot signal captain pilot").split()


def page_words(page: int, lines: int = 22, per_line: int = 7) -> list[list[str]]:
    """Deterministic words of a page: `lines` lines of `per_line` words from VOCAB (no two pages alike)."""
    out = []
    for r in range(lines):
        out.append([VOCAB[(page * 11 + r * 7 + c * 3 + (r * c)) % len(VOCAB)] for c in range(per_line)])
    return out


def make_text_scan(path: Path, pages: int = 1, skew_deg: float = 0.0, dpi: int = 150, hidden_text: bool = True,
                   width_in: float = 8.5, height_in: float = 11.0) -> list[list[str]]:
    """Write a scan PDF: each page is a grayscale JPEG of printed lines (rotated by `skew_deg`, alternating sign per page)
    with an invisible text layer whose words sit where the (rotated) printed words are. Returns the words of every page, in reading order."""
    import pikepdf
    W, H = int(width_in * dpi), int(height_in * dpi)
    font = ImageFont.load_default(size=int(dpi * 0.16))
    pdf = pikepdf.new()
    helv = pdf.make_indirect(pikepdf.Dictionary(Type=pikepdf.Name.Font, Subtype=pikepdf.Name.Type1, BaseFont=pikepdf.Name.Helvetica))
    all_words: list[list[str]] = []
    for p in range(1, pages + 1):
        ang = skew_deg * (1 if p % 2 else -1)
        im = Image.new("L", (W, H), 255)
        d = ImageDraw.Draw(im)
        placed = []
        x0, y0, lh = int(0.9 * dpi), int(0.9 * dpi), int(0.40 * dpi)
        flat = []
        for r, line in enumerate(page_words(p)):
            x = x0
            for w in line:
                d.text((x, y0 + r * lh), w, fill=20, font=font)
                wpx = d.textlength(w, font=font)
                placed.append((w, x, y0 + r * lh, wpx))
                flat.append(w)
                x += wpx + int(0.2 * dpi)
        all_words.append(flat)
        if ang:
            im = im.rotate(ang, resample=Image.BICUBIC, fillcolor=255)   # counter-clockwise for positive angles
        buf = io.BytesIO()
        im.save(buf, "JPEG", quality=90)
        xo = pikepdf.Stream(pdf, buf.getvalue())
        xo.Type, xo.Subtype, xo.Width, xo.Height = pikepdf.Name.XObject, pikepdf.Name.Image, W, H
        xo.ColorSpace, xo.BitsPerComponent, xo.Filter = pikepdf.Name.DeviceGray, 8, pikepdf.Name.DCTDecode
        pw, ph = W * 72 / dpi, H * 72 / dpi
        ops = [f"q {pw:.3f} 0 0 {ph:.3f} 0 0 cm /Im0 Do Q"]
        if hidden_text:
            ops.append("BT 3 Tr /F1 %.2f Tf" % (0.16 * 72 * 1.0))
            cx, cy, th = W / 2, H / 2, math.radians(ang)
            for w, x, y, wpx in placed:
                # same rotation as the image (PIL rotates counter-clockwise about the centre, y down)
                dx, dy = x - cx, y - cy
                rx = cx + dx * math.cos(th) + dy * math.sin(th)
                ry = cy - dx * math.sin(th) + dy * math.cos(th)
                ops.append("1 0 0 1 %.2f %.2f Tm (%s) Tj" % (rx * 72 / dpi, ph - (ry + 0.13 * dpi) * 72 / dpi, w))
            ops.append("ET")
        page = pdf.add_blank_page(page_size=(pw, ph))
        page.Resources = pikepdf.Dictionary(XObject=pikepdf.Dictionary(Im0=pdf.make_indirect(xo)), Font=pikepdf.Dictionary(F1=helv))
        page.Contents = pdf.make_stream("\n".join(ops).encode("latin-1"))
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    pdf.save(str(path), deterministic_id=True)
    return all_words


def run_fixtures(ctx, key: str, skews: tuple[float, ...] = (0.0, 3.0), pages: int = 2) -> None:
    """Run the CLI command `key` on generated scans with a hidden text layer (level and skewed), so the text-survival check measures a
    page-rewriting command on an input that HAS text even when the case's own inputs are image-only. The results go into ctx.survival
    (see Ctx.cli); they change no metric. A failing or blocked fixture run is noted, never raised."""
    from .core import Blocked, Failed
    for sk in skews:
        p = ctx.cache / "fixtures" / f"text-scan-{pages}p-skew{sk:g}.pdf"
        if not p.exists():
            make_text_scan(p, pages, sk, dpi=200)
        try:
            ctx.cli(key, p, tag=f"textscan-skew{sk:g}", passthrough=True)
        except (Blocked, Failed) as e:
            ctx.note(f"text-survival fixture (skew {sk:g}) not run: {str(e)[:80]}")
