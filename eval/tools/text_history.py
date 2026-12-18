#!/usr/bin/env python
"""Review round 6c: did a command lose text in earlier rounds? Runs one CLI command from several checkouts, on the newspapers and on generated
scans with a hidden text layer, and prints characters (non-blank, from the text layer) before and after, plus the share of input words lost.

  ~/Desktop/pdfmanager-eval-venv/bin/python eval/tools/text_history.py --cmd clean --trees r4=/path/hist-r4 head=/path/hist-head \
      --modes plain force --files portsmouth-daily-times-1894-06-27_1894-06-27.pdf --scans level skew
Outputs go to a temp folder that is deleted after each run."""
from __future__ import annotations
import argparse, shlex, shutil, subprocess, sys, tempfile, time
from pathlib import Path

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))
from harness import textfix as F, textsurvival as T  # noqa: E402

CORPUS = Path.home() / "Desktop/pdfmanager-data/corpus-full"


def chars(pdf: Path) -> int:
    return sum(len("".join(w)) for w in T.pdf_pages(pdf))


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--cmd", default="clean")
    ap.add_argument("--trees", nargs="+", required=True, help="label=path of a checkout with node_modules")
    ap.add_argument("--modes", nargs="+", default=["plain", "force"], help="plain, force, or any extra flag set written as a,b")
    ap.add_argument("--files", nargs="*", default=[])
    ap.add_argument("--scans", nargs="*", default=["level", "skew"], choices=["level", "skew"])
    ap.add_argument("--scan-pages", type=int, default=2)
    ap.add_argument("--outdir", action="store_true", help="the command writes a folder (bookmarks, split): --out is a folder")
    ap.add_argument("--exclude", nargs="*", default=[], help="redaction targets: words that are meant to disappear")
    ap.add_argument("--extra", default="", help='one quoted string of args added to every run, e.g. "--keywords harbor"')
    a = ap.parse_args()
    tmp = Path(tempfile.mkdtemp(prefix="r6c-"))
    inputs: list[tuple[str, Path]] = []
    for f in a.files:
        hits = list(CORPUS.glob(f"*/{f}"))
        inputs.append((f[:36], hits[0]))
    for s in a.scans:
        p = tmp / f"scan-{s}.pdf"
        F.make_text_scan(p, a.scan_pages, 0.0 if s == "level" else 3.0, dpi=200)
        inputs.append((f"generated {s} scan", p))
    print(f"{'tree':8s} {'mode':6s} {'input':38s} {'chars_in':>9s} {'chars_out':>9s} {'words_in':>8s} {'lost%':>6s} {'sec':>5s}  result")
    for label, tree in (t.split("=", 1) for t in a.trees):
        for mode in a.modes:
            flags = [] if mode == "plain" else [f"--{m}" for m in mode.split(",")]
            for name, src in inputs:
                out = tmp / ("out.d" if a.outdir else "out.pdf")
                shutil.rmtree(out, ignore_errors=True) if a.outdir else out.unlink(missing_ok=True)
                t0 = time.monotonic()
                cp = subprocess.run(["npm", "run", "--silent", "cli", "--", a.cmd, str(src), "--out", str(out), *flags, *shlex.split(a.extra)],
                                    cwd=tree, capture_output=True, text=True, stdin=subprocess.DEVNULL, timeout=1800)
                el = time.monotonic() - t0
                ci = chars(src)
                if cp.returncode != 0 or not out.exists():
                    print(f"{label:8s} {mode:6s} {name:38s} {ci:9d} {'-':>9s} {'-':>8s} {'-':>6s} {el:5.0f}  exit {cp.returncode}: {(cp.stderr or cp.stdout).strip()[-80:]!r}", flush=True)
                    continue
                s = T.survival(src, out, a.exclude)
                same = (not a.outdir) and out.read_bytes() == src.read_bytes()
                print(f"{label:8s} {mode:6s} {name:38s} {ci:9d} {chars(out) if not a.outdir else sum(chars(q) for q in out.rglob("*.pdf")):9d} {s['words']:8d} {100 * s['lost_share']:6.1f} {el:5.0f}  {'output identical to input' if same else 'rewritten'}", flush=True)
                shutil.rmtree(out, ignore_errors=True) if a.outdir else out.unlink(missing_ok=True)
    shutil.rmtree(tmp, ignore_errors=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
