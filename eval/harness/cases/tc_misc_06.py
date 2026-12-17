"""TC-MISC-06: generated HTML index viewer in headless Chromium: zero console errors, instant filter, valid page links."""
import re
import time
from pathlib import Path
from .. import formutil as F
from ..core import Failed

GOAL, TC = "MISC-06", "TC-MISC-06"
FILES = ["catalograreoldv05healgoog_1916-01-01.pdf", "sim_dial_1918_64_index_1918-01-01.pdf"]


def run(ctx):
    from playwright.sync_api import sync_playwright
    errors = 0
    filter_ok = []
    links_ok = links_n = 0
    for name in FILES:
        src = ctx.pdf(name)
        pages = ctx.page_count(src)
        r = ctx.cli("MISC-06", src, pages=pages, tag=ctx.tag(name, 12))
        with sync_playwright() as pw:
            b = F.launch_chromium(pw)
            pg = b.new_page()
            errs = []
            reqs = []
            pg.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
            pg.on("pageerror", lambda e: errs.append(str(e)))
            pg.on("request", lambda q: reqs.append(q.url) if not q.url.startswith(("file:", "data:", "blob:")) else None)
            pg.goto(r.out.resolve().as_uri())
            pg.wait_for_timeout(500)
            errors += len(errs) + len(reqs)
            box = pg.query_selector("input[type=search], input[type=text], input:not([type])")
            if box is None:
                filter_ok.append(0)
            else:
                before = pg.evaluate("document.body.innerText.length")
                t0 = time.monotonic()
                box.fill("zzzzqqqq")
                pg.wait_for_timeout(100)
                after = pg.evaluate("document.body.innerText.length")
                box.fill("")
                filter_ok.append(1 if after < before and time.monotonic() - t0 < 2.0 else 0)
            anchors = pg.evaluate("Array.from(document.querySelectorAll('a[href]')).slice(0,200).map(a=>a.getAttribute('href'))")
            ids = set(pg.evaluate("Array.from(document.querySelectorAll('[id]')).map(e=>e.id)"))
            for h in anchors[:100]:
                links_n += 1
                if h.startswith("#"):
                    links_ok += h[1:] in ids
                else:
                    m = re.search(r"(?:#page=|[?&]page=)(\d+)", h)
                    links_ok += bool(m) and 1 <= int(m.group(1)) <= pages
            b.close()
    return ctx.finish("link_validity", links_ok / links_n if links_n else 0.0,
                      {"console_errors": errors, "filter_ok": min(filter_ok) if filter_ok else 0, "links_checked": links_n})
