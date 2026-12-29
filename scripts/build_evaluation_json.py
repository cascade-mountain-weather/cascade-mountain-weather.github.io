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

Record fields (inches), per weekend and area:
  obs       [low, mid, high]   observed snowfall estimate over the NBM window (Friday 12Z to Monday 12Z)
  obs_ours  [low, mid, high]   the same over the author's own period (4 am Friday to 4 am Monday); only
                               present when it differs, i.e. when the author's forecast was saved
  nbm       [p25, p50, p75]
  ours      [low, high] or null
  hrrr|rrfs|hrdps  x   weekend total built from more than one run (scripts/weekend_runs.py); each weekend's `runs` lists them:
            {model: [[cycle, first day, last day], ...]}, days counted from 1
  days      {day1|day2|day3: {obs: [...], nbm: [...], hrrr: x, hrdps: x, coco: {...}}}  for the per-day view and the
            Friday comparison (HRRR and HRDPS run 48 hours, so they have a value for day1 only; HRDPS only for weekends
            scored live, since it is not archived)
  periods   {fri_day|fri_night|sat_day|sat_night|sun_day|sun_night: {obs: [...], nbm: [...], hrrr: x, hrdps: x}}   the six
            12 h periods (day 12Z-0Z, night 0Z-12Z). The NBM values are scaled sums of two 6 h windows (approximate; see
            scaled_sum in scripts/nbm_snapshot.py); no CoCoRaHS (it reports once a day)
  precip    liquid precipitation, the same windows: {total|days: {day1..}|periods: {...}} each {obs: [low, mid, high],
            nbm: [x, x, x], hrrr: x, rrfs: x, hrdps: x, ours: [low, high] (total only)}. Observed is the SNOTEL stations'
            precipitation gain (lowest, mean, highest station). The NBM has no precipitation percentiles, so its value is
            one number repeated.
  coco      CoCoRaHS cross-check (volunteer stations within 25 km): {n, nr, full, med, max, top: [name, elev_ft, in]}
            for the weekend total, and the same under days. Not part of any score.
"""
import json
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
SCORE_DIRS = [ROOT / "data" / "evaluation" / "backfill", ROOT / "data" / "evaluation"]
SITES = ROOT / "data" / "nbm" / "sites.yml"
RUNS_DIR = ROOT / "data" / "forecasts"      # weekend_runs_<first-day>.json
OUT = ROOT / "assets" / "data" / "evaluation.json"

SEASONS = [
    {"id": "2026-27", "label": "2026–27", "note": ""},
    {"id": "2025-26", "label": "2025–26", "note": "Rebuilt with the new method from the model archive. These are not the numbers the original evaluation showed."},
]
PERIODS = [   # 12 h periods, UTC windows from the first Friday 12Z: day is 12Z-0Z, night 0Z-12Z
    {"id": "fri_day", "label": "Friday day"}, {"id": "fri_night", "label": "Friday night"},
    {"id": "sat_day", "label": "Saturday day"}, {"id": "sat_night", "label": "Saturday night"},
    {"id": "sun_day", "label": "Sunday day"}, {"id": "sun_night", "label": "Sunday night"},
]
PERIOD_IDS = tuple(p["id"] for p in PERIODS)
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


def precip_entry(w, ours=None):
    """One window's precipitation: observed range plus each forecast, or None when nothing was observed or forecast."""
    p = (w or {}).get("precip")
    if not p or not p.get("observed"):
        return None
    o = p["observed"]
    f = p.get("forecast") or {}
    out = {"obs": [o["low"], o["mid"], o["high"]]}
    if f.get("nbm") is not None:
        out["nbm"] = [f["nbm"]] * 3
    for m in MODELS:
        if f.get(m) is not None:
            out[m] = f[m]
    if p.get("ours"):
        out["ours"] = p["ours"]
    if p.get("observed_for_ours"):          # our range is scored over our own window
        oo = p["observed_for_ours"]
        out["obs_ours"] = [oo["low"], oo["mid"], oo["high"]]
    return out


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
    for group in (rec.get("days") or {}, rec.get("periods") or {}):
        for d in group.values():
            recenter(d.get("obs"))
            recenter(d.get("obs_ours"))


def main():
    sites = yaml.safe_load(SITES.read_text(encoding="utf-8"))["sites"]
    coords = {s["name"]: (s["lat"], s["lon"]) for s in sites}
    files = {}
    for d in SCORE_DIRS:                      # later directories win when a weekend appears twice
        for p in sorted(d.glob("score_*.json")):
            files[p.stem.replace("score_", "")] = p
    weekends, areas, records, freezing = [], {}, [], []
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
                         **({"note": "Scored against the center of the observed range."} if first_day in OBS_CENTER else {}),
                         **({"runs": {m: [[r["cycle_utc"], int(r["days"][0][3:]), int(r["days"][-1][3:])] for r in v["runs"]] for m, v in multi.items()}} if multi else {})})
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
            days = {}
            for wid, w in a["windows"].items():
                if wid.startswith("day"):
                    days[wid] = {"obs": triple(w.get("observed"), ("low", "mid", "high")), "nbm": triple(w.get("nbm"), ("p25", "p50", "p75"))}
            for wid, w in a["windows"].items():
                if wid.startswith("day"):
                    for model in MODELS:
                        if w.get(model) and w[model].get("snowfall_in") is not None:
                            days[wid][model] = w[model]["snowfall_in"]
                    c = coco(w, a, wid)
                    if c:
                        days[wid]["coco"] = c
                    if isinstance(w.get("ours"), list):          # a day-level forecast of ours, when one was saved
                        days[wid]["ours"] = w["ours"]
                        if w.get("observed_for_ours"):           # our days have their own windows (Dec 2026 on: they end at 4 pm)
                            days[wid]["obs_ours"] = triple(w["observed_for_ours"], ("low", "mid", "high"))
            rec["days"] = days
            periods = {}
            for wid, w in a["windows"].items():
                if wid in PERIOD_IDS:
                    periods[wid] = {"obs": triple(w.get("observed"), ("low", "mid", "high")), "nbm": triple(w.get("nbm"), ("p25", "p50", "p75"))}
                    for model in MODELS:
                        if w.get(model) and w[model].get("snowfall_in") is not None:
                            periods[wid][model] = w[model]["snowfall_in"]
                    if isinstance(w.get("ours"), list):          # our 12-hour call, from ours.json "periods"
                        periods[wid]["ours"] = w["ours"]
            if periods:
                rec["periods"] = periods
            if coco(tot, a, "total"):
                rec["coco"] = coco(tot, a, "total")
            prec = {}
            if precip_entry(tot):
                prec["total"] = precip_entry(tot)
                prec["total"].update({m: v["sites"][name]["liquid_in"] for m, v in multi.items() if name in v["sites"]})
            pdays = {wid: precip_entry(w) for wid, w in a["windows"].items() if wid.startswith("day") and precip_entry(w)}
            pper = {wid: precip_entry(w) for wid, w in a["windows"].items() if wid in PERIOD_IDS and precip_entry(w)}
            if pdays:
                prec["days"] = pdays
            if pper:
                prec["periods"] = pper
            if prec:
                rec["precip"] = prec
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
    out = {
        "generated_utc": f"{datetime.now(timezone.utc):%Y-%m-%dT%H:%MZ}",
        "seasons": SEASONS,
        "products": [
            {"id": "nbm", "label": "NBM", "long": "NBM median, with the 25th–75th percentile range", "kind": "range", "available": True},
            {"id": "ours", "label": "Our forecast", "long": "Our forecast range (weekend total)", "kind": "range", "available": True},
            {"id": "hrrr", "label": "HRRR", "long": "HRRR (single value; 48-hour runs, so weekend totals add later runs)", "kind": "point", "available": True},
            {"id": "rrfs", "label": "RRFS", "long": "RRFS (single value; 84-hour runs, so most weekend totals add a later run)", "kind": "point", "available": True},
            {"id": "hrdps", "label": "HRDPS", "long": "HRDPS (single value; 48-hour runs, so weekend totals add later runs; assumes 10:1 snow ratio)", "kind": "point", "available": True},
        ],
        "periods": PERIODS,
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
