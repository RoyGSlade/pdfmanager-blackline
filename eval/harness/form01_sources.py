"""FORM-01 truth sources: the 20 IRS forms of the corpus, with sha256 and the widget counts read from each form's own AcroForm.

Method (same for every form, no transcription): truth = widgets of the original fillable form read by pypdf (`formutil.field_boxes`),
kept when type is text or checkbox; the input handed to the product is the same form with AcroForm, XFA and every widget removed
(`formutil.flatten_form`). Match rule: IoU >= 0.5 per page (`metrics.match_boxes`). Score = micro F1 over all fields of all forms.
`python -m harness.form01_sources --write` regenerates eval/ground_truth/FORM-01.sources.json from a corpus directory.
"""
from __future__ import annotations
import hashlib
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
SOURCES = HERE.parents[0] / "ground_truth" / "FORM-01.sources.json"


def sha256(p: Path) -> str:
    return hashlib.sha256(Path(p).read_bytes()).hexdigest()


def load(path: Path = SOURCES) -> list[dict]:
    return json.loads(Path(path).read_text())["files"]


def truth_boxes(pdf: Path) -> list[dict]:
    from . import formutil as F
    return [b for b in F.field_boxes(pdf) if b["type"] in ("text", "checkbox")]


def build(corpus: Path) -> dict:
    files = []
    for p in sorted(Path(corpus).glob("*/irs_*.pdf")):
        t = truth_boxes(p)
        from pypdf import PdfReader
        files.append({"filename": p.name, "sha256": sha256(p), "pages": len(PdfReader(str(p), strict=False).pages),
                      "text_fields": sum(b["type"] == "text" for b in t), "checkbox_fields": sum(b["type"] == "checkbox" for b in t)})
    return {"test_case_id": "TC-FORM-01", "kind": "acroform_widgets", "date": "2026-12-17", "made_by": "harness-r5d",
            "method": "widgets of the original fillable IRS form (pypdf), text+checkbox, flattened copy as input, IoU>=0.5 per page, micro-F1 over all forms",
            "files": files}


if __name__ == "__main__":
    if "--write" in sys.argv:
        corpus = Path(sys.argv[sys.argv.index("--write") + 1]) if len(sys.argv) > sys.argv.index("--write") + 1 else Path.home() / "Desktop/pdfmanager-data/corpus-full"
        sys.path.insert(0, str(HERE.parent))
        SOURCES.write_text(json.dumps(build(corpus), indent=1) + "\n")
        print("wrote", SOURCES)
