"""Validate every eval/ground_truth/TC-*.json against the schema and the corpus sha256. Prints problems."""
import json, sys, hashlib
from pathlib import Path
import jsonschema

ROOT = Path(__file__).resolve().parents[2]
SCHEMA = json.loads((ROOT / "eval/harness/ground_truth.schema.json").read_text())


def sha256(p: Path) -> str:
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def validate_file(path: Path, corpus: Path | None = None) -> list[str]:
    problems = []
    try:
        data = json.loads(path.read_text())
    except Exception as e:  # noqa
        return [f"unreadable json: {e}"]
    v = jsonschema.Draft202012Validator(SCHEMA)
    for err in v.iter_errors(data):
        problems.append("/".join(map(str, err.absolute_path)) + ": " + err.message[:160])
    if path.stem != data.get("test_case_id"):
        problems.append("file name does not match test_case_id")
    if corpus:
        for f in data.get("files", []):
            hits = list(corpus.glob(f"*/{f.get('filename')}"))
            if not hits:
                problems.append(f"{f.get('filename')}: not in corpus")
            elif sha256(hits[0]) != f.get("sha256"):
                problems.append(f"{f['filename']}: sha256 mismatch")
    return problems


if __name__ == "__main__":
    corpus = Path.home() / "Desktop/pdfmanager-data/corpus-full"
    bad = 0
    for p in sorted((ROOT / "eval/ground_truth").glob("TC-*.json")):
        pr = validate_file(p, corpus if corpus.exists() else None)
        print(("OK   " if not pr else "FAIL ") + p.name)
        for x in pr[:10]:
            print("   -", x)
        bad += bool(pr)
    sys.exit(1 if bad else 0)
