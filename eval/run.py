#!/usr/bin/env python
"""PDFManager evaluation harness.

  ~/Desktop/pdfmanager-eval-venv/bin/python eval/run.py --all --run-id baseline-main
  ~/Desktop/pdfmanager-eval-venv/bin/python eval/run.py --goal NEWS-01 --run-id try1
  options: --corpus DIR (default ~/Desktop/pdfmanager-data/corpus-full)  --no-robust  --timeout SECONDS
Writes eval/results/<run_id>/{results.json,results.csv,rollup.csv}.
"""
from __future__ import annotations
import argparse
import csv
import datetime as dt
import importlib
import json
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from harness.core import Ctx, DEFAULT_CORPUS, CSV_FIELDS, load_bands, run_case, ROOT  # noqa: E402


def module_for(tc: str):
    return importlib.import_module("harness.cases.tc_" + tc.lower().split("-", 1)[1].replace("-", "_"))


def n_label(rec) -> str:
    """n as the reviewer reads it: files and pages for the goals whose n is not a count of transcribed items."""
    if rec.files_used:
        return f"n={rec.files_used} files, {rec.pages_used} pages"
    return f"n={rec.n}"


def did_work_flags(records) -> list:
    """Goals scored 4 or 5 whose run changed nothing (or lacked the feature artefact): the score may measure nothing."""
    return [r for r in records if r.score >= 4 and r.did_work is False]


def rollup(records, goals) -> tuple[list[dict], int, int]:
    cats: dict[str, dict] = {}
    for g in goals:
        c = cats.setdefault(g["category"], {"category": g["category"], "goals": 0, "total_weight": 0, "max_points": 0, "weighted_score": 0, "low_n": []})
        rec = next((r for r in records if r.goal_id == g["goal_id"]), None)
        if rec is not None and rec.low_n:
            c["low_n"].append(f"{g['goal_id']}({n_label(rec)})")
        c["goals"] += 1
        c["total_weight"] += g["weight"]
        c["max_points"] += 5 * g["weight"]
        c["weighted_score"] += (rec.score if rec else 0) * g["weight"]
    rows = []
    for c in cats.values():
        c["percent"] = round(100.0 * c["weighted_score"] / c["max_points"], 1) if c["max_points"] else 0.0
        c["low_n"] = " ".join(c["low_n"])
        rows.append(c)
    return rows, sum(r["weighted_score"] for r in rows), sum(r["max_points"] for r in rows)


def git_head() -> str:
    try:
        return subprocess.run(["git", "rev-parse", "--short", "HEAD"], cwd=ROOT, capture_output=True, text=True).stdout.strip()
    except Exception:
        return ""


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--all", action="store_true")
    ap.add_argument("--goal", action="append", default=[], help="goal id (NEWS-01) or test case id (TC-NEWS-01); repeatable")
    ap.add_argument("--corpus", default=str(DEFAULT_CORPUS))
    ap.add_argument("--run-id", default=dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ"))
    ap.add_argument("--no-robust", action="store_true")
    ap.add_argument("--timeout", type=int, default=None)
    a = ap.parse_args(argv)
    if not a.all and not a.goal:
        ap.error("give --all or --goal")
    rub = json.loads((HERE / "rubric.json").read_text())
    bands = load_bands()
    want = {g.upper().replace("TC-", "") for g in a.goal}
    tcs = [t for t in rub["test_cases"] if a.all or t["goal_id"] in want]
    if not tcs:
        ap.error(f"no test case matches {a.goal}")
    ctx = Ctx(a.run_id, Path(a.corpus), bands, timeout=a.timeout)
    ctx.results_dir.mkdir(parents=True, exist_ok=True)
    records = []
    for t in tcs:
        rec = run_case(ctx, module_for(t["test_case_id"]))
        records.append(rec)
        print(f"{rec.goal_id:8s} {rec.status:14s} score={rec.score} {rec.metric_name}={rec.metric_value}  {rec.notes[:90]}", flush=True)
    rows, total, maxp = rollup(records, rub["goals"])
    robust = None
    if a.all and not a.no_robust:
        from harness import robust as RB
        robust = RB.run_all()
    out = ctx.results_dir
    (out / "results.json").write_text(json.dumps({
        "run_id": a.run_id, "generated": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "commit": git_head(),
        "corpus": a.corpus, "total": total, "max": maxp, "label": "measured",
        "records": [{**r.row(), "n": r.n, "low_n": r.low_n, "secondary": r.secondary, "label": r.label, "did_work": r.did_work,
                     "did_work_detail": r.did_work_detail, "files_used": r.files_used, "pages_used": r.pages_used,
                     "indicative_only": r.indicative_only} for r in records],
        "did_work_false_scored_4_or_5": [r.goal_id for r in did_work_flags(records)], "rollup": rows, "robustness": robust}, indent=1))
    with open(out / "results.csv", "w", newline="") as f:
        w = csv.DictWriter(f, CSV_FIELDS)
        w.writeheader()
        for r in records:
            w.writerow(r.row())
    with open(out / "rollup.csv", "w", newline="") as f:
        w = csv.DictWriter(f, ["category", "goals", "total_weight", "max_points", "weighted_score", "percent", "low_n"])
        w.writeheader()
        w.writerows(rows)
    print()
    print(f"{'category':32s} {'goals':>5s} {'weight':>6s} {'max':>5s} {'score':>6s} {'%':>6s}  LOW-N (scored on < 20 items)")
    for r in rows:
        print(f"{r['category']:32s} {r['goals']:5d} {r['total_weight']:6d} {r['max_points']:5d} {r['weighted_score']:6d} {r['percent']:6.1f}  {r['low_n'] or '-'}")
    print(f"{'TOTAL':32s} {sum(r['goals'] for r in rows):5d} {sum(r['total_weight'] for r in rows):6d} {maxp:5d} {total:6d} {100.0 * total / maxp if maxp else 0:6.1f}")
    st: dict[str, int] = {}
    for r in records:
        st[r.status] = st.get(r.status, 0) + 1
    print("statuses:", ", ".join(f"{k}={v}" for k, v in sorted(st.items())))
    if robust:
        print("robustness (corpus-damaged):", robust["summary"])
    low = [r for r in records if r.low_n]
    if low:
        print(f"LOW-N: {len(low)} of {sum(1 for r in records if r.metric_value is not None)} measured goals scored on fewer than 20 items "
              "(n is files and pages where the goal counts those; LOW-N is dropped there only when every sample file of the case was used): "
              + ", ".join(f"{r.goal_id}({n_label(r)})" for r in low))
    ind = [r for r in records if r.indicative_only]
    if ind:
        print("INDICATIVE ONLY (the corpus cannot supply more items for these goals; the score is a rough indication, not a measurement): "
              + ", ".join(f"{r.goal_id}(n={r.n}, score {r.score})" for r in ind))
    fl = did_work_flags(records)
    ran = [r for r in records if r.did_work is not None]
    print(f"DID_WORK: {sum(1 for r in ran if r.did_work)} of {len(ran)} goals with a CLI run changed their input and wrote the feature's output.")
    print("DID_WORK FALSE and scored 4 or 5: " + (", ".join(f"{r.goal_id}(score {r.score}; {r.did_work_detail})" for r in fl) if fl else "none"))
    print(f"TOTAL {total} / {maxp}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
