"""TC-BOOK-03: TTS lint: noise strings absent, sentences unbroken, footnotes not inside sentences."""
import re
from .. import recipes as R, metrics as M, pdfutil as U

GOAL, TC = "BOOK-03", "TC-BOOK-03"


def lint(text: str) -> dict:
    lines = [l for l in text.splitlines() if l.strip()]
    orphan = sum(bool(re.fullmatch(r"\W{1,3}", l.strip())) for l in lines)
    stray_num = sum(bool(re.fullmatch(r"\d{1,4}", l.strip())) for l in lines)
    paras = [p for p in re.split(r"\n\s*\n", text) if p.strip()]
    unclosed = sum((p.count('"') % 2 == 1) or (p.count("“") != p.count("”")) for p in paras)
    return {"orphan_symbol_lines": orphan, "stray_number_lines": stray_num, "unclosed_quote_paras": unclosed, "paragraphs": len(paras)}


_DASH = re.compile(r"[ \t]*(?:--+|[\u2012-\u2015\u2212])[ \t]*")


def fold(s: str) -> str:
    """Typography folded the same way on both sides (NFKC, curly -> straight quotes, every dash form and the spacing around it -> one space).
    Review round 5: a dash became "-" with no spaces, so "forget\u2014\u2014 Just" (the book) never matched "forget Just" (a reader that did not
    OCR the dash): the first four words differed by a character that is not a sentence break. A dash is now a plain word gap on both sides.
    Newlines are kept (the dash pattern no longer swallows them): unbroken() looks for blank lines and page-number lines between the words."""
    import unicodedata
    s = unicodedata.normalize("NFKC", s).replace("\u00ad", "")
    for a, b in (("\u2019", "'"), ("\u2018", "'"), ("\u201c", '"'), ("\u201d", '"')):
        s = s.replace(a, b)
    return _DASH.sub(" ", s)


def unbroken(sentence: str, text: str) -> bool:
    """First and last four words are found in order with no blank line or page-number line between them.
    Review round 2: both sides are folded the same way, and every occurrence of the opening words is tried (a caption that repeats
    a verse line must not hide the real one); the per-occurrence rule is unchanged."""
    sentence, text = fold(sentence), fold(text)
    toks = sentence.split()
    if len(toks) < 8:
        return sentence.strip() in text
    head = r"\s+".join(map(re.escape, toks[:4]))
    tail = r"\s+".join(map(re.escape, toks[-4:]))
    for m1 in re.finditer(head, text):
        m2 = re.search(tail, text[m1.start():])
        if not m2:
            continue
        span = text[m1.start():m1.start() + m2.end()]
        if "\n\n" not in span and len(span) < 1.5 * len(sentence) + 20 and not re.search(r"\n\s*\d{1,4}\s*\n", span):
            return True
    return False


def leaked(noise: str, text: str) -> bool:
    """Is a noise item (a mark a TTS reader should not meet) present in the output?
    Review round 5: the old test was a substring test over the whole text, so the stanza number "1" matched the poem's own "1880" and a
    "1" can never be absent from a text that carries a date. A short number (up to two digits: a stanza or plate number) is a leak only when
    it stands alone on a line or opens a line before a word ("1" / "1 MOTHER!"); it is not a leak inside a date such as "Mar. 1, 1880".
    Every other item (labels, captions, shelf marks, long numbers) keeps the whole-text match, now on word edges, so "PAGE" is not found in "PAGES"."""
    n = M.norm_text(noise)
    if re.fullmatch(r"\d{1,2}", n):
        return any(re.fullmatch(rf"{n}(?:\s+[^\W\d].*)?", l.strip()) for l in text.splitlines())
    h = M.norm_text(text)
    pat = (r"(?<!\w)" if n[:1].isalnum() else "") + re.escape(n) + (r"(?!\w)" if n[-1:].isalnum() else "")
    return bool(n) and re.search(pat, h) is not None


def run(ctx):
    noise, sent, foot = [], [], []
    lintsum = {"orphan_symbol_lines": 0, "stray_number_lines": 0, "unclosed_quote_paras": 0, "paragraphs": 0}
    for f in R.gt_files(ctx, "tts_lint"):
        items = f["items"]
        pages = R.limit_pages(R.pages_of(items), 20)
        sub, mp = ctx.subset(f["filename"], pages, strip_text=False)
        r = ctx.cli("BOOK-03", sub, pages=len(pages), tag=ctx.tag(f["filename"], 20))
        text = U.read_text_output(r.out)
        for k, v in lint(text).items():
            lintsum[k] += v
        flat = M.norm_text(text)
        windows = []
        for it in items:
            if it["type"] == "noise":
                noise.append(0.0 if leaked(it["text"], text) else 1.0)
            elif it["type"] == "sentence":
                w = M.window_for(it["text"], text, 85)
                sent.append(1.0 if w is not None and M.cer(it["text"], w) < 0.08 and unbroken(it["text"], text) else 0.0)
                if w:
                    windows.append(w)
        for it in items:
            if it["type"] == "footnote":
                body = M.norm_text(it["text"])
                inside = any(body[:40] and body[:40] in w for w in windows)
                foot.append(0.0 if inside else 1.0)
    parts = [x for x in (R.mean(noise), R.mean(sent), R.mean(foot)) if x is not None]
    return ctx.finish("tts_cleanliness", sum(parts) / len(parts) if parts else None,
                      {"noise_free_rate": R.mean(noise), "sentence_integrity": R.mean(sent), "footnote_separation": R.mean(foot), **lintsum}, n=len(noise) + len(sent) + len(foot))
