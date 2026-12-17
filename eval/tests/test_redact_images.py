"""Round 1 (redaction): embedded-image leak check and scanned variants. Synthetic PDFs only."""
import io
import sys
import zlib
from pathlib import Path

import pikepdf
import pytest
from PIL import Image, ImageDraw, ImageFont

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from harness import leakcheck as L, imgleak   # noqa: E402

SSN = "987-65-4321"
TERMS = [SSN]


def _font():
    for p in ("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf"):
        if Path(p).exists():
            return ImageFont.truetype(p, 44)
    return ImageFont.load_default(size=44)


def _text_image(text=f"SSN {SSN}", size=(700, 120)):
    im = Image.new("RGB", size, "white")
    ImageDraw.Draw(im).text((20, 28), text, fill="black", font=_font())
    return im


def _page(pdf):
    pdf.add_blank_page(page_size=(612, 792))
    return pdf.pages[0]


def _jpeg_obj(pdf, im):
    b = io.BytesIO()
    im.save(b, "JPEG", quality=92)
    s = pikepdf.Stream(pdf, b.getvalue())
    s.Type, s.Subtype, s.Width, s.Height = pikepdf.Name.XObject, pikepdf.Name.Image, im.width, im.height
    s.ColorSpace, s.BitsPerComponent, s.Filter = pikepdf.Name.DeviceRGB, 8, pikepdf.Name.DCTDecode
    return s


def _save(pdf, tmp_path, name):
    p = tmp_path / name
    pdf.save(str(p))
    return p


def test_unpainted_original_jpeg_is_flagged(tmp_path):
    pdf = pikepdf.new()
    pg = _page(pdf)
    pg.Contents = pdf.make_stream(b"0 g 100 600 200 40 re f")          # redaction box only: the page paints no image
    orphan = _jpeg_obj(pdf, _text_image())
    pdf.Root.OrphanImage = orphan                                      # kept in the file, never drawn
    p = _save(pdf, tmp_path, "orphan.pdf")
    r = L.embedded_images(p, TERMS)
    assert SSN in r["leaked"] and r["images"] == 1
    assert SSN in L.audit(p, TERMS, ocr=False)["embedded_images"]


def test_inline_image_with_text_is_flagged(tmp_path):
    pdf = pikepdf.new()
    pg = _page(pdf)
    im = _text_image().convert("L")
    raw = zlib.compress(im.tobytes())
    content = (b"q 400 0 0 70 50 600 cm BI /W %d /H %d /CS /G /BPC 8 /F /Fl ID " % (im.width, im.height)) + raw + b"\nEI Q"
    pg.Contents = pdf.make_stream(content)
    p = _save(pdf, tmp_path, "inline.pdf")
    r = L.embedded_images(p, TERMS)
    assert SSN in r["leaked"], r


def test_image_inside_form_xobject_and_annotation_ap_is_flagged(tmp_path):
    pdf = pikepdf.new()
    pg = _page(pdf)
    jpg = _jpeg_obj(pdf, _text_image())
    form = pdf.make_stream(b"q 400 0 0 70 0 0 cm /Im0 Do Q")
    form.Type, form.Subtype, form.BBox = pikepdf.Name.XObject, pikepdf.Name.Form, [0, 0, 400, 70]
    form.Resources = pikepdf.Dictionary(XObject=pikepdf.Dictionary(Im0=jpg))
    pg.Contents = pdf.make_stream(b"")
    pg.Annots = pikepdf.Array([pdf.make_indirect(pikepdf.Dictionary(
        Type=pikepdf.Name.Annot, Subtype=pikepdf.Name.Stamp, Rect=[0, 0, 400, 70], AP=pikepdf.Dictionary(N=form)))])
    p = _save(pdf, tmp_path, "form.pdf")
    assert SSN in L.embedded_images(p, TERMS)["leaked"]


def test_clean_output_passes(tmp_path):
    pdf = pikepdf.new()
    pg = _page(pdf)
    img = _jpeg_obj(pdf, _text_image("Account holder name only", (700, 120)))
    pg.Resources = pikepdf.Dictionary(XObject=pikepdf.Dictionary(Im0=img))
    pg.Contents = pdf.make_stream(b"q 400 0 0 70 50 600 cm /Im0 Do Q 0 g 100 500 200 40 re f")
    p = _save(pdf, tmp_path, "clean.pdf")
    r = L.embedded_images(p, TERMS, undecodable_is_leak=True)
    assert not r["leaked"] and r["images"] == 1 and not r["unproven"]
    a = L.audit(p, TERMS, ocr=False, undecodable_is_leak=True)
    assert not a["embedded_images"] and not a["objects"]


def test_pdf_without_images_is_clean(tmp_path):
    pdf = pikepdf.new()
    _page(pdf).Contents = pdf.make_stream(b"0 g 1 1 10 10 re f")
    p = _save(pdf, tmp_path, "none.pdf")
    r = L.embedded_images(p, TERMS, undecodable_is_leak=True)
    assert not r["leaked"] and r["images"] == 0 and not r["unproven"]


def test_undecodable_image_counts_as_unproven_only_when_pixel_redaction_expected(tmp_path):
    pdf = pikepdf.new()
    pg = _page(pdf)
    bad = pikepdf.Stream(pdf, b"\x00not a real jbig2 stream")
    bad.Type, bad.Subtype, bad.Width, bad.Height = pikepdf.Name.XObject, pikepdf.Name.Image, 64, 64
    bad.ColorSpace, bad.BitsPerComponent, bad.Filter = pikepdf.Name.DeviceGray, 1, pikepdf.Name.JBIG2Decode
    pg.Resources = pikepdf.Dictionary(XObject=pikepdf.Dictionary(Im0=bad))
    pg.Contents = pdf.make_stream(b"q 100 0 0 100 50 600 cm /Im0 Do Q")
    p = _save(pdf, tmp_path, "undec.pdf")
    a = L.audit(p, TERMS, ocr=False, undecodable_is_leak=True)
    assert a["unproven"] and a["undecodable_images"] == 1 and SSN in a["embedded_images"]
    b = L.audit(p, TERMS, ocr=False, undecodable_is_leak=False)
    assert not b["unproven"] and not b["embedded_images"] and b["undecodable_images"] == 1


def test_scanned_variant_is_image_only_and_deterministic(tmp_path):
    pdf = pikepdf.new()
    pg = _page(pdf)
    font = pdf.make_indirect(pikepdf.Dictionary(Type=pikepdf.Name.Font, Subtype=pikepdf.Name.Type1, BaseFont=pikepdf.Name.Helvetica))
    pg.Resources = pikepdf.Dictionary(Font=pikepdf.Dictionary(F1=font))
    pg.Contents = pdf.make_stream(f"BT /F1 24 Tf 72 700 Td ({SSN}) Tj ET".encode())
    src = _save(pdf, tmp_path, "src.pdf")
    a = imgleak.scanned_cached(tmp_path / "c", src)
    assert a == imgleak.scanned_cached(tmp_path / "c", src)
    assert a.read_bytes() == imgleak.make_scanned_pdf(src, tmp_path / "again.pdf").read_bytes()
    from harness import pdfutil as U, recipes as R
    lt, lo = R.leak_check(a, TERMS, ocr=False)
    assert not lt and U.text_chars(a) == 0
    # the keyword exists only in the page image, and the image check finds it
    assert SSN in L.embedded_images(a, TERMS)["leaked"]


def test_font_program_digit_table_is_not_a_leak(tmp_path):
    """A TrueType file holds 0123456789 in its tables; that must not flag a numeric term like 123-45-6789."""
    pdf = pikepdf.new()
    _page(pdf).Contents = pdf.make_stream(b"0 g 1 1 10 10 re f")
    ff = pikepdf.Stream(pdf, b"\x00\x01" + bytes(range(32, 127)))
    ff.Length1 = 97
    pdf.Root.FakeFontFile = ff
    p = _save(pdf, tmp_path, "font.pdf")
    assert not L.scan_objects(p, ["123-45-6789", "12-3456789"])
