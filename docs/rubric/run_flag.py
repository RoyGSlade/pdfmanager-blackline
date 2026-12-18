"""Runs eval/run.py in-process with extra CLI args appended to given goals' commands (the harness cannot pass flags itself).
usage: run_flag.py "<KEY>=--flag1 --flag2" ... -- <run.py args>"""
import sys, dataclasses
sys.path.insert(0, "eval")
sys.argv0 = sys.argv[:]
args = sys.argv[1:]
i = args.index("--")
patches, rest = args[:i], args[i+1:]
from harness import commands as C
for p in patches:
    k, flags = p.split("=", 1)
    old = C.COMMANDS[k]
    C.COMMANDS[k] = dataclasses.replace(old, args=old.args + tuple(flags.split()))
sys.argv = ["eval/run.py"] + rest
import runpy
runpy.run_path("eval/run.py", run_name="__main__")
