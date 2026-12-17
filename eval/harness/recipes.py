"""Reusable test recipes. Test modules in cases/ call these with their goal's settings.
Every recipe returns a Record through ctx.finish, or raises Blocked/NoGT/Failed."""
from __future__ import annotations
import json
import numpy as np
import re
import statistics
from pathlib import Path

from . import metrics as M
from . import pdfutil as U
from .core import Ctx, Failed, NoGT, Blocked, Record


def mean(xs):
    xs = [x for x in xs if x is not None]
    return sum(xs) / len(xs) if xs else None


def gt_files(ctx: Ctx, kind: str | None = None, min_items: int = 1):
    d = ctx.gt(min_items=min_items)
    if kind and d["kind"] != kind:
        raise NoGT(f"ground truth kind is {d['kind']}, expected {kind}")
    return d["files"]


def pages_of(items, default=None):
    ps = set()
    for it in items:
        if "page" in it:
            ps.add(it["page"])
        for p in it.get("pages", []) if isinstance(it.get("pages"), list) else []:
            ps.add(p)
    return sorted(ps) or (default or [1])


def limit_pages(pages: list[int], n: int) -> list[int]:
    return pages[:n]


# ---------------------------------------------------------------- OCR text recipes
def ocr_text_for(ctx: Ctx, key: str, fname: str, items, strip=True, cap_pages=12, **fmt):
    pages = limit_pages(pages_of(items), cap_pages)
    sub, mp = ctx.subset(fname, pages, strip_text=strip)
    r = ctx.cli(key, sub, pages=len(pages), tag=Path(fname).stem[:24], **fmt)
    return U.read_text_output(r.out), mp, sub


def snippet_cer(ctx: Ctx, key: str, kind="snippets", field="text", strip=True) -> Record:
    cers, wers, notfound = [], [], 0
    per_file = {}
    for f in gt_files(ctx, kind):
        items = f["items"]
        text, _, _ = ocr_text_for(ctx, key, f["filename"], items, strip)
        fc = []
        for it in items:
            w = M.window_for(it[field], text, 40)
            if w is None:
                notfound += 1
                c, wr = 1.0, 1.0
            else:
                c, wr = M.cer(it[field], w), M.wer(it[field], w)
            fc.append(c); cers.append(c); wers.append(wr)
        per_file[f["filename"][:22]] = round(mean(fc), 3)
    ctx.note("per-file CER " + json.dumps(per_file))
    return ctx.finish("cer", mean(cers), {"wer": mean(wers), "snippets": len(cers), "not_found": notfound})


# ---------------------------------------------------------------- searchable-text recipes
def norm_tokens(s: str) -> list[str]:
    return re.findall(r"[a-z0-9]+", M.norm_text(s, True))


def find_phrase_box(words: list[dict], phrase: str):
    toks = norm_tokens(phrase)
    if not toks:
        return None
    wt = [(norm_tokens(w["text"]) or [""])[0] if norm_tokens(w["text"]) else "" for w in words]
    n = len(toks)
    for i in range(0, len(wt) - n + 1):
        if all(wt[i + j] == toks[j] for j in range(n)):
            bs = [w["box"] for w in words[i:i + n]]
            return [min(b[0] for b in bs), min(b[1] for b in bs), max(b[2] for b in bs), max(b[3] for b in bs)]
    return None


def phrase_recall(ctx: Ctx, key: str, strip=True, with_boxes=False, cap_pages=10) -> Record:
    hits, total, ious = 0, 0, []
    for f in gt_files(ctx, "phrases"):
        items = f["items"]
        pages = limit_pages(pages_of(items), cap_pages)
        sub, mp = ctx.subset(f["filename"], pages, strip_text=strip)
        r = ctx.cli(key, sub, pages=len(pages), tag=Path(f["filename"]).stem[:24])
        layer = U.text_layer_pages(r.out)
        full = M.norm_text("\n".join(layer), True)
        wcache: dict[int, list] = {}
        for it in items:
            total += 1
            pg = mp.get(it.get("page"))
            hay = M.norm_text(layer[pg - 1], True) if pg and pg <= len(layer) else full
            ok = M.contains_exact(it["text"], hay) or M.contains_exact(it["text"], full)
            hits += bool(ok)
            if with_boxes and ok and it.get("box") and pg:
                if pg not in wcache:
                    wcache[pg] = U.words(r.out, pg)
                pb = find_phrase_box(wcache[pg], it["text"])
                ious.append(M.iou(pb, it["box"]) if pb else 0.0)
    sec = {"phrases": total}
    if with_boxes:
        sec["mean_iou"] = mean(ious) if ious else 0.0
    return ctx.finish("phrase_hit_rate" if with_boxes else "term_recall", hits / total if total else None, sec)


# ---------------------------------------------------------------- reading order
def reading_order(ctx: Ctx, key: str, strip=False, cap_pages=6) -> Record:
    taus, found_n, tot_n, spliced = [], 0, 0, 0
    for f in gt_files(ctx, "reading_order"):
        items = f["items"]
        pages = limit_pages(pages_of(items), cap_pages)
        sub, mp = ctx.subset(f["filename"], pages, strip_text=strip)
        r = ctx.cli(key, sub, pages=len(pages), tag=Path(f["filename"]).stem[:24])
        text = U.read_text_output(r.out)
        for it in items:
            anchors = [a["text"] for a in it["anchors"]]
            tau, found = M.order_tau(anchors, text, 80.0)
            taus.append(tau); found_n += found; tot_n += len(anchors)
            for a in anchors:
                loc = M.locate(a, text, 80.0)
                if loc and loc[2] < 92:
                    spliced += 1
    return ctx.finish("kendall_tau", mean(taus), {"anchors_found": found_n / tot_n if tot_n else 0.0, "splice_rate": spliced / tot_n if tot_n else 0.0, "groups": len(taus), "anchors": tot_n})


# ---------------------------------------------------------------- tables
_MINUS = str.maketrans({"−": "-", "–": "-", "—": "-", " ": " "})


def cell_norm(c: str) -> str:
    return re.sub(r"\s+", "", str(c).translate(_MINUS)).lower()


def num_value(c: str):
    s = re.sub(r"[,\s$%]", "", str(c).translate(_MINUS))
    try:
        return float(s)
    except ValueError:
        return None


def join_header_rows(gt_rows: list[list[str]], header_rows: int) -> list[list[str]]:
    """GT rows with the first `header_rows` rows merged per column (joined with a space) into one header row."""
    if header_rows is None or header_rows < 2 or len(gt_rows) < header_rows:
        return gt_rows
    width = max(len(r) for r in gt_rows[:header_rows])
    joined = [" ".join(p for p in (str(r[c]).strip() if c < len(r) else "" for r in gt_rows[:header_rows]) if p) for c in range(width)]
    return [joined] + gt_rows[header_rows:]


def match_table(gt_rows: list[list[str]], tables: list, numeric=False, header_rows: int = 1):
    """Best extracted table for a GT table. Returns (cells_ok, cells_total, rows_ok, rows_total, col_consistent).
    Review round 4: a header printed on several lines is one header per column. pdfmanager.tables gives `header` as the printed
    header lines joined per column, so against such a table a ground-truth table with `header_rows` > 1 is compared with its
    header rows joined the same way (the cell count shrinks by (header_rows - 1) x columns); line-by-line splits (the
    tool's headerRows, the ground truth's row 0 / row 1) are layout, not content. Tables read from plain CSV/JSON keep the rows as is."""
    from rapidfuzz import fuzz
    best = (0, 0, 0, 0, 0)
    gt_all = gt_rows
    total = sum(len(r) for r in gt_rows)
    for t in tables:
        if not t.rows:
            continue
        gt_rows = join_header_rows(gt_all, header_rows) if getattr(t, "header_joined", False) else gt_all
        total_t = sum(len(r) for r in gt_rows)
        ok = rows_ok = cons = 0
        # review round 2: one-to-one assignment of GT rows to extracted rows that maximises the total row similarity
        # (a greedy pass in GT order let one garbled label take a neighbour's row). A pair needs similarity >= 50 as before,
        # no extracted row is matched twice, and the per-cell rule below is unchanged.
        gjs = [" ".join(map(cell_norm, gr)) for gr in gt_rows]
        ejs = [" ".join(map(cell_norm, er)) for er in t.rows]
        S = np.array([[fuzz.ratio(g, e) for e in ejs] for g in gjs], dtype=float)
        S[S < 50] = 0.0
        pairs = {}
        if S.size:
            from scipy.optimize import linear_sum_assignment
            ri, ci = linear_sum_assignment(-S)
            pairs = {int(i): int(j) for i, j in zip(ri, ci) if S[i, j] >= 50}
        for gi, gr in enumerate(gt_rows):
            if gi not in pairs:
                continue
            k = pairs[gi]
            er = t.rows[k]
            cons += len(er) == len(gr)
            row_ok = 0
            for c, g in enumerate(gr):
                e = er[c] if c < len(er) else ""
                if numeric:
                    a, b = num_value(g), num_value(e)
                    good = (a is not None and b is not None and abs(a - b) < 1e-9) or (a is None and cell_norm(g) == cell_norm(e))
                else:
                    good = cell_norm(g) == cell_norm(e)
                row_ok += good
            ok += row_ok
            rows_ok += row_ok >= 0.9 * len(gr)
        if ok > best[0]:
            best = (ok, total_t, rows_ok, len(gt_rows), cons)
    return best if best[1] else (0, total, 0, len(gt_all), 0)


def table_cells(ctx: Ctx, key: str, metric: str, numeric=False, row_metric=False, strip=False, cap_pages=8, extra=None) -> Record:
    ok = tot = rok = rtot = cons = 0
    for f in gt_files(ctx, "tables"):
        items = f["items"]
        pages = limit_pages(pages_of(items), cap_pages)
        sub, mp = ctx.subset(f["filename"], pages, strip_text=strip)
        r = ctx.cli(key, sub, pages=len(pages), tag=Path(f["filename"]).stem[:24])
        tables = U.load_tables(r.out)
        for it in items:
            a, b, c, d, e = match_table(it["rows"], tables, numeric, it.get("header_rows") or 1)
            ok += a; tot += b; rok += c; rtot += d; cons += e
    if not tot:
        raise NoGT("ground truth tables have no cells")
    val = (rok / rtot) if row_metric else ok / tot
    return ctx.finish(metric, val, {"cell_match": ok / tot, "row_match": rok / rtot if rtot else 0.0, "column_consistency": cons / rtot if rtot else 0.0, "cells": tot, **(extra or {})})


# ---------------------------------------------------------------- redaction helpers
def leak_check(out_pdf: Path, terms: list[str], pages: list[int] | None = None, ocr=True, dpi=200):
    """Return (leaked_terms_text_layer, leaked_terms_ocr)."""
    layer = M.norm_text(" ".join(U.text_layer_pages(out_pdf)) + " " + U.pdftotext(out_pdf), True)
    squash = lambda s: re.sub(r"[\s\-]", "", s)
    ltxt = {t for t in terms if squash(M.norm_text(t, True)) in squash(layer)}
    locr: set = set()
    if ocr:
        from pypdf import PdfReader
        n = len(PdfReader(str(out_pdf), strict=False).pages)
        text = M.norm_text(U.ocr_pdf_pages(out_pdf, pages or list(range(1, n + 1)), dpi), True)
        locr = {t for t in terms if squash(M.norm_text(t, True)) in squash(text)}
    return ltxt, locr


def region_changed(a, b, box_pts, dpi: int, thr=0.3) -> bool:
    """True if >= thr of the pixels in the box differ between two page renders (a before, b after)."""
    import numpy as np
    k = dpi / 72
    x0, y0, x1, y1 = [int(v * k) for v in box_pts]
    ca = np.asarray(a.convert("L").crop((x0, y0, x1, y1)), dtype=np.int16)
    cb = np.asarray(b.convert("L").crop((x0, y0, x1, y1)), dtype=np.int16)
    if ca.size == 0 or ca.shape != cb.shape:
        return False
    return float((abs(ca - cb) > 60).mean()) >= thr


# ---------------------------------------------------------------- ssim
def ssim_pages(a: Path, b: Path, pages: list[int], dpi=150) -> list[float]:
    return [M.ssim_images(U.render(a, p, dpi), U.render(b, p, dpi)) for p in pages]
