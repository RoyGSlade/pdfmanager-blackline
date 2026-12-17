"""Direct image extraction for redaction leak checks (no PDFManager code).

Every image in a PDF is pulled straight from the file with pikepdf, whether or not any page paints it:
  - all indirect Image XObjects (page, form XObject, pattern, annotation appearance, soft mask, thumbnail, Type3 ...)
    because they are numbered objects, including those living in object streams;
  - inline images (BI/ID/EI) parsed out of every content-like stream (page contents, forms, patterns, appearances).
Each is decoded (pikepdf PdfImage -> PIL; fallback: paint it alone on a one-image PDF and render with pypdfium2),
OCR'd with the harness's independent probe (tesseract.js) and searched for the terms.
"""
from __future__ import annotations
import hashlib
import io
import re
from pathlib import Path

import pikepdf
from pikepdf import PdfImage

MAX_SIDE = 4200
MIN_SIDE = 6


def _is_image(o) -> bool:
    try:
        return isinstance(o, pikepdf.Stream) and o.get("/Subtype") == "/Image"
    except Exception:
        return False


def _render_alone(obj, pdf) -> "Image":
    """Fallback decode: paint the image alone on a page of its own size and render it."""
    import pypdfium2 as pdfium
    w, h = int(obj.get("/Width", 0)), int(obj.get("/Height", 0))
    if w <= 0 or h <= 0:
        raise ValueError("no size")
    k = min(1.0, MAX_SIDE / max(w, h))
    tmp = pikepdf.new()
    tmp.add_blank_page(page_size=(w, h))
    foreign = tmp.copy_foreign(obj)
    pg = tmp.pages[0]
    pg.Resources = pikepdf.Dictionary(XObject=pikepdf.Dictionary(Im0=foreign))
    pg.Contents = tmp.make_stream(f"q {w} 0 0 {h} 0 0 cm /Im0 Do Q".encode())
    buf = io.BytesIO()
    tmp.save(buf)
    doc = pdfium.PdfDocument(buf.getvalue())
    try:
        im = doc[0].render(scale=k).to_pil().convert("RGB")
    finally:
        doc.close()
    # a failed decode paints nothing: a blank white page is not a decoded image
    if im.getextrema() == ((255, 255),) * 3:
        raise ValueError("render fallback blank")
    return im


def _to_rgb(im):
    from PIL import Image
    if im.mode in ("RGBA", "LA", "P"):
        im = im.convert("RGBA")
        bg = Image.new("RGBA", im.size, (255, 255, 255, 255))
        im = Image.alpha_composite(bg, im)
    return im.convert("RGB")


def _decode(obj, pdf):
    """PIL RGB image for an Image XObject, or None when it cannot be decoded."""
    try:
        pi = PdfImage(obj)
        im = pi.as_pil_image()
        im = _to_rgb(im)
        if pi.image_mask:   # stencil masks: 1 paints; show as dark-on-white
            im = im
        return im
    except Exception:
        pass
    try:
        return _render_alone(obj, pdf)
    except Exception:
        return None


def _stream_bytes(s) -> bytes:
    try:
        return s.read_bytes()
    except Exception:
        return b""


_INLINE_HINT = re.compile(rb"\bBI\b")


def _inline_images(pdf):
    """Yield (label, PIL image or None) for every inline image in every non-image stream."""
    for o in pdf.objects:
        if not isinstance(o, pikepdf.Stream) or _is_image(o):
            continue
        try:
            st = o.get("/Type")
            sub = o.get("/Subtype")
            if st in ("/ObjStm", "/XRef", "/Metadata", "/EmbeddedFile") or sub in ("/XML",):
                continue
            if "/Length1" in o or "/N" in o and "/Alternate" in o:   # font programs, ICC profiles
                continue
        except Exception:
            pass
        data = _stream_bytes(o)
        if b"ID" not in data or not _INLINE_HINT.search(data):
            continue
        try:
            instrs = pikepdf.parse_content_stream(o)
        except Exception:
            continue
        for ins in instrs:
            if isinstance(ins, pikepdf.ContentStreamInlineImage):
                im = None
                try:
                    pii = ins.iimage
                    im = _to_rgb(pii.as_pil_image())
                except Exception:
                    im = None
                yield f"inline image in obj {o.objgen[0]}", im


def collect(pdf_path) -> list[tuple[str, object, str]]:
    """[(label, PIL image | None, digest)] for every image of the file. Duplicate streams are decoded once."""
    out = []
    with pikepdf.open(str(pdf_path)) as pdf:
        seen = set()
        for o in pdf.objects:
            if not _is_image(o):
                continue
            try:
                key = hashlib.sha1(o.read_raw_bytes() + str(o.get("/Width")).encode() + str(o.get("/Filter")).encode()).hexdigest()
            except Exception:
                key = f"obj{o.objgen}"
            if key in seen:
                continue
            seen.add(key)
            out.append((f"image obj {o.objgen[0]}", _decode(o, pdf), key))
        for label, im in _inline_images(pdf):
            out.append((label, im, hashlib.sha1(label.encode() + (im.tobytes()[:4096] if im is not None else b"")).hexdigest()))
    return out


def _prep(im):
    from PIL import Image
    w, h = im.size
    k = 1.0
    if max(w, h) > MAX_SIDE:
        k = MAX_SIDE / max(w, h)
    elif max(w, h) < 900:
        k = 2.0
    if k != 1.0:
        im = im.resize((max(1, int(w * k)), max(1, int(h * k))), Image.LANCZOS)
    return im


def scan(pdf_path, terms: list[str], squash, norm) -> dict:
    """OCR every image of the PDF and search for the terms.
    Returns {leaked: {term: [where]}, images: n, undecodable: n, ocr_images: n}"""
    from . import pdfutil as U
    items = collect(pdf_path)
    leaked: dict[str, list[str]] = {}
    undec = 0
    todo = []
    for label, im, _ in items:
        if im is None:
            undec += 1
            continue
        if min(im.size) < MIN_SIDE:
            continue
        todo.append((label, im))
    ims, labels = [], []
    for label, im in todo:
        ims.append(_prep(im)); labels.append(label)
        # stencil masks and negative images: also read the inverted picture
        from PIL import ImageOps
        ims.append(_prep(ImageOps.invert(im))); labels.append(label + " (inverted)")
    texts = U.ocr_images(ims) if ims else []
    want = {t: squash(norm(t)) for t in terms if squash(norm(t))}
    for label, text in zip(labels, texts):
        s = squash(norm(text))
        for t, sq in want.items():
            if sq in s:
                leaked.setdefault(t, []).append(f"{label}:ocr")
    return {"leaked": leaked, "images": len(items), "undecodable": undec, "ocr_images": len(todo)}


def make_scanned_pdf(src, dst, pages: list[int] | None = None, dpi: int = 200) -> Path:
    """Render pages of src to an image-only PDF (lossless Flate RGB, no text, no metadata). Deterministic."""
    import zlib
    import pypdfium2 as pdfium
    src, dst = Path(src), Path(dst)
    doc = pdfium.PdfDocument(str(src))
    out = pikepdf.new()
    try:
        idx = [p - 1 for p in pages] if pages else range(len(doc))
        for i in idx:
            pg = doc[i]
            w, h = pg.get_size()
            im = pg.render(scale=dpi / 72).to_pil().convert("RGB")
            out.add_blank_page(page_size=(w, h))
            s = pikepdf.Stream(out, zlib.compress(im.tobytes(), 6))
            s.Type, s.Subtype = pikepdf.Name.XObject, pikepdf.Name.Image
            s.Width, s.Height, s.BitsPerComponent = im.width, im.height, 8
            s.ColorSpace, s.Filter = pikepdf.Name.DeviceRGB, pikepdf.Name.FlateDecode
            page = out.pages[-1]
            page.Resources = pikepdf.Dictionary(XObject=pikepdf.Dictionary(Scan=s))
            page.Contents = out.make_stream(f"q {w:.4f} 0 0 {h:.4f} 0 0 cm /Scan Do Q".encode())
    finally:
        doc.close()
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.with_suffix(".tmp")
    out.save(str(tmp), deterministic_id=True)
    tmp.replace(dst)
    return dst


def scanned_cached(cache_dir, src, pages: list[int] | None = None, dpi: int = 200) -> Path:
    """Cached image-only rendering of src, keyed by content, pages and dpi, under eval/.cache/scanned/."""
    src = Path(src)
    h = hashlib.sha1(src.read_bytes() + str(pages).encode() + str(dpi).encode() + b"scan-v1").hexdigest()[:16]
    dst = Path(cache_dir) / "scanned" / f"{src.stem[:40]}-{h}.pdf"
    if not dst.exists():
        make_scanned_pdf(src, dst, pages, dpi)
    return dst
