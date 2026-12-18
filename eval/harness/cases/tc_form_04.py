"""TC-FORM-04: synthetic SSN/EIN/account numbers injected into IRS forms; redact. Leak checks (text layer, embedded images,
OCR re-read, every object of the file via pikepdf) plus a kept-earlier-revisions check must find nothing."""
from .. import recipes as R, pdfutil as U, formutil as F, metrics as M
from ..leakcheck import audit
from ..imgleak import scanned_cached

GOAL, TC = "FORM-04", "TC-FORM-04"
FILES = ["irs_f1099nec.pdf", "irs_f1099msc.pdf", "irs_fw2.pdf"]
PII = [("SSN", "987-65-4321"), ("EIN", "12-3456789"), ("ACCT", "4400123456789"), ("ROUTING", "021000021"), ("SSN2", "123 45 6789")]


def inject(src, dst, page=1):
    """Write the PII as real text in the page content (Helvetica 12) at fixed spots, return boxes via pdfplumber."""
    import pikepdf
    with pikepdf.open(str(src)) as pdf:
        pg = pdf.pages[page - 1]
        h = float(pg.MediaBox[3])
        font = pdf.make_indirect(pikepdf.Dictionary(Type=pikepdf.Name.Font, Subtype=pikepdf.Name.Type1, BaseFont=pikepdf.Name.Helvetica))
        res = pg.get("/Resources") or pikepdf.Dictionary()
        fonts = res.get("/Font") or pikepdf.Dictionary()
        fonts[pikepdf.Name.HarnessF] = font
        res[pikepdf.Name.Font] = fonts
        pg.Resources = res
        # drawn ON TOP of the page (the old fixture drew underneath, where the form's header artwork covered it, so a
        # rendered/scanned copy did not show the PII at all) on a white strip so it is legible over any artwork
        ops = "q 1 g 24 %.2f 300 %d re f 0 g BT /HarnessF 12 Tf\n" % (h - 14 * len(PII) - 6, 14 * len(PII) + 4)
        for i, (lab, val) in enumerate(PII):
            ops += f"1 0 0 1 30 {h - 14 * (i + 1) - 4} Tm ({lab}: {val}) Tj\n"
        ops += "ET Q"
        stream = pdf.make_stream(ops.encode())
        old = pg.Contents
        olds = list(old) if isinstance(old, pikepdf.Array) else [old]
        pg.Contents = pikepdf.Array([pdf.make_stream(b"q")] + olds + [pdf.make_stream(b"Q"), stream])
        pdf.save(str(dst))
    boxes = {}
    # box of the whole "LABEL: value" line from the top 14*n points
    for i, (lab, val) in enumerate(PII):
        boxes[lab] = [28, 14 * i + 2, 30 + 7.2 * len(f"{lab}: {val}") + 4, 14 * (i + 1) + 4]
    return boxes


def run(ctx):
    """Two variants per form: the filled form as is, and a scanned variant (the filled page rendered to an image-only PDF so
    the PII exists only in the page image). All leak checks run on every output (text layer, OCR re-read, every object,
    every embedded image OCR'd directly, earlier revisions); an undecodable image in the scanned variant is a leak. Score =
    the WORSE of the two variants of min(pii_recall, 1 - leak_rate); leak counts of both variants are summed in the keys.
    A variant where the CLI writes no output scores 0 (nothing redacted)."""
    tot = {k: 0 for k in ("text_layer", "ocr", "objects", "revisions", "embedded_images")}
    kept = 0
    stats = {"text": [0, 0, 0], "scanned": [0, 0, 0]}   # leak_any, n, hit
    for name in FILES:
        src = ctx.pdf(name)
        flat = ctx.outdir / f"pii-{name}"
        boxes = inject(src, flat)
        scan = scanned_cached(ctx.cache, flat, [1])
        values = [v for _, v in PII]
        for var, inp in (("text", flat), ("scanned", scan)):
            st = stats[var]
            st[1] += len(values)
            r = ctx.cli("FORM-04", inp, pages=1, tag=f"{var}-{ctx.tag(name, 12)}", check=False, survival_exclude=values)
            if not r.out.is_file():
                ctx.note(f"{var} variant {name}: CLI refused or wrote no output (exit {r.returncode}); nothing redacted")
                st[0] += len(values)
                continue
            a = audit(r.out, values, pages=[1], ocr=True, undecodable_is_leak=(var == "scanned"))
            for k in tot:
                tot[k] += len(a[k])
            kept += a["kept_revisions"]
            st[0] += len(set().union(*[a[k] for k in tot]))
            for t, w in list(a["where"].items())[:3]:
                ctx.note(f"{var} leak '{t}' in {w[0]}")
            ia, ib = U.render(inp, 1, 150), U.render(r.out, 1, 150)
            for lab, val in PII:
                # only the value part is required to be covered: the label may stay
                bx = boxes[lab]
                vx0 = bx[0] + 7.2 * (len(lab) + 2)
                st[2] += R.region_changed(ia, ib, [vx0, bx[1], bx[2], bx[3]], 150, 0.25)
    scores, extra = [], {}
    for var, (lk, n, hit) in stats.items():
        if not n:
            continue
        recall, rate = hit / n, lk / n
        scores.append(min(recall, 1.0 - rate))
        extra[f"pii_recall_{var}"] = recall
        extra[f"leak_rate_{var}"] = rate
    return ctx.finish("pii_score", min(scores) if scores else None,
                      {**extra, "leaked_text_layer": tot["text_layer"], "leaked_ocr": tot["ocr"], "leaked_objects": tot["objects"],
                       "leaked_embedded_images": tot["embedded_images"], "leaked_earlier_revisions": tot["revisions"],
                       "kept_revisions": kept, "values": stats["text"][1], "variants": 2})
