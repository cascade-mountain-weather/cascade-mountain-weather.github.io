"""Full weekend snowfall for HRRR, RRFS and HRDPS, for the evaluation page.

    python scripts/weekend_runs.py --first-day 2026-12-25
    python scripts/weekend_runs.py --all            # every saved weekend that has no file yet
    python scripts/weekend_runs.py --all --force    # redo them all (--models hrdps for one model only)

The weekend is Friday 12Z to Monday 12Z (4 am to 4 am Pacific). HRRR and HRDPS run 48 hours and RRFS 84, so a Thursday run stops
short of Monday. Each total starts with the run saved in the snapshot (the one that existed when the forecast was written) and
keeps everything it has, to its last hour. The hours after that come from the next runs, one every 6 hours, each adding only the
hours no earlier run reached:

    HRRR   Thu 18Z run: Fri 12Z to Sat 18Z, then Fri 00Z run: Sat 18Z to Sun 00Z, Fri 06Z run: Sun 00Z to 06Z, ... Sat 12Z run

So every hour comes from the first run that reached it, about two days ahead for HRRR and HRDPS. That is still less lead time than
the NBM and our forecast have for Sunday, and the page says so. If a run is missing, the next one covers its hours too.

Run it after the weekend. Writes data/forecasts/weekend_runs_<first-day>.json, which scripts/build_evaluation_json.py adds to the
weekend totals. A model that cannot cover every hour is left out, never filled with part of a weekend; with --force its old
entry is dropped too, so all totals use the same method. HRDPS runs are only kept for a few weeks. Needs Herbie.
"""
import argparse
import json
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "data" / "forecasts"
SNAPSHOT_DIRS = [ROOT / "data" / "evaluation" / "backfill", OUT_DIR]
STEP = 6            # hours between runs
MAX_MISSING = 3     # runs in a row that may be missing before the model is given up


def snapshots():
    return {p.stem.replace("nbm_snapshot_", ""): p for d in SNAPSHOT_DIRS for p in sorted(d.glob("nbm_snapshot_*.json"))}


def out_path(first_day):
    return OUT_DIR / f"weekend_runs_{first_day}.json"


def model_weekend(model, cycle, start, end, sites):
    """One model's weekend: {"runs": [{"cycle_utc", "from_utc", "to_utc"}], "sites": {name: {"snowfall_in"}}}. Raises if hours are missing."""
    import numpy as np
    import pandas as pd
    import hires_models as hm
    import nbm_snapshot as nbm

    grid, stamp = nbm.Grid(sites), "%Y-%m-%dT%H:%MZ"
    total, runs, t, missing = np.zeros(len(sites)), [], start, 0
    while t < end:
        reach = min(end, cycle + pd.Timedelta(hours=hm.max_hours(model)))
        if reach > t:
            try:
                a, b = (hm.cumulative_snow(model, cycle, int((x - cycle).total_seconds() // 3600), grid) for x in (t, reach))
                if np.isnan(a).any() or np.isnan(b).any():
                    raise ValueError("no values")
                total = total + np.maximum(b - a, 0)
                runs.append({"cycle_utc": cycle.strftime(stamp), "from_utc": t.strftime(stamp), "to_utc": reach.strftime(stamp)})
                t, missing = reach, 0
            except Exception as exc:  # noqa: BLE001 -- a run that is not in the archive; the next one covers its hours
                missing += 1
                if missing > MAX_MISSING:
                    raise RuntimeError(f"nothing from {t:%a %H}Z on, last tried the {cycle:%a %d %H}Z run ({str(exc)[:80]})") from exc
        cycle = cycle + pd.Timedelta(hours=STEP)
    return {"runs": runs, "sites": {s["name"]: {"snowfall_in": nbm.r(total[k])} for k, s in enumerate(sites)}}


def weekend(job):
    first_day, only = job
    import pandas as pd
    import yaml
    snap = json.loads(snapshots()[first_day].read_text(encoding="utf-8"))
    sites = [s for s in yaml.safe_load((ROOT / "data" / "nbm" / "sites.yml").read_text(encoding="utf-8"))["sites"] if s["name"] in snap["sites"]]
    days = [snap["windows"][w] for w in sorted(snap["windows"]) if w.startswith("day")]
    start, end = pd.Timestamp(days[0]["start_utc"].rstrip("Z")), pd.Timestamp(days[-1]["end_utc"].rstrip("Z"))
    path, notes = out_path(first_day), []
    models = json.loads(path.read_text(encoding="utf-8"))["models"] if path.exists() else {}
    for model, saved in (snap.get("hires") or {}).items():
        if only and model not in only:
            continue
        models.pop(model, None)
        try:
            models[model] = model_weekend(model, pd.Timestamp(saved["cycle_utc"].rstrip("Z")), start, end, sites)
        except Exception as exc:  # noqa: BLE001 -- one missing model must not lose the others
            notes.append(f"{model}: {str(exc)[:160]}")
    if models:
        path.write_text(json.dumps({"first_day_local": first_day, "models": models}, indent=1), encoding="utf-8")
    elif path.exists():
        path.unlink()
    return first_day, {m: f"{len(v['runs'])} runs from {v['runs'][0]['cycle_utc'][5:13]}Z" for m, v in models.items()}, notes


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--first-day", help="the Friday of the weekend, YYYY-MM-DD")
    ap.add_argument("--all", action="store_true", help="every saved weekend")
    ap.add_argument("--force", action="store_true", help="redo weekends that already have a file")
    ap.add_argument("--models", nargs="+", choices=("hrrr", "rrfs", "hrdps"), help="only these models; the others keep their saved totals")
    args = ap.parse_args()
    if not args.all and not args.first_day:
        ap.error("give --first-day or --all")
    todo = [(d, args.models) for d in (sorted(snapshots()) if args.all else [args.first_day]) if args.force or not out_path(d).exists()]
    with ProcessPoolExecutor(max_workers=min(4, len(todo) or 1)) as pool:
        for first_day, models, notes in pool.map(weekend, todo):
            print(first_day, models or "nothing written", *notes, flush=True)


if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    main()
