"""Build assets/data/evaluation.json for the evaluation page from the scored weekends.

    python scripts/build_evaluation_json.py

Reads every data/evaluation/backfill/score_*.json (season rebuild) and data/evaluation/score_*.json (live
weekends, once the Monday workflow writes them), plus data/nbm/sites.yml for the map coordinates, and writes
one tidy file the page reads in the browser. All statistics are computed in the browser from the records, so
a new product (HRRR, HRDPS) is just another field on each record; nothing here needs to change for it except
adding the field.

Seasons run September to August and are named by their two years (2025-26). Each weekend is tagged with its
season so the page can filter. `SEASONS` lists every season the page offers, including the current one before it
has any weekends. Test weekends from before a season's first real forecast go in PRESEASON and are left out.

Weekend fields the page sorts storms by:
  size      storm size in inches, halfway between the average forecast and what fell, over all areas. Sorting by what fell
            alone would make every product look too low in big storms.
  fz, dir   freezing level (ft) and 700 hPa wind direction at Quillayute, weighted toward the days when the snow fell
            (scripts/storm_conditions.py). Missing until that weekend's conditions are saved.

The records below are built in full, then trim() keeps only what the page shows: weekend totals, no days, 12-hour periods
or precipitation. Those stay in data/evaluation/score_*.json.

Record fields (inches), per weekend and area:
  obs       [low, mid, high]   observed snowfall estimate over the NBM window (Friday 12Z to Monday 12Z)
  obs_ours  [low, mid, high]   the same over the author's own period (4 am Friday to 4 am Monday); only
                               present when it differs, i.e. when the author's forecast was saved
  nbm       [p25, p50, p75]
  ours      [low, high] or null
  hrrr|rrfs|hrdps  x   weekend total, Friday 12Z to Monday 12Z, built from several runs (scripts/weekend_runs.py)
  days      {day1|day2|day3: {obs: [...]}}  used here only, to weight the storm conditions
  coco      CoCoRaHS cross-check (volunteer stations within 25 km): {n, nr, full, med, max, top: [name, elev_ft, in]}
            for the weekend total. Not part of any score.
"""
import json
import math
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
SCORE_DIRS = [ROOT / "data" / "evaluation" / "backfill", ROOT / "data" / "evaluation"]
SITES = ROOT / "data" / "nbm" / "sites.yml"
CONDITIONS = ROOT / "data" / "evaluation" / "storm_conditions.json"
RUNS_DIR = ROOT / "data" / "forecasts"      # weekend_runs_<first-day>.json
OUT = ROOT / "assets" / "data" / "evaluation.json"

SEASONS = [
    {"id": "2026-27", "label": "2026–27", "note": ""},
    {"id": "2025-26", "label": "2025–26", "note": "Rebuilt with the new method from the model archive. These are not the numbers the original evaluation showed."},
]
# Weekends scored against the CENTER of the observed range, (low + high) / 2, instead of the depth-based middle estimate
# (a manual choice for these weekends only; the saved score files are unchanged).
OBS_CENTER = {"2026-12-11"}
PRESEASON = {"2026-10-03"}   # first-day dates of test weekends before the 2026-27 forecasts began


def season_of(first_day):
    d = date.fromisoformat(first_day)
    start = d.year if d.month >= 9 else d.year - 1
    return f"{start}-{str(start + 1)[2:]}"


def coco(w, a=None, wid=None):
    """Compact CoCoRaHS summary of a scored window, with each station's value so the page can filter, or None."""
    c = (w or {}).get("cocorahs")
    if not c:
        return None
    h = c.get("highest") or {}
    out = {"n": c["n"], "nr": c["n_reporting"], "full": bool(c["complete"]), "med": c["median_in"], "max": c["max_in"],
           "top": [h.get("name"), h.get("elev_ft"), h.get("snow_in")]}
    stations = []
    for st in (a or {}).get("cocorahs_stations") or []:
        v = (st.get("windows") or {}).get(wid)
        if v and v.get("snow_in") is not None:
            stations.append([st["name"], st["elev_ft"], st["km"], v["snow_in"], bool(v["complete"])])
    if stations:
        out["st"] = stations    # [name, elevation ft, km from the site, snow in, reported every day]
    return out


MODELS = ("hrrr", "rrfs", "hrdps")   # single-valued model products


def triple(d, keys):
    if not d or any(d.get(k) is None for k in keys):
        return None
    return [d[k] for k in keys]


def recenter(t):
    """[low, mid, high] with mid replaced by the center of the range."""
    if t and len(t) == 3:
        t[1] = round((t[0] + t[2]) / 2, 1)


def recenter_record(rec):
    recenter(rec.get("obs"))
    recenter(rec.get("obs_ours"))
    for d in rec["days"].values():
        recenter(d["obs"])


def middle(rec, p):
    """(forecast, observed) for one product, the same values the page scores, or None."""
    v = rec.get(p)
    obs = (rec.get("obs_ours") or rec.get("obs")) if p == "ours" else rec.get("obs")
    if v is None or not obs:
        return None
    return (v[1] if p == "nbm" else sum(v) / 2 if p == "ours" else v), obs[1]


def mean(xs):
    xs = list(xs)
    return sum(xs) / len(xs) if xs else None


def storm_type(recs, rows):
    """Storm size, freezing level and wind direction for one weekend's records."""
    recs = [r for r in recs if r.get("obs")]
    if not recs:
        return {}
    by_product = [mean(v[0] for v in (middle(r, p) for r in recs) if v) for p in ("ours", "nbm") + MODELS]
    by_product = [x for x in by_product if x is not None]
    out = {"size": round((mean(r["obs"][1] for r in recs) + mean(by_product)) / 2, 1)} if by_product else {}
    if not rows:
        return out
    weight = {}
    for k in range(3):       # each day's 6-hourly values, counted by how much snow fell that day
        snow = mean(r["days"][f"day{k + 1}"]["obs"][1] for r in recs if r["days"].get(f"day{k + 1}", {}).get("obs")) or 0
        for step, share in enumerate((0.125, 0.25, 0.25, 0.25, 0.125)):
            h = 24 * k + 6 * step
            weight[h] = weight.get(h, 0) + share * (snow + 0.02)
    out["fz"] = round(sum(weight[h] * fz for h, fz, _, _ in rows) / sum(weight[h] for h, *_ in rows))
    x = sum(weight[h] * s * math.sin(math.radians(d)) for h, _, d, s in rows)
    y = sum(weight[h] * s * math.cos(math.radians(d)) for h, _, d, s in rows)
    out["dir"] = round(math.degrees(math.atan2(x, y))) % 360
    return out


def trim(rec):
    """Only what the page shows."""
    return {k: v for k, v in rec.items() if k != "days"}


def main():
    sites = yaml.safe_load(SITES.read_text(encoding="utf-8"))["sites"]
    coords = {s["name"]: (s["lat"], s["lon"]) for s in sites}
    files = {}
    for d in SCORE_DIRS:                      # later directories win when a weekend appears twice
        for p in sorted(d.glob("score_*.json")):
            files[p.stem.replace("score_", "")] = p
    weekends, areas, records, freezing = [], {}, [], []
    conditions = json.loads(CONDITIONS.read_text(encoding="utf-8")) if CONDITIONS.exists() else {}
    for first_day, path in sorted(files.items()):
        if first_day in PRESEASON:
            continue
        s = json.loads(path.read_text(encoding="utf-8"))
        first = date.fromisoformat(first_day)
        wi = len(weekends)
        runs_path = RUNS_DIR / f"weekend_runs_{first_day}.json"
        multi = json.loads(runs_path.read_text(encoding="utf-8"))["models"] if runs_path.exists() else {}
        weekends.append({"id": first_day, "season": season_of(first_day), "label": f"{first:%b} {first.day}–{(first + timedelta(days=2)).day}",
                         "thursday": (first - timedelta(days=1)).isoformat(), "nbm_cycle": s["nbm_cycle_utc"],
                         "has_ours": bool(s.get("our_forecast_found")),
                         **({"note": "Scored against the center of the observed range."} if first_day in OBS_CENTER else {})})
        for name, a in s["areas"].items():
            areas.setdefault(name, {"id": name, "name": name, "lat": coords.get(name, (None, None))[0], "lon": coords.get(name, (None, None))[1],
                                    "obs_stations": a.get("obs_stations"), "forecast_elev_ft": a.get("forecast_elev_ft")})
            tot = a["windows"].get("total")
            if not tot:
                continue
            rec = {"w": wi, "a": name,
                   "obs": triple(tot.get("observed"), ("low", "mid", "high")),
                   "nbm": triple(tot.get("nbm"), ("p25", "p50", "p75")),
                   "ours": tot.get("ours")}
            for m, v in multi.items():
                if name in v["sites"]:
                    rec[m] = v["sites"][name]["snowfall_in"]
            if tot.get("observed_for_ours"):
                rec["obs_ours"] = triple(tot["observed_for_ours"], ("low", "mid", "high"))
            rec["days"] = {wid: {"obs": triple(w.get("observed"), ("low", "mid", "high"))} for wid, w in a["windows"].items() if wid.startswith("day")}
            if coco(tot, a, "total"):
                rec["coco"] = coco(tot, a, "total")
            if first_day in OBS_CENTER:
                recenter_record(rec)
            records.append(rec)
        # freezing level at the sounding sites: the sounding's value (the one the sounding pages show) and the models'
        # 0 C isotherm when the snapshot saved it. Weekends scored before that was saved have the sounding only.
        if s.get("freezing_level"):
            for site, rows in s["freezing_level"].items():
                for r in rows:
                    freezing.append({"w": wi, "site": site, "valid": r["valid_utc"], "sonde": r["sounding_ft"], **r.get("models", {})})
        else:
            for site, sl in (s.get("snow_level") or {}).items():
                for r in sl["launches"]:
                    if r.get("sounding_freezing_level_ft") is not None:
                        freezing.append({"w": wi, "site": site, "valid": r["valid_utc"], "sonde": r["sounding_freezing_level_ft"]})
    for wi, w in enumerate(weekends):
        w.update(storm_type([r for r in records if r["w"] == wi], conditions.get(w["id"])))
    records = [trim(r) for r in records]
    out = {
        "generated_utc": f"{datetime.now(timezone.utc):%Y-%m-%dT%H:%MZ}",
        "seasons": SEASONS,
        "products": [
            {"id": "nbm", "label": "NBM", "long": "NBM median, with the 25th–75th percentile range", "kind": "range", "available": True},
            {"id": "ours", "label": "Our forecast", "long": "Our forecast range (weekend total)", "kind": "range", "available": True},
            {"id": "hrrr", "label": "HRRR", "long": "HRRR (single value; the Thursday run, then the next runs for the hours it does not reach)", "kind": "point", "available": True},
            {"id": "rrfs", "label": "RRFS", "long": "RRFS (single value; the Thursday run, then the next runs for the hours it does not reach)", "kind": "point", "available": True},
            {"id": "hrdps", "label": "HRDPS", "long": "HRDPS (single value; the Thursday run, then the next runs for the hours it does not reach; assumes 10:1 snow ratio)", "kind": "point", "available": True},
        ],
        "areas": list(areas.values()),
        "weekends": weekends,
        "records": records,
        "freezing_level": freezing,
    }
    OUT.write_text(json.dumps(out, separators=(",", ":")), encoding="utf-8")
    print(f"wrote {OUT.relative_to(ROOT)}: {len(weekends)} weekends, {len(areas)} areas, {len(records)} records, "
          f"{len(freezing)} launches, {OUT.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()
