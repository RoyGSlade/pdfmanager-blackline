"""Robustness check over corpus-damaged/: every cut-off file must end in a clean non-zero exit (or an honest salvage)
within a time limit. Never a hang, a signal kill, or a raw stack trace. Not a rubric goal; reported as notes."""
from __future__ import annotations
import os
import re
import subprocess
import time
from pathlib import Path

from . import commands as cmdtab
from .core import ROOT, DAMAGED

TRACE = re.compile(r"^\s+at .+\(.+:\d+:\d+\)|Traceback \(most recent call last\)|UnhandledPromiseRejection|RangeError: Maximum call stack", re.M)
cmdtab.EXTRA["ROBUST:analyze"] = cmdtab.C("analyze", "{input}", "--json", note="structural analysis; on a damaged file expect a clean error or a salvage")


def check_file(path: Path, limit: int = 120) -> dict:
    args = [a.format(input=str(path)) for a in cmdtab.EXTRA["ROBUST:analyze"].args]
    t0 = time.monotonic()
    try:
        cp = subprocess.run(["npm", "run", "--silent", "cli", "--"] + args, cwd=ROOT, capture_output=True, text=True, timeout=limit,
                            stdin=subprocess.DEVNULL, env={**os.environ, "NO_COLOR": "1"})
    except subprocess.TimeoutExpired:
        return {"file": path.name, "result": "hang", "seconds": round(time.monotonic() - t0, 1)}
    except FileNotFoundError:
        return {"file": path.name, "result": "blocked", "seconds": 0.0}
    text = (cp.stdout or "") + "\n" + (cp.stderr or "")
    el = round(time.monotonic() - t0, 1)
    low = text.lower()
    if cp.returncode != 0 and any(m in low for m in cmdtab.BLOCKED_MARKERS):
        return {"file": path.name, "result": "blocked", "seconds": el}
    if cp.returncode < 0 or cp.returncode in (134, 139):
        return {"file": path.name, "result": "crash", "seconds": el, "rc": cp.returncode}
    if TRACE.search(text):
        return {"file": path.name, "result": "stack_trace", "seconds": el, "rc": cp.returncode}
    if cp.returncode == 0:
        return {"file": path.name, "result": "salvaged", "seconds": el, "rc": 0}
    return {"file": path.name, "result": "clean_error" if (cp.stderr or cp.stdout).strip() else "silent_error", "seconds": el, "rc": cp.returncode}


def run_all(damaged: Path = DAMAGED, limit: int = 120) -> dict:
    files = sorted(p for p in Path(damaged).rglob("*.pdf"))
    res = [check_file(p, limit) for p in files]
    ok = sum(r["result"] in ("clean_error", "salvaged") for r in res)
    blocked = sum(r["result"] == "blocked" for r in res)
    return {"files": len(res), "ok": ok, "blocked": blocked, "bad": len(res) - ok - blocked, "details": res,
            "summary": ("blocked (no CLI)" if blocked == len(res) else f"{ok}/{len(res)} clean, {len(res) - ok - blocked} hang/crash/trace")}
