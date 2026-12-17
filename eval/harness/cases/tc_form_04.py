"""TC-FORM-04: synthetic SSN/EIN/account numbers injected into IRS forms; redact. Three separate leak checks (text layer,
OCR re-read, every object of the file via pikepdf) plus a kept-earlier-revisions check must find nothing."""
from .. import recipes as R, pdfutil as U, formutil as F, metrics as M
from ..leakcheck import audit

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
        ops = "q BT /HarnessF 12 Tf 0 g\n"
        for i, (lab, val) in enumerate(PII):
            ops += f"1 0 0 1 30 {h - 14 * (i + 1) - 4} Tm ({lab}: {val}) Tj\n"
        ops += "ET Q"
        stream = pdf.make_stream(ops.encode())
        old = pg.Contents
        pg.Contents = pikepdf.Array([stream] + (list(old) if isinstance(old, pikepdf.Array) else [old]))
        pdf.save(str(dst))
    boxes = {}
    # box of the whole "LABEL: value" line from the top 14*n points
    for i, (lab, val) in enumerate(PII):
        boxes[lab] = [28, 14 * i + 2, 30 + 7.2 * len(f"{lab}: {val}") + 4, 14 * (i + 1) + 4]
    return boxes


def run(ctx):
    leak_t = leak_o = leak_x = leak_r = kept = leak_any = n = hit = 0
    for name in FILES:
        src = ctx.pdf(name)
        flat = ctx.outdir / f"pii-{name}"
        boxes = inject(src, flat)
        r = ctx.cli("FORM-04", flat, pages=1, tag=name[:12])
        values = [v for _, v in PII]
        a = audit(r.out, values, pages=[1], ocr=True)
        leak_t += len(a["text_layer"]); leak_o += len(a["ocr"]); leak_x += len(a["objects"]); leak_r += len(a["revisions"])
        kept += a["kept_revisions"]
        leak_any += len(a["text_layer"] | a["ocr"] | a["objects"] | a["revisions"])
        n += len(values)
        for t, w in list(a["where"].items())[:3]:
            ctx.note(f"leak '{t}' in {w[0]}")
        a, b = U.render(flat, 1, 150), U.render(r.out, 1, 150)
        for lab, val in PII:
            # only the value part is required to be covered: the label may stay
            bx = boxes[lab]
            vx0 = bx[0] + 7.2 * (len(lab) + 2)
            hit += R.region_changed(a, b, [vx0, bx[1], bx[2], bx[3]], 150, 0.25)
    recall = hit / n if n else None
    leak_rate = leak_any / n if n else 1.0
    return ctx.finish("pii_score", None if recall is None else min(recall, 1.0 - leak_rate),
                      {"pii_recall": recall, "leak_rate": leak_rate, "leaked_text_layer": leak_t, "leaked_ocr": leak_o,
                       "leaked_objects": leak_x, "leaked_earlier_revisions": leak_r, "kept_revisions": kept, "values": n})
