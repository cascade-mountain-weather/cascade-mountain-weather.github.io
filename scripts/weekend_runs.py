"""Weekend totals for HRRR, RRFS and HRDPS, for the evaluation page, built from more than one run.

    python scripts/weekend_runs.py --first-day 2026-12-25
    python scripts/weekend_runs.py --all            # every saved weekend that has no file yet
    python scripts/weekend_runs.py --all --force    # redo them all

HRRR and HRDPS run 48 hours and RRFS 84, so one run seldom covers the whole weekend. For each model this takes the run saved in
the snapshot (the one that existed when the forecast was written) for every full day it reaches, then a newer run started
at the beginning of the first missing day (12Z) for as many days as that one reaches, and so on to Monday 12Z. The later
runs have a much shorter lead time than the NBM and our forecast, which come from one time on Thursday; the page says so.

Run it after the weekend. Writes data/forecasts/weekend_runs_<first-day>.json, which scripts/build_evaluation_json.py adds to
the weekend totals. A model whose later runs cannot be downloaded is left out, never filled with part of a weekend
(HRDPS is only kept for a few weeks). Needs Herbie, like scripts/hires_models.py.
"""
import argparse
import json
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "data" / "forecasts"
SNAPSHOT_DIRS = [ROOT / "data" / "evaluation" / "backfill", OUT_DIR]
FIELDS = ("snowfall_in", "liquid_in")


def snapshots():
    return {p.stem.replace("nbm_snapshot_", ""): p for d in SNAPSHOT_DIRS for p in sorted(d.glob("nbm_snapshot_*.json"))}


def model_weekend(model, saved, days, sites):
    """One model's weekend: {"runs": [{"cycle_utc", "days"}], "sites": {name: {"snowfall_in", "liquid_in"}}}, or None."""
    import numpy as np
    import pandas as pd
    import hires_models as hm
    import nbm_snapshot as nbm

    names = [s["name"] for s in sites]
    first = []                                      # the leading days the saved run covers, with a value at every site
    for wid, _, _ in days:
        if any(((saved["sites"].get(n) or {}).get(f) or {}).get(wid) is None for n in names for f in FIELDS):
            break
        first.append(wid)
    total = {f: np.array([sum(saved["sites"][n][f][w] for w in first) for n in names], dtype=float) for f in FIELDS}
    runs = [{"cycle_utc": saved["cycle_utc"], "days": first}] if first else []
    grid = nbm.Grid(sites)
    i = len(first)
    while i < len(days):
        cycle = pd.Timestamp(days[i][1].rstrip("Z"))
        covered = [d for d in days[i:] if (pd.Timestamp(d[2].rstrip("Z")) - cycle).total_seconds() / 3600 <= hm.max_hours(model)]
        fxx = int((pd.Timestamp(covered[-1][2].rstrip("Z")) - cycle).total_seconds() // 3600)
        for f, v in zip(FIELDS, hm.cumulative(model, cycle, fxx, grid)):
            total[f] = total[f] + v
        runs.append({"cycle_utc": f"{cycle:%Y-%m-%dT%H:%MZ}", "days": [d[0] for d in covered]})
        i += len(covered)
    if any(np.isnan(v).any() for v in total.values()):
        return None
    return {"runs": runs, "sites": {n: {"snowfall_in": nbm.r(total["snowfall_in"][k]), "liquid_in": nbm.r(total["liquid_in"][k], 2)}
                                    for k, n in enumerate(names)}}


def weekend(first_day):
    import yaml
    snap = json.loads(snapshots()[first_day].read_text(encoding="utf-8"))
    sites = [s for s in yaml.safe_load((ROOT / "data" / "nbm" / "sites.yml").read_text(encoding="utf-8"))["sites"] if s["name"] in snap["sites"]]
    days = [(w, snap["windows"][w]["start_utc"], snap["windows"][w]["end_utc"]) for w in sorted(snap["windows"]) if w.startswith("day")]
    models, notes = {}, []
    for model, saved in (snap.get("hires") or {}).items():
        try:
            got = model_weekend(model, saved, days, sites)
        except Exception as exc:  # noqa: BLE001 -- one missing model must not lose the others
            got = None
            notes.append(f"{model}: {str(exc)[:100]}")
        if got:
            models[model] = got
    if models:
        (OUT_DIR / f"weekend_runs_{first_day}.json").write_text(json.dumps({"first_day_local": first_day, "models": models}, indent=1), encoding="utf-8")
    return first_day, {m: [f"{r['cycle_utc'][5:13]}Z x{len(r['days'])}" for r in v["runs"]] for m, v in models.items()}, notes


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--first-day", help="the Friday of the weekend, YYYY-MM-DD")
    ap.add_argument("--all", action="store_true", help="every saved weekend")
    ap.add_argument("--force", action="store_true", help="redo weekends that already have a file")
    args = ap.parse_args()
    if not args.all and not args.first_day:
        ap.error("give --first-day or --all")
    todo = [d for d in (sorted(snapshots()) if args.all else [args.first_day])
            if args.force or not (OUT_DIR / f"weekend_runs_{d}.json").exists()]
    with ProcessPoolExecutor(max_workers=min(4, len(todo) or 1)) as pool:
        for first_day, models, notes in pool.map(weekend, todo):
            print(first_day, models or "nothing written", *notes, flush=True)


if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    main()
