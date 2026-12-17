"""Pure metric functions. No PDFManager code. Unit-tested on synthetic data in eval/tests."""
from __future__ import annotations
import re
import unicodedata
from typing import Sequence

import numpy as np

_WS = re.compile(r"\s+")


def norm_text(s: str, lower: bool = False) -> str:
    s = unicodedata.normalize("NFKC", s)
    s = s.replace("­", "").replace("’", "'").replace("‘", "'").replace("“", '"').replace("”", '"')
    s = _WS.sub(" ", s).strip()
    return s.lower() if lower else s


def cer(ref: str, hyp: str) -> float:
    """Character error rate, capped to [0, 1] per sample."""
    import jiwer
    ref, hyp = norm_text(ref), norm_text(hyp)
    if not ref:
        return 0.0 if not hyp else 1.0
    if not hyp:
        return 1.0
    return min(1.0, float(jiwer.cer(ref, hyp)))


def wer(ref: str, hyp: str) -> float:
    import jiwer
    ref, hyp = norm_text(ref), norm_text(hyp)
    if not ref:
        return 0.0 if not hyp else 1.0
    if not hyp:
        return 1.0
    return min(1.0, float(jiwer.wer(ref, hyp)))


def locate(needle: str, haystack: str, min_score: float = 50.0, after: int | None = None, near: int | None = None) -> tuple[int, int, float] | None:
    """Best fuzzy window of haystack for needle: (start, end, score 0-100) or None.
    Offsets are into norm_text(haystack), NOT the raw haystack (slice that with norm_text(haystack)).
    Review round 3: equal-score windows are ties and used to be settled by luck (the first one). `after` (an offset the item
    is expected to come after, e.g. the previous step) prefers the first tied window starting at or beyond it; `near` prefers the
    tied window closest to that offset; with neither, the first, as before."""
    from rapidfuzz import fuzz
    needle, haystack = norm_text(needle), norm_text(haystack)
    if not needle or not haystack:
        return None
    al = fuzz.partial_ratio_alignment(needle, haystack)
    if al is None or al.score < min_score:
        return None
    best = (al.dest_start, al.dest_end, float(al.score))
    if after is None and near is None:
        return best
    # rapidfuzz reports one best window, not the first: split around each hit and keep every window that ties the best score
    cands, half = {}, max(1, len(needle) // 2)

    def scan(lo: int, hi: int) -> None:
        if hi - lo < max(1, len(needle) // 2) or len(cands) >= 60:
            return
        w = fuzz.partial_ratio_alignment(needle, haystack[lo:hi])
        if w is None or w.score < best[2] - 1e-9:
            return
        ws = lo + w.dest_start
        cands[ws] = (ws, lo + w.dest_end, float(w.score))
        scan(lo, ws + half)
        scan(ws + half, hi)

    scan(0, len(haystack))
    cands = sorted(cands.values())
    cands = cands or [best]
    if after is not None:
        later = [c for c in cands if c[0] >= after]
        if later:
            return later[0]
    if near is not None:
        return min(cands, key=lambda c: abs(c[0] - near))
    return cands[0]


def window_for(needle: str, haystack: str, min_score: float = 50.0) -> str | None:
    """Text of the (normalised) haystack aligned to needle, or None."""
    loc = locate(needle, haystack, min_score)
    if loc is None:
        return None
    return norm_text(haystack)[loc[0]:loc[1]]


def contains_fuzzy(needle: str, haystack: str, threshold: float = 90.0) -> bool:
    loc = locate(needle, haystack, threshold)
    return loc is not None


def contains_exact(needle: str, haystack: str, ignore_case: bool = True) -> bool:
    n, h = norm_text(needle, ignore_case), norm_text(haystack, ignore_case)
    return bool(n) and n in h


def iou(a: Sequence[float], b: Sequence[float]) -> float:
    ix0, iy0, ix1, iy1 = max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3])
    iw, ih = max(0.0, ix1 - ix0), max(0.0, iy1 - iy0)
    inter = iw * ih
    ua = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / ua if ua > 0 else 0.0


def match_boxes(truth: list[Sequence[float]], pred: list[Sequence[float]], thr: float = 0.5) -> tuple[int, int, int, list[float]]:
    """Greedy one-to-one IoU matching. Returns (tp, fp, fn, matched_ious)."""
    pairs = sorted(((iou(t, p), i, j) for i, t in enumerate(truth) for j, p in enumerate(pred)), reverse=True)
    ut, up, ious = set(), set(), []
    for v, i, j in pairs:
        if v < thr:
            break
        if i in ut or j in up:
            continue
        ut.add(i); up.add(j); ious.append(v)
    tp = len(ut)
    return tp, len(pred) - tp, len(truth) - tp, ious


def prf(tp: int, fp: int, fn: int) -> tuple[float, float, float]:
    p = tp / (tp + fp) if tp + fp else 0.0
    r = tp / (tp + fn) if tp + fn else 0.0
    f = 2 * p * r / (p + r) if p + r else 0.0
    return p, r, f


def kendall_tau(true_rank: Sequence[int], observed_pos: Sequence[float]) -> float:
    """Kendall tau between true order (0..n-1) and observed positions. Needs >=2 items; 1.0 = identical order."""
    from scipy.stats import kendalltau
    if len(true_rank) < 2:
        return 0.0
    t, _ = kendalltau(list(true_rank), list(observed_pos))
    return 0.0 if t != t else float(t)


def order_tau(anchors: list[str], stream: str, min_score: float = 80.0) -> tuple[float, int]:
    """Locate each anchor (in true order) in the stream, return (tau, found_count).
    Anchors not found are placed at the end (position = len(stream)+index) so missing text lowers tau."""
    pos, found = [], 0
    hs = norm_text(stream)
    for i, a in enumerate(anchors):
        loc = locate(a, hs, min_score)
        if loc is None:
            pos.append(len(hs) + i)
        else:
            found += 1
            pos.append(loc[0])
    return kendall_tau(list(range(len(anchors))), pos), found


def ssim_images(a, b) -> float:
    """SSIM on two PIL images (converted to gray, b resized to a if shapes differ)."""
    from skimage.metrics import structural_similarity
    ga = np.asarray(a.convert("L"), dtype=np.uint8)
    gb = b.convert("L")
    if gb.size != a.size:
        gb = gb.resize(a.size)
    gb = np.asarray(gb, dtype=np.uint8)
    return float(structural_similarity(ga, gb, data_range=255))


def estimate_skew_deg(img) -> float:
    """Projection-profile skew estimate in degrees for a PIL image (search +-8 deg, 0.1 step)."""
    import cv2
    g = np.asarray(img.convert("L"))
    g = cv2.resize(g, (g.shape[1] // 2, g.shape[0] // 2)) if g.shape[1] > 1600 else g
    bw = (g < 128).astype(np.uint8)
    h, w = bw.shape
    best, best_a = -1.0, 0.0
    for a in np.arange(-8, 8.01, 0.1):
        M = cv2.getRotationMatrix2D((w / 2, h / 2), a, 1.0)
        r = cv2.warpAffine(bw, M, (w, h), flags=cv2.INTER_NEAREST)
        s = float(np.var(r.sum(axis=1)))
        if s > best:
            best, best_a = s, float(a)
    return best_a


def map_score(value: float, band: dict) -> int:
    """Map a measured value to 1..5 using a bands.json goal entry (floor 1). Caps are applied by apply_caps."""
    th = {int(k): v for k, v in band["thresholds"].items()}
    lower = band["direction"] == "lower"
    score = 1
    for s in (2, 3, 4, 5):
        ok = value <= th[s] if lower else value >= th[s]
        if ok:
            score = s
    return score


def apply_caps(score: int, band: dict, secondary: dict) -> tuple[int, list[str]]:
    hit = []
    ops = {"<": lambda a, b: a < b, ">": lambda a, b: a > b, "<=": lambda a, b: a <= b, ">=": lambda a, b: a >= b}
    for c in band.get("caps", []):
        v = secondary.get(c["metric"])
        if v is None:
            continue
        if ops[c["op"]](float(v), float(c["value"])) and score > c["max_score"]:
            score = c["max_score"]
            hit.append(f"cap {c['metric']}{c['op']}{c['value']} -> max {c['max_score']} ({c['why']})")
    return score, hit
