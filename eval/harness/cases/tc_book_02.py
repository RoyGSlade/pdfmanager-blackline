"""TC-BOOK-02: end-of-line hyphens joined, real hyphens kept; OOV rate before/after against the system word list."""
import re
from .. import recipes as R, metrics as M, pdfutil as U

GOAL, TC = "BOOK-02", "TC-BOOK-02"


def oov_rate(text: str) -> float | None:
    from pathlib import Path
    wl = Path("/usr/share/dict/american-english")
    if not wl.exists():
        return None
    words = {w.strip().lower() for w in wl.read_text(errors="ignore").splitlines()}
    toks = [t for t in re.findall(r"[A-Za-z]{3,}", text)]
    return sum(t.lower() not in words and t.lower().rstrip("s") not in words for t in toks) / len(toks) if toks else None


def run(ctx):
    good, total, oa, ob = [], 0, [], []
    for f in R.gt_files(ctx, "hyphenation"):
        items = f["items"]
        pages = R.limit_pages(R.pages_of(items), 20)
        sub, mp = ctx.subset(f["filename"], pages, strip_text=False)
        r = ctx.cli("BOOK-02", sub, pages=len(pages), tag=f["filename"][:20])
        text = U.read_text_output(r.out)
        before = "\n".join(U.text_layer_pages(sub))
        oa.append(oov_rate(text)); ob.append(oov_rate(before))
        low = text.lower()
        for it in items:
            joined = it["joined"].lower()
            if it["hyphen_type"] == "true":
                ok = joined in low
            else:
                frag = (it.get("fragment") or "").rstrip("-").lower()
                nxt = (it.get("next_fragment") or "").lower()
                split_left = bool(frag and nxt and re.search(re.escape(frag) + r"-\s+" + re.escape(nxt), low))
                ok = bool(re.search(r"\b" + re.escape(joined) + r"\b", low)) and not split_left
            good.append(1.0 if ok else 0.0)
    sec = {"hyphen_sites": len(good)}
    if R.mean(oa) is not None:
        sec["oov_after"], sec["oov_before"] = R.mean(oa), R.mean(ob)
    return ctx.finish("clean_word_rate", R.mean(good), sec)
