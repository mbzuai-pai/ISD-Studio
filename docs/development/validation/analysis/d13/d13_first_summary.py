"""Summarise a d13-first series: deviation counts by call (first vs later) and first differing stage.

python3 d13_first_summary.py SERIESDIR [SERIESDIR ...]

It measures PyTorch and MKL without Studio's MKL first-call guard on purpose (D13);
do not add the guard here.
"""

import collections
import json
import sys
from pathlib import Path

STEPS = ["cos", "sin", "linear", "q_rot", "k_rot", "attention"]


def micro(folder: Path) -> dict:
    runs = [
        json.loads(p.read_text()) for p in sorted((folder / "micro").glob("*.json"))
    ]
    out = {"processes": len(runs)}
    if not runs:
        return out
    ncalls = len(runs[0]["calls"])
    modal = {
        s: collections.Counter(c[s] for r in runs for c in r["calls"]).most_common(1)[
            0
        ][0]
        for s in STEPS
    }
    first_dev = [r for r in runs if any(r["calls"][0][s] != modal[s] for s in STEPS)]
    later_dev = sum(
        any(c[s] != modal[s] for s in STEPS) for r in runs for c in r["calls"][1:]
    )
    out["first calls deviating"] = len(first_dev)
    out["later calls deviating"] = f"{later_dev} of {len(runs) * (ncalls - 1)}"
    out["first differing step (first calls)"] = dict(
        collections.Counter(
            next(s for s in STEPS if r["calls"][0][s] != modal[s]) for r in first_dev
        )
    )
    out["distinct per step"] = {
        s: len({c[s] for r in runs for c in r["calls"]}) for s in STEPS
    }
    return out


def real(folder: Path) -> dict:
    out = {}
    for case in ("atlas-33M16X-T5-1022", "published-160M16X-Coda-g7351"):
        runs = [
            json.loads(p.read_text())
            for p in sorted((folder / "real").glob(f"{case}-*.json"))
        ]
        if not runs:
            continue
        outputs = [rep["output"] for r in runs for rep in r["repeats"]]
        modal = collections.Counter(outputs).most_common(1)[0][0]
        modal_stages = next(
            rep["stages"]
            for r in runs
            for rep in r["repeats"]
            if rep["output"] == modal
        )
        res = {"processes": len(runs)}
        for i, label in ((0, "first forward"), (1, "second forward")):
            dev = [
                r
                for r in runs
                if len(r["repeats"]) > i and r["repeats"][i]["output"] != modal
            ]
            firsts = []
            for r in dev:
                st = r["repeats"][i]["stages"]
                j = next(
                    (
                        k
                        for k, (a, b) in enumerate(zip(st, modal_stages))
                        if a["sha"] != b["sha"]
                    ),
                    None,
                )
                firsts.append(
                    f"{st[j]['stage']}/{st[j]['module']}#{j}"
                    if j is not None
                    else "output only"
                )
            res[f"{label} deviating"] = len(dev)
            res[f"{label} first differing stage"] = dict(collections.Counter(firsts))
        res["distinct outputs"] = len(set(outputs))
        out[case] = res
    return out


for arg in sys.argv[1:]:
    folder = Path(arg)
    print(f"== {folder.name}")
    print(
        " machine:",
        (folder / "machine.txt").read_text().replace("\n", " | ")[:400]
        if (folder / "machine.txt").exists()
        else "-",
    )
    print(" micro:", json.dumps(micro(folder)))
    for case, res in real(folder).items():
        print(f" {case}:", json.dumps(res))
