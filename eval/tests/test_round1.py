"""Reviewer round 1 harness changes, tested on generated data only (no corpus, no CLI)."""
import json
import sys
from pathlib import Path
from types import SimpleNamespace

import pikepdf
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from harness import core, leakcheck as L, metrics as M, pdfutil as U, recipes as R   # noqa: E402
from harness.cases import tc_book_02 as B2   # noqa: E402
import run as runmod   # noqa: E402

BANDS = core.load_bands()
SECRET = "Zephyrine Quillfeather"
SECRET2 = "987-65-4321"


# ------------------------------------------------------------------ helpers
def _pdf(content: bytes = b"BT /F1 12 Tf 72 700 Td (Hello world) Tj ET", image=False):
    pdf = pikepdf.new()
    pdf.add_blank_page(page_size=(612, 792))
    page = pdf.pages[0]
    font = pdf.make_indirect(pikepdf.Dictionary(Type=pikepdf.Name.Font, Subtype=pikepdf.Name.Type1, BaseFont=pikepdf.Name.Helvetica))
    res = pikepdf.Dictionary(Font=pikepdf.Dictionary(F1=font))
    if image:
        img = pikepdf.Stream(pdf, bytes([0, 255, 255, 0]))
        img.Type, img.Subtype, img.Width, img.Height = pikepdf.Name.XObject, pikepdf.Name.Image, 2, 2
        img.ColorSpace, img.BitsPerComponent = pikepdf.Name.DeviceGray, 8
        res.XObject = pikepdf.Dictionary(Im0=img)
        content = b"q 612 0 0 792 0 0 cm /Im0 Do Q\n" + content
    page.Resources = res
    page.Contents = pdf.make_stream(content)
    return pdf


def _save(pdf, path, **kw):
    pdf.save(str(path), **kw)
    return path


# ------------------------------------------------------------------ point 1: NEWS-01 band
def test_news01_threshold_four_is_five_percent():
    b = BANDS["NEWS-01"]
    assert b["thresholds"]["4"] == 0.05
    assert M.map_score(0.05, b) == 4 and M.map_score(0.0501, b) == 3 and M.map_score(0.054, b) == 3


# ------------------------------------------------------------------ point 2: n and LOW-N
def _ctx(tmp_path, tc="TC-NEWS-01", goal="NEWS-01"):
    ctx = core.Ctx("t", tmp_path / "corpus", BANDS, gt_dir=tmp_path / "gt", cache=tmp_path / "cache", results_dir=tmp_path / "res")
    ctx.begin(goal, tc)
    return ctx


def test_every_record_carries_n_and_low_n_flag(tmp_path):
    ctx = _ctx(tmp_path)
    rec = ctx.finish("cer", 0.04, {"snippets": 7})
    assert rec.n == 7 and rec.low_n and rec.notes.startswith("n=7; LOW-N")
    ctx = _ctx(tmp_path)
    rec = ctx.finish("cer", 0.04, {"snippets": 20})
    assert rec.n == 20 and not rec.low_n and rec.notes.startswith("n=20") and "LOW-N" not in rec.notes
    ctx = _ctx(tmp_path)
    rec = ctx.finish("cer", 0.04, {}, n=19)
    assert rec.low_n and rec.n == 19
    ctx = _ctx(tmp_path)
    assert ctx.finish("cer", None).notes.startswith("n=0")
    assert core.blank("t", "NEWS-01", "TC-NEWS-01", "Blocked", "x").notes.startswith("n=0")


def test_every_case_module_passes_n_or_counts_items():
    """Each test case either passes n= explicitly or reports one of the item-count keys (checked by source)."""
    import importlib
    import re
    rub = json.loads((Path(__file__).resolve().parents[1] / "rubric.json").read_text())
    src_dir = Path(__file__).resolve().parents[1] / "harness" / "cases"
    rec_src = (Path(__file__).resolve().parents[1] / "harness" / "recipes.py").read_text()
    for t in rub["test_cases"]:
        mod = src_dir / ("tc_" + t["test_case_id"].lower().split("-", 1)[1].replace("-", "_") + ".py")
        text = mod.read_text()
        recipe_user = "R.snippet_cer" in text or "R.phrase_recall" in text or "R.reading_order" in text or "R.table_cells" in text
        keyed = any(f'"{k}"' in text for k in core.N_KEYS)
        assert "n=" in text or recipe_user or keyed, mod.name
    for k in ("snippets", "phrases", "anchors", "cells"):
        assert f'"{k}"' in rec_src


def test_rollup_flags_low_n_goals():
    rub = json.loads((Path(__file__).resolve().parents[1] / "rubric.json").read_text())
    recs = [core.Record("t", "NEWS-01", "TC-NEWS-01", 4, "Passed", "cer", 0.04, n=8, low_n=True),
            core.Record("t", "NEWS-02", "TC-NEWS-02", 4, "Passed", "phrase_hit_rate", 0.9, n=40, low_n=False)]
    rows, total, maxp = runmod.rollup(recs, rub["goals"])
    news = next(r for r in rows if r["category"] == next(g["category"] for g in rub["goals"] if g["goal_id"] == "NEWS-01"))
    assert "NEWS-01(n=8)" in news["low_n"] and "NEWS-02" not in news["low_n"]


# ------------------------------------------------------------------ BOOK-02 scoring
CLEAN = "The dignified economy of the well-known harbour was easy to understand and nobody could question it at all."
PASSAGE = {"id": "p1", "page": 1, "text": CLEAN}
ITEMS = [{"id": "a", "page": 1, "fragment": "digni-", "next_fragment": "fied", "joined": "dignified", "hyphen_type": "soft"},
         {"id": "b", "page": 1, "fragment": "well-", "next_fragment": "known", "joined": "well-known", "hyphen_type": "true"}]


def test_passage_hits_clean_vs_unjoined():
    full, n = B2.passage_hits(CLEAN, "Preface text. " + CLEAN + " Next paragraph follows here.")
    assert n == len(B2.words(CLEAN)) and full == n
    bad = CLEAN.replace("dignified", "digni- fied").replace("economy", "econ- omy")
    h, n2 = B2.passage_hits(CLEAN, bad)
    assert n2 == n and n - 3 <= h <= n - 2           # the two split words (plus nothing else) are lost
    assert B2.passage_hits(CLEAN, "completely unrelated words here")[0] == 0


def test_site_results_and_unjoined_cap_count():
    good, un = B2.site_results(ITEMS, "so dignified and well-known")
    assert good == [1.0, 1.0] and un == 0
    good, un = B2.site_results(ITEMS, "so digni- fied and well known")
    assert good == [0.0, 0.0] and un == 1


def _book02_ctx(tmp_path, monkeypatch, files, output_text):
    ctx = _ctx(tmp_path, "TC-BOOK-02", "BOOK-02")
    out = tmp_path / "out.txt"
    out.write_text(output_text, encoding="utf-8")
    monkeypatch.setattr(R, "gt_files", lambda c, kind=None, min_items=1: files)
    monkeypatch.setattr(ctx, "subset", lambda name, pages, strip_text=False: (tmp_path / "sub.pdf", {p: i + 1 for i, p in enumerate(pages)}))
    monkeypatch.setattr(ctx, "cli", lambda *a, **k: SimpleNamespace(out=out))
    monkeypatch.setattr(U, "text_layer_pages", lambda p: ["raw text"])
    return ctx


def test_book02_runs_on_thin_key_and_rich_key(tmp_path, monkeypatch):
    thin = [{"filename": "a.pdf", "items": ITEMS}]
    ctx = _book02_ctx(tmp_path, monkeypatch, thin, CLEAN)
    rec = B2.run(ctx)
    assert rec.metric_value == 1.0 and rec.score == 5 and rec.low_n and rec.secondary["files_with_passages"] == 0
    assert rec.secondary["hyphen_sites"] == 2 and "n=2; LOW-N" in rec.notes

    long_passage = {"id": "p2", "page": 1, "text": " ".join([CLEAN] * 8)}
    rich = [{"filename": "a.pdf", "items": ITEMS, "passages": [long_passage]}]
    ctx = _book02_ctx(tmp_path, monkeypatch, rich, " ".join([CLEAN] * 8))
    rec = B2.run(ctx)
    assert rec.n == 8 * len(B2.words(CLEAN)) and not rec.low_n and rec.score == 5 and rec.secondary["files_with_passages"] == 1


def test_book02_capped_at_four_when_a_soft_hyphen_is_left_unjoined(tmp_path, monkeypatch):
    para = " ".join([CLEAN] * 12)                       # ~250 words
    out = para + " Elsewhere the digni- fied owner sat."
    rich = [{"filename": "a.pdf", "items": ITEMS, "passages": [{"id": "p", "page": 1, "text": para}]}]
    ctx = _book02_ctx(tmp_path, monkeypatch, rich, out)
    rec = B2.run(ctx)
    assert rec.metric_value >= 0.97 and rec.secondary["unjoined_soft"] == 1
    assert rec.score == 4 and "cap unjoined_soft" in rec.notes


# ------------------------------------------------------------------ point 3: leak checks
def test_clean_pdf_has_no_leak(tmp_path):
    p = _save(_pdf(), tmp_path / "clean.pdf")
    assert L.scan_objects(p, [SECRET, SECRET2]) == {}
    rev = L.revisions(p)
    assert rev["kept_revisions"] == 0


def test_secret_in_page_content_stream_found(tmp_path):
    p = _save(_pdf(f"BT /F1 12 Tf 72 700 Td ({SECRET}) Tj ET".encode()), tmp_path / "a.pdf")
    assert SECRET in L.scan_objects(p, [SECRET])


def test_secret_split_by_kerning_and_hex_found(tmp_path):
    p = _save(_pdf(b"BT /F1 12 Tf 72 700 Td [(Zephy) -20 (rine Quill) 30 (feather)] TJ ET"), tmp_path / "k.pdf")
    assert SECRET in L.scan_objects(p, [SECRET])
    hexs = SECRET.encode("utf-16-be").hex().encode()
    p2 = _save(_pdf(b"BT /F1 12 Tf 72 700 Td <FEFF" + hexs + b"> Tj ET"), tmp_path / "h.pdf")
    assert SECRET in L.scan_objects(p2, [SECRET])


def test_secret_in_xmp_info_annotation_and_form_value_found(tmp_path):
    pdf = _pdf()
    with pdf.open_metadata() as meta:
        meta["dc:description"] = f"notes about {SECRET}"
    p = _save(pdf, tmp_path / "xmp.pdf")
    assert SECRET in L.scan_objects(p, [SECRET])

    pdf = _pdf()
    pdf.docinfo["/Title"] = pikepdf.String(f"Report on {SECRET}")
    assert SECRET in L.scan_objects(_save(pdf, tmp_path / "info.pdf"), [SECRET])

    pdf = _pdf()
    annot = pdf.make_indirect(pikepdf.Dictionary(Type=pikepdf.Name.Annot, Subtype=pikepdf.Name.Text, Rect=[10, 10, 30, 30],
                                                 Contents=pikepdf.String(f"comment: {SECRET}")))
    pdf.pages[0].Annots = pikepdf.Array([annot])
    assert SECRET in L.scan_objects(_save(pdf, tmp_path / "annot.pdf"), [SECRET])

    pdf = _pdf()
    field = pdf.make_indirect(pikepdf.Dictionary(FT=pikepdf.Name.Tx, T=pikepdf.String("name"), V=pikepdf.String(SECRET2)))
    pdf.Root.AcroForm = pikepdf.Dictionary(Fields=pikepdf.Array([field]))     # not on any page: only an object search sees it
    assert SECRET2 in L.scan_objects(_save(pdf, tmp_path / "form.pdf"), [SECRET2])


def test_secret_inside_compressed_object_stream_and_embedded_file_found(tmp_path):
    pdf = _pdf()
    pdf.docinfo["/Title"] = pikepdf.String(f"Report on {SECRET}")
    p = _save(pdf, tmp_path / "objstm.pdf", object_stream_mode=pikepdf.ObjectStreamMode.generate)
    assert b"Zephyrine" not in p.read_bytes()                 # really hidden from a raw byte search
    assert SECRET in L.scan_objects(p, [SECRET])

    inner = _save(_pdf(f"BT /F1 12 Tf 72 700 Td ({SECRET}) Tj ET".encode()), tmp_path / "inner.pdf")
    pdf = _pdf()
    pdf.attachments["inner.pdf"] = inner.read_bytes()
    assert SECRET in L.scan_objects(_save(pdf, tmp_path / "attach.pdf"), [SECRET])


def _incremental_update(base: Path, out: Path):
    """Append a second revision that replaces the page content with an empty one (the secret stays in revision 1)."""
    with pikepdf.open(str(base)) as pdf:
        num = pdf.pages[0].Contents.objgen[0]
        size = int(pdf.trailer.Size)
        root = pdf.trailer.Root.objgen[0]
    raw = base.read_bytes()
    prev = int(raw[raw.rindex(b"startxref") + 9:].split()[0])
    body = b"q Q"
    obj = f"{num} 0 obj\n<< /Length {len(body)} >>\nstream\n".encode() + body + b"\nendstream\nendobj\n"
    off = len(raw) + (0 if raw.endswith(b"\n") else 1)
    sep = b"" if raw.endswith(b"\n") else b"\n"
    xref_off = off + len(obj)
    xref = f"xref\n{num} 1\n{off:010d} 00000 n \ntrailer\n<< /Size {size} /Root {root} 0 R /Prev {prev} >>\nstartxref\n{xref_off}\n%%EOF\n".encode()
    out.write_bytes(raw + sep + obj + xref)


def test_incremental_update_keeps_earlier_revision_and_is_flagged(tmp_path):
    base = _save(_pdf(f"BT /F1 12 Tf 72 700 Td ({SECRET}) Tj ET".encode()), tmp_path / "base.pdf",
                 compress_streams=False, object_stream_mode=pikepdf.ObjectStreamMode.disable)
    upd = tmp_path / "upd.pdf"
    _incremental_update(base, upd)
    with pikepdf.open(str(upd)) as pdf:                                   # the visible, current revision is clean
        assert SECRET not in "".join(str(pikepdf.parse_content_stream(pdf.pages[0])))
    assert SECRET not in U.pdftotext(upd)
    assert L.scan_objects(upd, [SECRET]) == {}                            # current objects: clean
    rev = L.revisions(upd)
    assert rev["kept_revisions"] == 1
    a = L.audit(upd, [SECRET], ocr=False)
    assert a["kept_revisions"] == 1 and SECRET in a["revisions"] and SECRET not in a["objects"] and SECRET not in a["text_layer"]
    clean = L.audit(_save(_pdf(), tmp_path / "c.pdf"), [SECRET], ocr=False)
    assert clean["kept_revisions"] == 0 and not clean["revisions"] and not clean["objects"]


def test_linearized_output_is_not_a_kept_revision(tmp_path):
    p = _save(_pdf(), tmp_path / "lin.pdf", linearize=True)
    assert L.revisions(p)["kept_revisions"] == 0


def test_redaction_bands_cap_kept_revisions():
    for goal in ("MAN-06", "FORM-04"):
        b = BANDS[goal]
        s, hits = M.apply_caps(5, b, {"kept_revisions": 1})
        assert s == 2 and hits
        assert M.apply_caps(5, b, {"kept_revisions": 0})[0] == 5


# ------------------------------------------------------------------ point 4: image-only inputs
HIDDEN = b"BT 3 Tr /F1 10 Tf 72 700 Td (Inherited archive text layer) Tj ET"


def _scan_with_hidden_layer(path: Path, nested: bool = False) -> Path:
    pdf = _pdf(HIDDEN, image=True)
    if nested:
        form = pikepdf.Stream(pdf, b"BT 3 Tr /F1 10 Tf 72 600 Td (Nested hidden words) Tj ET")
        form.Type, form.Subtype, form.BBox = pikepdf.Name.XObject, pikepdf.Name.Form, [0, 0, 612, 792]
        form.Resources = pdf.pages[0].Resources
        pdf.pages[0].Resources.XObject.Fm0 = form
        pdf.pages[0].Contents = pdf.make_stream(b"q 612 0 0 792 0 0 cm /Im0 Do Q /Fm0 Do")
    return _save(pdf, path)


def test_strip_removes_hidden_text_layer_and_keeps_image(tmp_path):
    src = _scan_with_hidden_layer(tmp_path / "scan.pdf")
    assert "Inherited archive" in U.pdftotext(src)
    dst = tmp_path / "image-only.pdf"
    assert U.strip_text_layer(src, dst) == 1
    rep = U.image_only_report(dst)
    assert rep["text_chars"] == 0 and rep["images"] == 1 and rep["pages"] == 1


def test_strip_recurses_into_form_xobjects(tmp_path):
    src = _scan_with_hidden_layer(tmp_path / "scan2.pdf", nested=True)
    assert "Nested hidden" in U.pdftotext(src)
    dst = tmp_path / "image-only2.pdf"
    U.strip_text_layer(src, dst)
    assert U.text_chars(dst) == 0


def test_strip_is_deterministic(tmp_path):
    src = _scan_with_hidden_layer(tmp_path / "scan3.pdf")
    U.strip_text_layer(src, tmp_path / "a.pdf")
    U.strip_text_layer(src, tmp_path / "b.pdf")
    assert (tmp_path / "a.pdf").read_bytes() == (tmp_path / "b.pdf").read_bytes()


def test_ctx_image_only_caches_outside_git_and_notes_it(tmp_path):
    corpus = tmp_path / "corpus" / "newspapers"
    corpus.mkdir(parents=True)
    _scan_with_hidden_layer(corpus / "scan.pdf")
    ctx = _ctx(tmp_path)
    sub, mp = ctx.image_only("scan.pdf", [1])
    assert sub.parent == tmp_path / "cache" / "subsets" and U.text_chars(sub) == 0 and mp == {1: 1}
    assert any("image-only" in n for n in ctx.notes)
    raw, _ = ctx.subset("scan.pdf", [1])                     # the untouched subset is a different cache entry
    assert raw != sub and "Inherited" in U.pdftotext(raw)
    first = sub.read_bytes()
    sub2, _ = ctx.image_only("scan.pdf", [1])
    assert sub2 == sub and sub2.read_bytes() == first
    gi = (Path(__file__).resolve().parents[2] / ".gitignore").read_text()
    assert "eval/.cache/" in gi


def test_image_only_refuses_when_text_survives(tmp_path, monkeypatch):
    corpus = tmp_path / "corpus" / "x"
    corpus.mkdir(parents=True)
    _scan_with_hidden_layer(corpus / "scan.pdf")
    ctx = _ctx(tmp_path)
    monkeypatch.setattr(U, "text_chars", lambda p: 5)
    with pytest.raises(core.Failed):
        ctx.image_only("scan.pdf", [1])


def test_searchable_and_ocr_cases_use_image_only_inputs():
    """NEWS-02, BOOK-05, RES-04, MISC-04 (and the other OCR-dependent cases) must never hand the CLI an inherited layer."""
    cases = Path(__file__).resolve().parents[1] / "harness" / "cases"
    rec = (Path(__file__).resolve().parents[1] / "harness" / "recipes.py").read_text()
    assert "strip=True" in (cases / "tc_news_02.py").read_text()
    assert "strip=True" in (cases / "tc_res_04.py").read_text()
    assert "strip=True" in (cases / "tc_misc_04.py").read_text()
    assert "ctx.image_only(name" in (cases / "tc_book_05.py").read_text()
    for tc in ("tc_news_01", "tc_news_03", "tc_news_05", "tc_man_02", "tc_man_03", "tc_misc_01", "tc_misc_02"):
        t = (cases / f"{tc}.py").read_text()
        assert "strip=True" in t or "strip_text=True" in t or "R.snippet_cer" in t or "R.reading_order" in t and "strip=True" in t, tc
    assert "strip_text=True" in (cases / "tc_man_01.py").read_text() and "strip_text=True" in (cases / "tc_misc_03.py").read_text()
    assert "def snippet_cer(ctx: Ctx, key: str, kind=\"snippets\", field=\"text\", strip=True)" in rec
