"""Review round 6d: a page that had no usable text in the input owes nothing ("a page that had no usable text and gains a reading is not a loss").
Generated fixtures only. The cap for destroyed real text stays as it was (round 6c)."""
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from harness import core, textfix as TF, textsurvival as T   # noqa: E402

BANDS = core.load_bands()
SENT = "the harbor council approved the new ledger for river street today".split()


def make_pdf(path: Path, pages: list[list[str]]):
    """One text page per entry (visible Helvetica words, 10 per line)."""
    import pikepdf
    pdf = pikepdf.new()
    helv = pdf.make_indirect(pikepdf.Dictionary(Type=pikepdf.Name.Font, Subtype=pikepdf.Name.Type1, BaseFont=pikepdf.Name.Helvetica))
    for words in pages:
        lines = [" ".join(words[i:i + 8]) for i in range(0, len(words), 8)]
        ops = ["BT /F1 12 Tf 14 TL 40 740 Td"] + [f"({l.replace('(', '').replace(')', '').replace(chr(92), '')}) Tj T*" for l in lines] + ["ET"]
        page = pdf.add_blank_page(page_size=(612, 792))
        page.Contents = pdf.make_stream("\n".join(ops).encode())
        page.Resources = pikepdf.Dictionary(Font=pikepdf.Dictionary(F1=helv))
    pdf.save(str(path))


def real_text(n):
    return [SENT[i % len(SENT)] for i in range(n)]


def test_rule_real_words_and_usable_pages():
    assert T.is_real_word("harbor") and T.is_real_word("1200") and T.is_real_word("été") and T.is_real_word("by")
    assert not T.is_real_word("x") and not T.is_real_word("xqzv") and not T.is_real_word("l1") and not T.is_real_word("n7k3z")
    assert not T.is_real_word("q8r2t")             # no vowel
    assert T.has_usable_text(real_text(40))
    assert not T.has_usable_text([])
    assert not T.has_usable_text(["xqzv", "tltl", "ll", "rn", "iii", "mmm", "nnn", "ssss"])   # junk layer


def test_boundary_of_real_word_count_and_share():
    two = ["harbor", "council"]
    three = two + ["ledger"]
    assert not T.has_usable_text(two) and T.has_usable_text(three)                    # 2 real words: no, 3: yes
    assert T.has_usable_text(three + ["xqzv", "tltl", "rn"])                         # 3 of 6 = 50 %: usable
    assert not T.has_usable_text(three + ["xqzv", "tltl", "rn", "ssss"])             # 3 of 7 < 50 %: junk


def test_junk_page_that_gains_a_reading_is_not_a_loss(tmp_path):
    src, out = tmp_path / "in.pdf", tmp_path / "out.pdf"
    junk = ["xqzv", "tltl", "rn", "ssss", "mmm", "nnn", "l1", "iii", "ppp", "kkk"]
    make_pdf(src, [junk, []])                       # page 1: junk layer, page 2: nothing at all
    make_pdf(out, [real_text(60), real_text(60)])   # the tool wrote a reading of both
    s = T.survival(src, out)
    assert s["words"] == 0 and s["lost"] == 0 and s["lost_share"] == 0.0
    assert s["pages_no_usable"] == 2 and s["words_no_usable"] == len(junk)
    # a junk layer that simply disappears is not a loss either
    make_pdf(out, [[], []])
    assert T.survival(src, out)["lost"] == 0


def test_real_text_that_is_lost_is_still_counted(tmp_path):
    src, out = tmp_path / "in.pdf", tmp_path / "out.pdf"
    make_pdf(src, [real_text(60), ["xqzv", "tltl", "rn", "ssss"]])
    make_pdf(out, [[], real_text(60)])              # page 1's real text is gone; page 2 (junk) gained a reading
    s = T.survival(src, out)
    assert s["words"] == 60 and s["lost"] == 60 and s["lost_share"] == 1.0 and s["pages_no_usable"] == 1


def test_mixed_document_pools_only_usable_pages(tmp_path):
    src, out = tmp_path / "in.pdf", tmp_path / "out.pdf"
    make_pdf(src, [real_text(50), ["xqzv", "tltl"] * 5, real_text(50)])
    make_pdf(out, [real_text(50), real_text(30), real_text(40)])      # page 3 loses 10 of 50
    s = T.survival(src, out)
    assert (s["words"], s["lost"], s["pages_no_usable"]) == (100, 10, 1)
    p = T.pooled([s, s])
    assert p["pages_no_usable"] == 2 and p["words"] == 200 and p["lost"] == 20


def test_zero_word_pages_behave_as_before(tmp_path):
    src = tmp_path / "in.pdf"
    TF.make_text_scan(src, 2, 0.0, hidden_text=False)
    out = tmp_path / "o.pdf"
    TF.make_text_scan(out, 2, 0.0, hidden_text=False)
    s = T.survival(src, out)
    assert s["words"] == 0 and s["lost"] == 0 and s["lost_share"] == 0.0 and s["worst_page_share"] == 0.0


def test_the_generated_scan_fixture_counts_as_usable(tmp_path):
    p = tmp_path / "s.pdf"
    TF.make_text_scan(p, 2, 0.0)
    assert all(T.has_usable_text(pg) for pg in T.pdf_pages(p))
    empty = tmp_path / "e.pdf"
    TF.make_text_scan(empty, 2, 0.0, hidden_text=False)
    assert T.survival(p, empty)["lost_share"] > 0.99      # round 6c behaviour kept


def _record(tmp_path, src, out, goal="MAN-05"):
    ctx = core.Ctx("t", tmp_path / "corpus", BANDS, gt_dir=tmp_path / "gt", cache=tmp_path / "cache", results_dir=tmp_path / "res")
    ctx.begin(goal, "TC-" + goal)
    ctx.survival.append(T.survival(src, out))
    ctx.work(True, "stand-in tool ran")
    value = float(BANDS[goal]["thresholds"][max(BANDS[goal]["thresholds"], key=int)])
    return ctx.finish(BANDS[goal]["metric"], value, {"n": 50}, n=50)


def test_cap_path_junk_not_capped_real_loss_capped(tmp_path):
    junk_in, real_in, out = tmp_path / "j.pdf", tmp_path / "r.pdf", tmp_path / "o.pdf"
    make_pdf(junk_in, [["xqzv", "tltl", "rn", "ssss"], ["ppp", "kkk"]])
    make_pdf(real_in, [real_text(60), real_text(60)])
    make_pdf(out, [real_text(60), real_text(60)])
    ok = _record(tmp_path, junk_in, out)
    assert ok.score == 5 and ok.secondary["text_pages_no_usable_input"] == 2 and ok.secondary["text_lost_share"] == 0.0
    assert "cap text_lost_share" not in ok.notes
    make_pdf(out, [[], []])
    bad = _record(tmp_path, real_in, out)
    assert bad.score == 2 and "cap text_lost_share>0.02" in bad.notes and "text_pages_no_usable_input" not in bad.secondary
