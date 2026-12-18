"""TC-BOOK-04: DOCX: heading hierarchy vs ground truth, structure, python-docx opens, LibreOffice renders."""
import subprocess
from pathlib import Path
from .. import recipes as R, metrics as M

GOAL, TC = "BOOK-04", "TC-BOOK-04"


def docx_headings(path: Path):
    import docx
    d = docx.Document(str(path))
    heads, paras = [], 0
    for p in d.paragraphs:
        name = (p.style.name or "") if p.style is not None else ""
        if name.lower().startswith("heading") or name.lower() == "title":
            digits = "".join(c for c in name if c.isdigit())
            heads.append((int(digits) if digits else 1, p.text.strip()))
        elif p.text.strip():
            paras += 1
    return heads, paras


def libreoffice_ok(path: Path, outdir: Path) -> bool:
    try:
        cp = subprocess.run(["soffice", "--headless", "--convert-to", "pdf", "--outdir", str(outdir), str(path)],
                            capture_output=True, text=True, timeout=240, stdin=subprocess.DEVNULL)
        return cp.returncode == 0 and (outdir / (path.stem + ".pdf")).exists()
    except Exception:
        return False


def run(ctx):
    scores, valid, structure = [], [], []
    for f in R.gt_files(ctx, "headings"):
        items = [i for i in f["items"]]
        pages = R.limit_pages(R.pages_of(items), 60)
        sub, mp = ctx.subset(f["filename"], pages)
        r = ctx.cli("BOOK-04", sub, pages=len(pages), tag=ctx.tag(f["filename"], 20))
        try:
            heads, paras = docx_headings(r.out)
            ok = True
        except Exception as e:
            ok, heads, paras = False, [], 0
            ctx.note(f"docx unreadable: {type(e).__name__}")
        lo = ok and libreoffice_ok(r.out, ctx.outdir / "lo")
        valid.append(1 if ok and lo else 0)
        for it in items:
            from rapidfuzz import fuzz
            cands = [(fuzz.ratio(M.norm_text(it["title"], True), M.norm_text(t, True)), lvl) for lvl, t in heads]
            sc, lvl = max(cands, default=(0, 0))
            scores.append(0.0 if sc < 85 else (1.0 if lvl == it["level"] else 0.5))
        structure.append(min(1.0, paras / max(1, 3 * len(heads))) if heads else 0.0)
    h, s = R.mean(scores), R.mean(structure)
    return ctx.finish("docx_fidelity", None if h is None else 0.7 * h + 0.3 * (s or 0.0),
                      {"heading_score": h, "structure_score": s, "docx_valid": min(valid) if valid else 0}, n=len(scores))
