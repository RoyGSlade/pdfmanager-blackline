"""Form helpers: independent field-box reading, flattening of fillable IRS forms, browser round trip (pdf.js in Chromium)."""
from __future__ import annotations
import base64
import contextlib
import functools
import http.server
import json
import os
import shutil
import socketserver
import threading
from pathlib import Path

from .core import ROOT

PDFJS = ROOT / "node_modules/pdfjs-dist/build"


def _inh(obj, key):
    while obj is not None:
        v = obj.get(key)
        if v is not None:
            return v
        obj = obj.get("/Parent")
    return None


def field_boxes(pdf: Path) -> list[dict]:
    """Widgets of a PDF: [{page, box:[x0,y0,x1,y1] top-left points, type: text|checkbox|choice|button, name}]."""
    from pypdf import PdfReader
    r = PdfReader(str(pdf), strict=False)
    out = []
    for pi, page in enumerate(r.pages, 1):
        mb = page.mediabox
        top = float(mb.top)
        left = float(mb.left)
        for a in page.get("/Annots") or []:
            a = a.get_object()
            if a.get("/Subtype") != "/Widget":
                continue
            ft = _inh(a, "/FT")
            ff = int(_inh(a, "/Ff") or 0)
            rect = [float(x) for x in a["/Rect"]]
            x0, x1 = sorted((rect[0], rect[2]))
            y0, y1 = sorted((rect[1], rect[3]))
            t = "text" if ft == "/Tx" else "choice" if ft == "/Ch" else "button"
            if ft == "/Btn":
                t = "button" if ff & 65536 else "checkbox"
            out.append({"page": pi, "box": [x0 - left, top - y1, x1 - left, top - y0], "type": t, "name": str(_inh(a, "/T") or "")})
    return out


def flatten_form(src: Path, dst: Path) -> None:
    """Make a flat copy of a fillable form: drop AcroForm, XFA and every widget annotation."""
    import pikepdf
    with pikepdf.open(str(src)) as pdf:
        if "/AcroForm" in pdf.Root:
            del pdf.Root["/AcroForm"]
        for page in pdf.pages:
            if "/Annots" in page:
                keep = [a for a in page.Annots if a.get("/Subtype") != "/Widget"]
                if keep:
                    page.Annots = pikepdf.Array(keep)
                else:
                    del page["/Annots"]
        pdf.save(str(dst))


def acroform_report(pdf: Path) -> dict:
    """valid: AcroForm present with /Fields, no XFA; fields: widget count; overlaps: pairs of widgets on a page overlapping > 5% IoU."""
    import pikepdf
    from .metrics import iou
    try:
        with pikepdf.open(str(pdf)) as p:
            af = p.Root.get("/AcroForm")
            valid = af is not None and "/Fields" in af and len(af.Fields) > 0 and "/XFA" not in af
    except Exception:
        return {"valid": False, "fields": 0, "overlaps": 0}
    boxes = field_boxes(pdf)
    ov = 0
    for pg in {b["page"] for b in boxes}:
        bs = [b["box"] for b in boxes if b["page"] == pg]
        for i in range(len(bs)):
            for j in range(i + 1, len(bs)):
                if iou(bs[i], bs[j]) > 0.05:
                    ov += 1
    return {"valid": bool(valid), "fields": len(boxes), "overlaps": ov}


def fill_with_pypdf(src: Path, dst: Path, limit: int = 60) -> dict[str, str]:
    """Fill text fields of a fillable PDF with unmistakable synthetic tokens. Returns {field_name: value}."""
    from pypdf import PdfReader, PdfWriter
    r = PdfReader(str(src), strict=False)
    w = PdfWriter(clone_from=r)
    values = {}
    n = 0
    for page in w.pages:
        names = {}
        for a in page.get("/Annots") or []:
            a = a.get_object()
            if a.get("/Subtype") == "/Widget" and _inh(a, "/FT") == "/Tx" and not (int(_inh(a, "/Ff") or 0) & (1 << 25)):
                names[str(a.get("/T"))] = a
        for name in list(names)[: max(0, limit - n)]:
            n += 1
            v = f"ZQX{n:03d}"
            values[name] = v
        if names:
            with contextlib.suppress(Exception):
                w.update_page_form_field_values(page, {k: values[k] for k in names if k in values}, auto_regenerate=False)
    with open(dst, "wb") as f:
        w.write(f)
    return values


# ---------------------------------------------------------------- browser round trip
def launch_chromium(pw):
    """Headless Chromium from an already-installed build (no downloads): PDFM_CHROMIUM, ms-playwright cache, system Chrome."""
    cands = [os.environ.get("PDFM_CHROMIUM", "")]
    cands += sorted(str(p) for p in (Path.home() / ".cache/ms-playwright").glob("chromium-*/chrome-linux64/chrome"))[::-1]
    cands += ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"]
    for c in cands:
        if c and Path(c).exists():
            return pw.chromium.launch(executable_path=c, args=["--no-sandbox"])
    return pw.chromium.launch()


_PAGE = """<!doctype html><meta charset=utf-8><body><script type=module>
import * as pdfjs from './pdf.mjs';
pdfjs.GlobalWorkerOptions.workerSrc = './pdf.worker.mjs';
window.errors = [];
window.addEventListener('error', e => window.errors.push(String(e.message)));
let doc;
window.openDoc = async (url) => {
  doc = await pdfjs.getDocument({url, enableXfa: false}).promise;
  const info = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    for (const a of await page.getAnnotations()) {
      if (a.subtype !== 'Widget' || a.readOnly) continue;
      info.push({id: a.id, name: a.fieldName, type: a.fieldType, checkBox: !!a.checkBox, radio: !!a.radioButton, push: !!a.pushButton, page: i});
    }
  }
  return info;
};
window.fillAndSave = async (values) => {
  for (const [id, v] of Object.entries(values)) doc.annotationStorage.setValue(id, {value: v});
  const bytes = await doc.saveDocument();
  let s = ''; const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  return btoa(s);
};
window.ready = true;
</script>"""


@contextlib.contextmanager
def static_server(root: Path):
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(root))
    handler.log_message = lambda *a, **k: None  # type: ignore
    class Q(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a, **k):
            pass
    h = functools.partial(Q, directory=str(root))
    with socketserver.TCPServer(("127.0.0.1", 0), h) as srv:
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        try:
            yield srv.server_address[1]
        finally:
            srv.shutdown()


def browser_roundtrip(pdf: Path, workdir: Path, max_text: int = 60, max_checks: int = 20) -> dict:
    """Open pdf in headless Chromium with pdf.js, set synthetic values on its widgets, save, return
    {'saved': Path, 'plan': {fieldName: value}, 'checks': [names], 'errors': [...]}."""
    from playwright.sync_api import sync_playwright
    site = workdir / "site"
    site.mkdir(parents=True, exist_ok=True)
    for n in ("pdf.mjs", "pdf.worker.mjs"):
        dst = site / n
        if not dst.exists():
            shutil.copy(PDFJS / n, dst)
    (site / "index.html").write_text(_PAGE)
    shutil.copy(pdf, site / "target.pdf")
    with static_server(site) as port, sync_playwright() as pw:
        b = launch_chromium(pw)
        pg = b.new_page()
        errs: list[str] = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.goto(f"http://127.0.0.1:{port}/index.html")
        pg.wait_for_function("window.ready === true", timeout=30000)
        info = pg.evaluate("openDoc('target.pdf')")
        values, plan, checks = {}, {}, []
        nt = nc = 0
        for f in info:
            if f["push"] or not f["name"]:
                continue
            if f["type"] == "Tx" and nt < max_text:
                nt += 1
                v = f"ZQX{nt:03d}"
                values[f["id"]] = v
                plan[f["name"]] = v
            elif f["type"] == "Btn" and f["checkBox"] and nc < max_checks:
                nc += 1
                values[f["id"]] = True
                checks.append(f["name"])
        b64 = pg.evaluate("(v) => fillAndSave(v)", values)
        b.close()
    saved = workdir / "saved.pdf"
    saved.write_bytes(base64.b64decode(b64))
    return {"saved": saved, "plan": plan, "checks": checks, "errors": errs, "widgets": len(info)}


def read_back(saved: Path, plan: dict[str, str], checks: list[str]) -> tuple[int, int]:
    """Return (matched, total) values by fully qualified or partial field name."""
    from pypdf import PdfReader
    r = PdfReader(str(saved), strict=False)
    got = {}
    for name, f in (r.get_fields() or {}).items():
        got[name] = f.get("/V")
        got.setdefault(name.split(".")[-1], f.get("/V"))
    ok = 0
    for name, v in plan.items():
        gv = got.get(name, got.get(name.split(".")[-1]))
        ok += str(gv) == v
    for name in checks:
        gv = got.get(name, got.get(name.split(".")[-1]))
        ok += gv is not None and str(gv) not in ("/Off", "Off", "")
    return ok, len(plan) + len(checks)
