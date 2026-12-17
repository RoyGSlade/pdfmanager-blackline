"""TC-BOOK-02: de-hyphenation. Sheet metric: de-hyphenation precision + spellcheck OOV rate; anchor 5 is >=97% clean words.

Scored (reviewer round 1): clean_word_rate = share of ground-truth words (transcribed passages, word level, case and
punctuation ignored, true hyphens kept inside a word) that the cleaned output reproduces, aligned with jiwer after locating
the passage in the output. Hyphen-site accuracy over the soft/true items is reported as a secondary metric; the score is
capped at 4 when any ground-truth soft hyphen is left unjoined (cap in bands.json on `unjoined_soft`). OOV rate is reported.
Ground truth shape (same schema for thin and rich keys): items (hyphen sites) and an optional file-level `passages`
[{id, page, text}] holding the printed running text as it must read after cleaning. A file with no passages falls back to
scoring the `joined` word of each item as its ground-truth word list (LOW-N)."""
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


def words(s: str) -> list[str]:
    """Word tokens: lower case, punctuation dropped, a hyphen or apostrophe inside a word is kept."""
    return re.findall(r"[a-z0-9]+(?:['-][a-z0-9]+)*", M.norm_text(s, True))


def passage_hits(passage: str, text: str) -> tuple[int, int]:
    """(ground-truth words reproduced, ground-truth words) for one transcribed passage against the cleaned output."""
    import jiwer
    ref = words(passage)
    if not ref:
        return 0, 0
    norm = M.norm_text(text)
    loc = M.locate(passage, norm, 50.0)
    if loc is None:
        return 0, len(ref)
    pad = max(40, len(passage) // 10)
    hyp = words(norm[max(0, loc[0] - pad):loc[1] + pad])
    if not hyp:
        return 0, len(ref)
    out = jiwer.process_words(" ".join(ref), " ".join(hyp))
    return int(out.hits), len(ref)


def item_word_hits(items: list[dict], text: str) -> tuple[int, int]:
    """Fallback for a file without passages: the `joined` word of every hyphen site must appear whole in the output."""
    have = set(words(text))
    ref = [w for it in items for w in words(it["joined"])[:1]]
    return sum(w in have for w in ref), len(ref)


def site_results(items: list[dict], text: str) -> tuple[list[float], int]:
    """Per-site 1/0 (joined and not left split; true hyphens kept) and the number of soft hyphens left unjoined."""
    low = text.lower()
    good, unjoined = [], 0
    for it in items:
        joined = it["joined"].lower()
        if it["hyphen_type"] == "true":
            ok = joined in low
        else:
            frag = (it.get("fragment") or "").rstrip("-").lower()
            nxt = (it.get("next_fragment") or "").lower()
            found = bool(re.search(r"\b" + re.escape(joined) + r"\b", low))
            # review round 2: a soft hyphen is also unjoined when its first fragment still ends in "-" in the output and the
            # whole word is nowhere to be found (the next fragment may have been displaced by a reading-order slip: "dis-No one")
            split_left = bool(frag and nxt and re.search(re.escape(frag) + r"-\s+" + re.escape(nxt), low)) or \
                bool(frag and not found and re.search(r"\b" + re.escape(frag) + r"-", low))
            unjoined += split_left
            ok = found and not split_left
        good.append(1.0 if ok else 0.0)
    return good, unjoined


def run(ctx):
    hits = total = unjoined = 0
    sites: list[float] = []
    oa, ob = [], []
    with_passages = 0
    for f in R.gt_files(ctx, "hyphenation"):
        items, passages = f["items"], f.get("passages", [])
        pages = sorted(set(R.pages_of(items)) | {p["page"] for p in passages})[:30]
        sub, mp = ctx.subset(f["filename"], pages, strip_text=False)
        r = ctx.cli("BOOK-02", sub, pages=len(pages), tag=ctx.tag(f["filename"], 20))
        text = U.read_text_output(r.out)
        before = "\n".join(U.text_layer_pages(sub))
        oa.append(oov_rate(text)); ob.append(oov_rate(before))
        if passages:
            with_passages += 1
            for p in passages:
                h, t = passage_hits(p["text"], text)
                hits += h; total += t
        else:
            h, t = item_word_hits(items, text)
            hits += h; total += t
        good, un = site_results(items, text)
        sites += good
        unjoined += un
    if with_passages < len(R.gt_files(ctx, "hyphenation")):
        ctx.note("some files have no transcribed passages: scored on hyphen-site words (thin key)")
    sec = {"words": total, "hyphen_sites": len(sites), "hyphen_site_accuracy": R.mean(sites), "unjoined_soft": unjoined,
           "files_with_passages": with_passages}
    if R.mean(oa) is not None:
        sec["oov_after"], sec["oov_before"] = R.mean(oa), R.mean(ob)
    return ctx.finish("clean_word_rate", hits / total if total else None, sec, n=total)
