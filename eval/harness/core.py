"""Harness core: context, CLI runner, ground-truth loader, records."""
from __future__ import annotations
import hashlib
import json
import os
import re
import shutil
import subprocess
import time
import traceback
from dataclasses import dataclass, field, asdict
from pathlib import Path
from typing import Any

from . import commands as cmdtab
from .metrics import map_score, apply_caps

ROOT = Path(os.environ.get("PDFM_CLI_ROOT", Path(__file__).resolve().parents[2]))
EVAL = Path(__file__).resolve().parents[1]
DEFAULT_CORPUS = Path.home() / "Desktop/pdfmanager-data/corpus-full"
DAMAGED = Path.home() / "Desktop/pdfmanager-data/corpus-damaged"
LOW_N_MIN = 20
# secondary-metric keys that already count the items a test scored on (fallback when a test does not pass n=)
N_KEYS = ("snippets", "phrases", "hyphen_sites", "codes", "entries", "cells", "lines", "values", "tokens", "charts",
          "figures", "terms", "links_checked", "anchors", "labels", "n")
# Review round 2 item 4: goals whose "n" is files and pages (not transcribed items). LOW-N is dropped for them only when
# every sample file of the test case was used.
FILES_PAGES_GOALS = ("NEWS-06", "FORM-04", "FORM-05", "MISC-05", "MAN-05", "RES-06", "BOOK-05")
# Goals the corpus cannot supply more ground-truth items for: the score is indicative only.
INDICATIVE_GOALS = ("BOOK-04", "BOOK-06", "RES-05")
# Goals whose feature artefact is a text layer in the output PDF (checked in did_work).
TEXT_LAYER_GOALS = ("NEWS-02", "BOOK-05", "RES-04", "MISC-04")
# Review round 6c: commands that rewrite pages. Every CLI run of one of them is checked for text survival (textsurvival.py).
REWRITE_COMMANDS = ("clean", "compress", "optimise", "optimize", "deskew", "searchable", "redact", "flatten", "repair", "bookmarks",
                    "split", "make-fillable", "pipeline", "archive")
CSV_FIELDS = ["run_id", "goal_id", "test_case_id", "score", "status", "metric_name", "metric_value", "latency_sec_per_page", "notes"]


class Blocked(Exception):
    """Feature or command is not available yet."""


class NoGT(Exception):
    """Ground truth file missing, thin or inconsistent."""


class Failed(Exception):
    """The feature ran but did not produce usable output."""


@dataclass
class Record:
    run_id: str
    goal_id: str
    test_case_id: str
    score: int = 0
    status: str = "Blocked"
    metric_name: str = ""
    metric_value: float | None = None
    latency_sec_per_page: float | None = None
    notes: str = ""
    secondary: dict = field(default_factory=dict)
    label: str = "measured"   # measured | unverified (thin or assumed inputs)
    n: int = 0                # ground-truth items the metric was computed on (also written into notes)
    low_n: bool = False       # measured on fewer than LOW_N_MIN items
    did_work: bool | None = None    # review round 2: the tool changed its input and the feature's artefact exists (None = nothing ran)
    did_work_detail: str = ""
    files_used: str = ""      # "2/2": sample files of the test case the run used / sample files listed in the rubric
    pages_used: int = 0       # pages handed to the CLI by this test
    indicative_only: bool = False   # the corpus cannot supply more items: the score is indicative only
    hint_mode: str = ""       # review round 5e: "" (goal has no corpus-derived hints), "auto" or "hinted"; this record's own mode
    hint_official: bool = True   # False when the mode was forced by --hints and is not the goal's official mode

    def row(self) -> dict:
        d = asdict(self)
        return {k: d[k] for k in CSV_FIELDS}


@dataclass
class CliResult:
    returncode: int
    stdout: str
    stderr: str
    elapsed: float
    out: Path | None
    cmd: list[str]
    dir: Path | None = None   # the {outdir} folder when the command writes one


def sha256(p: Path) -> str:
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def load_bands(path: Path | None = None) -> dict:
    return json.loads((path or EVAL / "bands.json").read_text())["goals"]


class Ctx:
    def __init__(self, run_id: str, corpus: Path, bands: dict, gt_dir: Path | None = None, cache: Path | None = None,
                 results_dir: Path | None = None, timeout: int | None = None):
        self.run_id = run_id
        self.corpus = Path(corpus)
        self.bands = bands
        self.gt_dir = gt_dir or EVAL / "ground_truth"
        self.cache = cache or EVAL / ".cache"
        self.cache.mkdir(parents=True, exist_ok=True)
        self.results_dir = results_dir or EVAL / "results" / run_id
        self.timeout = timeout or int(os.environ.get("PDFM_EVAL_TIMEOUT", "1800"))
        self.goal_id = ""
        self.tc = ""
        self.hints_on = True       # review round 5e: False = auto mode, corpus-derived hints (commands.HINTS) are dropped
        self.out_suffix = ""
        self._reset()
        self._gt_cache: dict[str, dict] = {}
        self._cli_ok: bool | None = None

    # ---- per-test state -------------------------------------------------
    def _reset(self):
        self.cli_seconds = 0.0
        self.cli_pages = 0
        self.notes: list[str] = []
        self.thin = False
        self.n: int | None = None
        self.runs: list[dict] = []          # one entry per CLI run: did the output differ from the input and exist
        self.work_checks: list[tuple[bool, str]] = []   # explicit did_work verdicts a test gives (replace the generic ones)
        self.files_used: set[str] = set()
        self.survival: list[dict] = []      # review round 6c: one text-survival result per CLI run of a page-rewriting command
        self._stems: set[str] = set()       # output stems used by this test (see unique_stem)
        self._stem_inputs: dict[str, str] = {}   # requested stem -> input file name (collision guard in cli)

    def begin(self, goal_id: str, tc: str):
        self.goal_id, self.tc = goal_id, tc
        self._reset()
        self.outdir = self.results_dir / "outputs" / (tc + self.out_suffix)
        shutil.rmtree(self.outdir, ignore_errors=True)
        self.outdir.mkdir(parents=True, exist_ok=True)

    def note(self, s: str):
        self.notes.append(s)

    # ---- corpus ---------------------------------------------------------
    def pdf(self, name: str) -> Path:
        self.files_used.add(name)
        hits = list(self.corpus.glob(f"*/{name}")) + list(self.corpus.glob(name))
        if not hits:
            raise Failed(f"corpus file missing: {name}")
        return hits[0]

    def page_count(self, p: Path) -> int:
        from pypdf import PdfReader
        try:
            return len(PdfReader(str(p), strict=False).pages)
        except Exception:
            return 0

    def subset(self, name: str, pages: list[int], strip_text: bool = False) -> tuple[Path, dict[int, int]]:
        """Copy selected 1-based pages into a small PDF (cached). Returns (path, {orig_page: new_page}).
        strip_text removes every text-showing operator from the page content, so scans that carry a
        hidden Internet Archive / Google text layer cannot pass a text test without real OCR."""
        from pypdf import PdfReader, PdfWriter
        src = self.pdf(name)
        total = self.page_count(src)
        pages = sorted({p for p in pages if 1 <= p <= total}) or [1]
        from .pdfutil import STRIP_VERSION
        key = hashlib.sha1((name + str(src.stat().st_size) + ",".join(map(str, pages)) + (STRIP_VERSION if strip_text else "raw")).encode()).hexdigest()[:16]
        dst = self.cache / "subsets" / f"{Path(name).stem[:40]}-{key}.pdf"
        mapping = {p: i + 1 for i, p in enumerate(pages)}
        if not dst.exists():
            dst.parent.mkdir(parents=True, exist_ok=True)
            r = PdfReader(str(src), strict=False)
            w = PdfWriter()
            for p in pages:
                w.add_page(r.pages[p - 1])
            tmp = dst.with_suffix(".tmp")
            with open(tmp, "wb") as f:
                w.write(f)
            if strip_text:
                from .pdfutil import strip_text_layer, text_chars
                part = dst.with_suffix(".part")
                strip_text_layer(tmp, part)
                tmp.unlink()
                left = text_chars(part)
                if left:
                    part.unlink()
                    raise Failed(f"cannot make an image-only input for {name}: {left} text characters survive stripping")
                part.rename(dst)
            else:
                tmp.rename(dst)
        if strip_text:
            self.note(f"input image-only (text layer stripped by harness, {STRIP_VERSION})")
        return dst, mapping

    def image_only(self, name: str, pages: list[int]) -> tuple[Path, dict[int, int]]:
        """Image-only input: the pages of `name` with every inherited text layer removed (and verified gone),
        cached under eval/.cache (not in git). Any text layer read from the CLI output must come from PDFManager."""
        return self.subset(name, pages, strip_text=True)

    # ---- ground truth ---------------------------------------------------
    def gt(self, tc: str | None = None, min_items: int = 1) -> dict:
        tc = tc or self.tc
        if tc in self._gt_cache:
            return self._gt_cache[tc]
        p = self.gt_dir / f"{tc}.json"
        if not p.exists():
            raise NoGT(f"no ground truth file {p.name}")
        from .validate_gt import validate_file
        problems = validate_file(p, self.corpus if self.corpus.exists() else None)
        if problems:
            raise NoGT(f"ground truth invalid: {problems[0]}")
        data = json.loads(p.read_text())
        n = sum(len(f["items"]) for f in data["files"])
        if n < min_items:
            raise NoGT(f"ground truth has {n} items, need {min_items}")
        if n < 10:
            self.thin = True
            self.note(f"thin ground truth ({n} items)")
        self._gt_cache[tc] = data
        return data

    # ---- CLI ------------------------------------------------------------
    def unique_stem(self, stem: str, input: Path | None) -> str:
        """Review round 3: two files whose tags share a prefix (filename[:20]) wrote to the same output path, so only the last output survived in
        results/<run>/outputs. A stem already used in this run gets a short hash of the input's name (then a counter) appended."""
        used = self._stems
        cand, n = stem, 1
        if cand in used:
            h = hashlib.sha1((input.name if input else "").encode()).hexdigest()[:6]
            cand = f"{stem}-{h}"
        while cand in used:
            n += 1
            cand = f"{stem}-{n}"
        used.add(cand)
        return cand

    @staticmethod
    def tag(name: str, n: int = 20) -> str:
        """Review round 5d: output-name tag for an input file. The first n characters of the name plus a short hash of the WHOLE name, so two
        files that share a prefix (sim_christian-heritage_...) can never map to one output name. Never build a tag as name[:n] alone."""
        return f"{Path(name).name[:n]}-{hashlib.sha1(Path(name).name.encode()).hexdigest()[:6]}"

    def cli(self, key: str, input: Path | None = None, out_name: str | None = None, pages: int | None = None,
            timeout: int | None = None, check: bool = True, passthrough: bool = False, survival_exclude: list[str] | None = None,
            **fmt: Any) -> CliResult:
        """Run the CLI command mapped to `key`. Raises Blocked if it is not there, Failed if it fails.
        passthrough=True marks a run whose output is EXPECTED to equal the input (a secondary check): it is left out of did_work."""
        cmd = cmdtab.COMMANDS.get(key) or cmdtab.EXTRA.get(key)
        if cmd is None:
            raise Blocked(f"no command mapped for {key} in commands.py")
        if self._cli_ok is False:
            raise Blocked("npm run cli is not available")
        stem = out_name or (self.tc + (("-" + str(fmt.get("tag"))) if fmt.get("tag") else ""))
        if input is not None and stem in self._stem_inputs and self._stem_inputs[stem] != Path(input).name:
            # Review round 5d: unique_stem below used to hide this silently; a case that gives two inputs one name is a harness bug.
            raise Failed(f"harness: inputs {self._stem_inputs[stem]!r} and {Path(input).name!r} map to one output name {stem!r}; build the tag with Ctx.tag()")
        if input is not None:
            self._stem_inputs.setdefault(stem, Path(input).name)
        stem = self.unique_stem(stem, input)
        out = None
        outdir = self.outdir / f"{stem}.d"
        if cmd.out_ext == ".d":
            outdir.mkdir(parents=True, exist_ok=True)
        elif cmd.out_ext:
            out = self.outdir / f"{stem}{cmd.out_ext}"
        elif "{outdir}" in " ".join(cmd.args):
            outdir.mkdir(parents=True, exist_ok=True)
        if "{outdir}" in " ".join(cmd.args):
            outdir.mkdir(parents=True, exist_ok=True)
        values = dict(fmt)
        values.update(input=str(input) if input else "", out=str(out) if out else "", outdir=str(outdir))
        raw = cmd.args if self.hints_on else cmdtab.strip_hints(key, cmd.args)
        args = [a.format(**values) for a in raw]
        full = ["npm", "run", "--silent", "cli", "--"] + args
        t0 = time.monotonic()
        try:
            cp = subprocess.run(full, cwd=ROOT, capture_output=True, text=True, timeout=timeout or self.timeout,
                                stdin=subprocess.DEVNULL, env={**os.environ, "NO_COLOR": "1"})
        except subprocess.TimeoutExpired:
            self.cli_seconds += time.monotonic() - t0
            raise Failed(f"timeout after {timeout or self.timeout}s: {' '.join(args[:2])}")
        except FileNotFoundError as e:
            self._cli_ok = False
            raise Blocked(f"cannot run npm: {e}")
        el = time.monotonic() - t0
        text = (cp.stdout or "") + "\n" + (cp.stderr or "")
        if cp.returncode != 0:
            low = text.lower()
            if any(m in low for m in cmdtab.BLOCKED_MARKERS):
                if "missing script" in low:
                    self._cli_ok = False
                raise Blocked(f"CLI command '{args[0]}' not available")
            self.cli_seconds += el
            if not check:
                return CliResult(cp.returncode, cp.stdout, cp.stderr, el, out if out is not None and out.exists() else outdir, full, outdir)
            raise Failed(f"CLI '{args[0]}' exit {cp.returncode}: {(cp.stderr or cp.stdout).strip()[-200:]}")
        self.cli_seconds += el
        if pages:
            self.cli_pages += pages
        folder = outdir if (cmd.out_ext == ".d" or "{outdir}" in " ".join(cmd.args)) else None
        if out is not None and not out.exists():
            raise Failed(f"CLI '{args[0]}' exit 0 but wrote no output file")
        if cmd.pick:
            hits = sorted(outdir.glob(cmd.pick)) or sorted(outdir.rglob(cmd.pick))
            if not hits:
                raise Failed(f"CLI '{args[0]}' exit 0 but wrote no file matching {cmd.pick}")
            out = hits[0]
        res = CliResult(cp.returncode, cp.stdout, cp.stderr, el, out or folder, full, folder)
        if not passthrough:
            self.runs.append(self._work_of(input, res))
        if cmd.args and cmd.args[0] in REWRITE_COMMANDS:
            self._check_survival(input, fmt.get("indir"), res, survival_exclude)
        return res

    def _check_survival(self, input: Path | None, indir, res: CliResult, exclude: list[str] | None):
        """Review round 6c: words of the input that the output no longer has (see textsurvival.py). Never raises."""
        from . import textsurvival as T
        try:
            if input is not None and Path(input).is_file() and Path(input).suffix.lower() == ".pdf" and res.out is not None:
                o = Path(res.out)
                if o.suffix.lower() != ".pdf" and res.dir is not None and Path(res.dir).is_dir():
                    o = Path(res.dir)        # the CLI wrote a folder and the case picks one file of it (split: index.json): the PDFs in the folder are the output
                if o.is_dir() or o.suffix.lower() == ".pdf":
                    self.survival.append(T.survival(Path(input), o, exclude))
            elif indir and res.dir is not None:
                for f in sorted(Path(indir).glob("*.pdf")):
                    stem = f.stem[:30]
                    outs = [p for p in Path(res.dir).rglob("*") if p.is_file() and stem in str(p.relative_to(res.dir))]
                    if outs:
                        self.survival.append(T.survival(f.resolve(), outs, exclude))
        except Exception as e:
            self.notes.append(f"text survival not measured: {type(e).__name__}: {str(e)[:80]}")

    @staticmethod
    def _work_of(input: Path | None, res: CliResult) -> dict:
        """Generic did_work evidence of one run: the output exists, is non-empty, and (file in, file out) differs from the input."""
        out = res.out
        files = [p for p in Path(out).rglob("*") if p.is_file()] if out is not None and Path(out).is_dir() else ([Path(out)] if out is not None and Path(out).is_file() else [])
        nonempty = any(p.stat().st_size > 0 for p in files)
        differs = True
        if input is not None and Path(input).is_file() and out is not None and Path(out).is_file():
            differs = sha256(Path(out)) != sha256(Path(input))
        return {"out": out, "nonempty": nonempty, "differs": differs}

    def work(self, ok: bool, detail: str):
        """A test states its own did_work verdict (it knows the feature's artefact); when given, these replace the generic checks."""
        self.work_checks.append((bool(ok), detail))

    def did_work(self) -> tuple[bool | None, str]:
        if self.work_checks:
            ok = all(o for o, _ in self.work_checks)
            return ok, "; ".join(d for _, d in self.work_checks)
        if not self.runs:
            return None, "no CLI run"
        bad = []
        for i, r in enumerate(self.runs):
            if not r["nonempty"]:
                bad.append(f"run {i + 1}: empty or no output")
            elif not r["differs"]:
                bad.append(f"run {i + 1}: output identical to input")
            elif self.goal_id in TEXT_LAYER_GOALS and r["out"] is not None and Path(r["out"]).suffix == ".pdf":
                from .pdfutil import text_chars
                if text_chars(Path(r["out"])) == 0:
                    bad.append(f"run {i + 1}: no text layer in output")
        return (not bad), ("; ".join(bad) if bad else f"{len(self.runs)} run(s) changed the input and wrote output")

    # ---- result ---------------------------------------------------------
    def resolve_n(self, n: int | None, secondary: dict) -> int:
        if n is None:
            n = self.n
        if n is None:
            for k in N_KEYS:
                v = secondary.get(k)
                if isinstance(v, (int, float)) and not isinstance(v, bool):
                    n = int(v)
                    break
        return int(n or 0)

    def sample_files(self) -> list[str]:
        if not hasattr(self, "_samples"):
            rub = json.loads((EVAL / "rubric.json").read_text())
            self._samples = {t["goal_id"]: t.get("sample_files", []) for t in rub["test_cases"]}
        return self._samples.get(self.goal_id, [])

    def finish(self, metric_name: str, value: float | None, secondary: dict | None = None, notes: str = "",
               n: int | None = None) -> Record:
        """n = number of ground-truth items the metric was computed on. Always written first into notes;
        fewer than LOW_N_MIN items on a measured result adds LOW-N."""
        secondary = {k: (round(v, 6) if isinstance(v, float) else v) for k, v in (secondary or {}).items()}
        band = self.bands[self.goal_id]
        rec = Record(self.run_id, self.goal_id, self.tc, metric_name=metric_name, secondary=secondary)
        rec.n = self.resolve_n(n, secondary)
        head = f"n={rec.n}"
        if value is None:
            rec.status, rec.score = "Failed", 0
            rec.notes = "; ".join([head] + self.notes + [notes or "no metric value"])
            return rec
        rec.low_n = rec.n < LOW_N_MIN
        samples = self.sample_files()
        if self.goal_id in FILES_PAGES_GOALS and samples:
            used = len(self.files_used & set(samples))
            rec.files_used = f"{used}/{len(samples)}"
            rec.pages_used = self.cli_pages
            head = f"n={used}/{len(samples)} files, {self.cli_pages} pages"
            rec.low_n = used < len(samples)   # LOW-N stays only when a sample file of the test case was not used
        if self.goal_id in INDICATIVE_GOALS:
            rec.indicative_only = True
            head += "; indicative only (the corpus cannot supply more items)"
        if rec.low_n:
            head += "; LOW-N"
        rec.did_work, rec.did_work_detail = self.did_work()
        if rec.did_work is False:
            head += f"; did_work=false ({rec.did_work_detail})"
        rec.metric_value = round(float(value), 6)
        score = map_score(float(value), band)
        # Fable review round 4: did_work is a cap input too (1 = the tool changed its input and wrote the artefact, 0 = it did not)
        cap_in = dict(secondary)
        if self.survival:
            from . import textsurvival as T
            tp = T.pooled(self.survival)
            sv = {"text_words_in": tp["words"], "text_words_lost": tp["lost"], "text_lost_share": round(tp["lost_share"], 6),
                  "text_worst_page_share": round(tp["worst_page_share"], 4)}
            if tp.get("pages_no_usable"):   # review round 6d: input pages with no usable text are owed nothing; shown, never capped
                sv["text_pages_no_usable_input"] = tp["pages_no_usable"]
                sv["text_words_no_usable_input"] = tp["words_no_usable"]
            secondary.update(sv)
            cap_in.update(sv)
            rec.secondary = secondary
        if rec.did_work is not None:
            cap_in["did_work"] = 1 if rec.did_work else 0
        score, hits = apply_caps(score, band, cap_in)
        rec.score = score
        rec.status = "Passed" if score >= band["pass"] else "Failed"
        if self.cli_pages and self.cli_seconds:
            rec.latency_sec_per_page = round(self.cli_seconds / self.cli_pages, 3)
        if self.thin:
            rec.label = "unverified"
        extra = ", ".join(f"{k}={v}" for k, v in secondary.items())
        rec.notes = "; ".join([x for x in ([head, notes] + self.notes + hits + ([extra] if extra else [])) if x])
        return rec


def blank(ctx_run: str, goal: str, tc: str, status: str, notes: str) -> Record:
    return Record(ctx_run, goal, tc, 0, status, notes=f"n=0; {notes}")


def run_case(ctx: Ctx, module, hints: str | None = None) -> Record:
    """hints: None = the goal's own official mode; "hinted" / "auto" force a mode (the record is then marked not official)."""
    om = cmdtab.official_mode(module.GOAL)
    mode = None if om is None else (hints or om)
    ctx.hints_on = mode != "auto"
    ctx.out_suffix = "" if mode in (None, om) else f"-{mode}"
    ctx.begin(module.GOAL, module.TC)
    try:
        rec = _run_case(ctx, module)
    finally:
        ctx.hints_on, ctx.out_suffix = True, ""
    rec.hint_mode = mode or ""
    rec.hint_official = mode in (None, om)
    return rec


def _run_case(ctx: Ctx, module) -> Record:
    try:
        return module.run(ctx)
    except Blocked as e:
        return blank(ctx.run_id, module.GOAL, module.TC, "Blocked", str(e))
    except NoGT as e:
        return blank(ctx.run_id, module.GOAL, module.TC, "NoGroundTruth", str(e))
    except Failed as e:
        r = blank(ctx.run_id, module.GOAL, module.TC, "Failed", str(e))
        return r
    except Exception as e:  # harness bug or unexpected output shape: never crash the run
        tb = traceback.format_exc().strip().splitlines()[-1]
        return blank(ctx.run_id, module.GOAL, module.TC, "Failed", f"harness error: {type(e).__name__}: {tb[:200]}")
