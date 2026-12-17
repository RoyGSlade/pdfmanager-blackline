"""TC-NEWS-06: batch CLI over five newspapers: exit code, non-empty outputs, determinism, seconds per page."""
from .. import recipes as R
from ..batchcheck import batch_run

GOAL, TC = "NEWS-06", "TC-NEWS-06"
FILES = ["hawaiian-gazette-1896-11-27_1896-11-27.pdf", "hawaiian-gazette-1902-03-18_1902-03-18.pdf",
         "portsmouth-daily-times-1894-06-27_1894-06-27.pdf", "portsmouth-daily-times-1895-05-15_1895-05-15.pdf",
         "portsmouth-daily-times-1895-06-12_1895-06-12.pdf"]


def run(ctx):
    res = batch_run(ctx, "NEWS-06", FILES, normalize=False)
    ctx.note(f"exit={res['rc']} outputs={res['produced']}/{len(FILES)} pages={res['pages']}")
    comp = res["completion"] * (0.5 if res["rc"] != 0 else 1.0)
    return ctx.finish("completion_rate", comp, {"nonempty_rate": res["nonempty"], "deterministic": 1 if res["deterministic"] else 0,
                                                 "sec_per_page": res["sec_per_page"]}, n=len(FILES))
