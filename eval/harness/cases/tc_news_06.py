"""TC-NEWS-06: batch CLI over five newspapers: exit code, non-empty outputs, determinism, seconds per page."""
from .. import recipes as R
from ..batchcheck import batch_run, pipeline_text_report, stripped_run

GOAL, TC = "NEWS-06", "TC-NEWS-06"
FILES = ["hawaiian-gazette-1896-11-27_1896-11-27.pdf", "hawaiian-gazette-1902-03-18_1902-03-18.pdf",
         "portsmouth-daily-times-1894-06-27_1894-06-27.pdf", "portsmouth-daily-times-1895-05-15_1895-05-15.pdf",
         "portsmouth-daily-times-1895-06-12_1895-06-12.pdf"]


def run(ctx):
    res = batch_run(ctx, "NEWS-06", FILES, normalize=False)
    ctx.note(f"exit={res['rc']} outputs={res['produced']}/{len(FILES)} pages={res['pages']}")
    sec = {}
    rep = pipeline_text_report(res["outdir"])       # review round 6e: where the text came from, from the pipeline's own report
    ctx.note(rep["sentence"])
    if rep["known"]:
        sec.update(ocr_pages=rep["ocr"], text_layer_pages=rep["text_layer"], pages_total=rep["pages"])
        if rep["replaced"] is not None:
            sec["pages_replaced"] = rep["replaced"]
    st = stripped_run(ctx, "NEWS-06", FILES)         # secondary run, text layer stripped; never changes the official score
    if st is not None:
        sec.update(stripped_s_per_page=round(st["sec_per_page"], 3), stripped_completed=round(st["completion"], 3), stripped_exit=st["rc"])
        if st["report"]["known"]:
            sec["stripped_ocr_pages"] = st["report"]["ocr"]
        ctx.note(f"secondary run, text layer stripped: {st['sec_per_page']:.2f} s/page, completed {st['completion']:.0%}; {st['report']['sentence']} (not scored)")
    comp = res["completion"] * (0.5 if res["rc"] != 0 else 1.0)
    return ctx.finish("completion_rate", comp, {"nonempty_rate": res["nonempty"], "deterministic": 1 if res["deterministic"] else 0,
                                                 "sec_per_page": res["sec_per_page"], **sec}, n=len(FILES))
