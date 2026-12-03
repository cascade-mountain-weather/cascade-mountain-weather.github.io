"""Extract this week's NBM forecast at every ski-tool zone for the ski tool (needs Herbie: run in the cmw-herbie env).

    python scripts/ski_nbm.py                       # today and the next three days (Pacific), newest long cycle
    python scripts/ski_nbm.py --first-day 2026-10-09 --days 3 --cycle "2026-10-07 19:00"

Output: data/ski/nbm_extract.json (raw numbers per zone and local day); scripts/ski_features.py --real turns it into assets/data/ski_features.json.

For each local day D at each zone's forecast point (the nearest 2.5 km NBM grid point, not corrected for elevation):
  new snow        24 h ending at 00Z after the ski day (about 4-5 pm local): four 6 h NBM windows combined with the fitted scaled sum
                  (nbm_snapshot.scaled_sum), median with 25th and 75th percentile, plus the sum of the deterministic values
  liquid          the NBM deterministic 6 h liquid precipitation over the same windows
  prior snow      the same snowfall estimate over the 24 h ending 12Z on the ski day (about 4 am local). Windows that began before
                  this cycle (the first day) come from the newest long cycle at or before their start
  snow ratio      SNOWLR 50th percentile, at the forecast hour nearest the middle of the ski day (snow-to-liquid ratio, the powder proxy)
  snow level      mean SNOWLVL 50th percentile over the ski window (07:00-16:00 local), feet MSL
  gust            maximum 10 m gust, mph;  cloud, visibility, temperature: means over the ski window (cloud %, miles, F)
  hourly          per zone and day, every forecast hour with a real file whose valid time falls 08:00-16:00 local (hourly to F48, every third hour from
                  F50): 1-hour liquid precipitation, temperature, gust, cloud, visibility and snow level. The page's timing recommender reads it.
Forecast hours with a real file are hourly to F48 and every third hour from F50 (docs/nbm_fields.md); the daily numbers above sample every third of those.
Nothing is invented: a value that cannot be read is left null and the tool says so.
"""
import argparse
import json
import re
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd
import yaml

sys.path.insert(0, str(Path(__file__).resolve().parent))
import nbm_plume as pl  # noqa: E402
import nbm_snapshot as nbm  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
DEST = ROOT / "data" / "ski" / "destinations.yml"
OUT = ROOT / "data" / "ski" / "nbm_extract.json"
PT = ZoneInfo("America/Los_Angeles")
M_TO_FT = 3.28084
MS_TO_MPH = 2.23694


def real_hours(cycle, start, end, thin=True):
    """Forecast hours whose valid time is in [start, end] (naive UTC) and that have a real NBM file, thinned to every third (or all of them)."""
    out = []
    for t in pd.date_range(start, end, freq="h"):
        f = int((t - cycle).total_seconds() // 3600)
        if f < 1:
            continue
        if f <= 48 and (not thin or f % 3 == 0):
            out.append(f)
        elif f >= 50 and (f - 50) % 3 == 0:
            out.append(f)
    return out


def local_day(d):
    """(ski window start, end, snow window start, end) in naive UTC for local date d."""
    s = datetime(d.year, d.month, d.day, 7, tzinfo=PT).astimezone(timezone.utc).replace(tzinfo=None)
    e = datetime(d.year, d.month, d.day, 16, tzinfo=PT).astimezone(timezone.utc).replace(tzinfo=None)
    snow_end = pd.Timestamp(e).ceil("6h")
    return pd.Timestamp(s), pd.Timestamp(e), snow_end - pd.Timedelta(hours=24), snow_end


def cycle_for(cycle, start):
    """The extract's cycle if it covers a window starting at `start`, else the newest long cycle at or before that start."""
    if start >= cycle:
        return cycle
    c = start.floor("h")
    while c.hour not in nbm.LONG_CYCLES:
        c -= pd.Timedelta(hours=1)
    return c


def snow_6h(cache, cycle, start, grid, n):
    """nbm.snowfall_window for the 6 h from `start`, fetched once; {"method": None} if it cannot be read."""
    if start not in cache:
        end = start + pd.Timedelta(hours=6)
        try:
            cache[start] = nbm.snowfall_window(cycle_for(cycle, start), start, end, grid, n)
        except Exception as exc:
            print(f"    snow window ending {end:%d %HZ} failed: {str(exc)[:80]}", file=sys.stderr)
            cache[start] = {"method": None}
    return cache[start]


def field(cycle, f, grid, search):
    return nbm.fetch(nbm.herbie_for(cycle, f), grid, search)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--cycle", help='UTC cycle, e.g. "2026-10-07 19:00" (default: newest long cycle that reaches the last day)')
    ap.add_argument("--first-day", help="first local date, YYYY-MM-DD (default: today, Pacific)")
    ap.add_argument("--days", type=int, default=4)
    a = ap.parse_args()

    cfg = yaml.safe_load(DEST.read_text(encoding="utf-8"))
    zones = cfg["zones"]
    sites = [{"name": z["id"], "lat": z["forecast_point"]["lat"], "lon": z["forecast_point"]["lon"]} for z in zones]
    today = datetime.now(PT).date()
    first = datetime.strptime(a.first_day, "%Y-%m-%d").date() if a.first_day else today
    days = [first + timedelta(days=k) for k in range(a.days)]
    wins = [local_day(d) for d in days]
    last_end = max(w[3] for w in wins)
    cycle = pd.Timestamp(a.cycle) if a.cycle else None
    if cycle is None:
        # newest long cycle that still has a real file at the last hour needed
        need = int((last_end - pd.Timestamp(datetime.now(timezone.utc)).tz_localize(None).floor("h")).total_seconds() // 3600) + 30
        cycle = pl.newest_long_cycle(max(need, 80))
    if not a.first_day:
        # a day whose 24 h snow window began before this cycle cannot be forecast whole (usually today): start at the first one that can,
        # and keep the day count so the page always has a full set
        while wins[0][2] < cycle:
            first += timedelta(days=1)
            days = [first + timedelta(days=k) for k in range(a.days)]
            wins = [local_day(d) for d in days]
            last_end = max(w[3] for w in wins)
    print(f"cycle {cycle:%Y-%m-%d %H}Z; days {days[0]} to {days[-1]}; last forecast hour F{int((last_end - cycle).total_seconds() // 3600)}")
    grid = nbm.Grid(sites)
    n = len(sites)
    t0 = time.time()
    res = {z["id"]: [] for z in zones}
    snow_cache = {}      # 6 h snowfall windows by start time: neighbouring days share them
    for d, (ws, we, ss, se) in zip(days, wins):
        print(f"{d}: ski window {ws:%d %HZ}-{we:%d %HZ}, snow window {ss:%d %HZ}-{se:%d %HZ}  ({time.time() - t0:.0f}s)")
        # snow and liquid: four 6 h windows
        parts, qpf = [], []
        for k in range(4):
            s6, e6 = ss + pd.Timedelta(hours=6 * k), ss + pd.Timedelta(hours=6 * (k + 1))
            parts.append(snow_6h(snow_cache, cycle, s6, grid, n))
            q = pl.liquid_window(cycle, s6, e6, grid)
            qpf.append(q)
        sn = nbm.scaled_sum(parts)
        # overnight: the 24 h ending 12Z on the ski day
        ps = pd.Timestamp(d) - pd.Timedelta(hours=12)
        prior = nbm.scaled_sum([snow_6h(snow_cache, cycle, ps + pd.Timedelta(hours=6 * k), grid, n) for k in range(4)])
        liquid = None if any(q is None for q in qpf) else sum(qpf)
        # point fields over the ski window
        hrs = real_hours(cycle, ws, we)
        # every real hour, for the timing recommender: the ski day (8 am-4 pm) plus two hours either side (6-8 am, 4-6 pm), which only the
        # improving/deteriorating call reads (assets/ski-model.js); the ski-window means above still use the 07:00-16:00 hours in hrs
        hrs_all = real_hours(cycle, ws - pd.Timedelta(hours=1), we + pd.Timedelta(hours=2), thin=False)
        cache = {}
        for f in sorted(set(hrs) | set(hrs_all)):
            cache[f] = {
                "tmp": field(cycle, f, grid, rf":TMP:2 m above ground:{f} hour fcst:$") - 273.15,
                "gust": field(cycle, f, grid, rf":GUST:10 m above ground:{f} hour fcst:$") * MS_TO_MPH,
                "tcdc": field(cycle, f, grid, rf":TCDC:(surface|reserved):{f} hour fcst:$"),
                "vis": field(cycle, f, grid, rf":VIS:surface:{f} hour fcst:$") / 1609.34,
                "snowlvl": field(cycle, f, grid, rf":SNOWLVL:surface:{f} hour fcst:50% level:$") * M_TO_FT,
            }
            if f in hrs_all:      # the 1-hour liquid precipitation ending at this hour (kg/m2 -> inches)
                cache[f]["apcp"] = field(cycle, f, grid, rf":APCP:surface:{f - 1}-{f} hour acc fcst:$") / 25.4
        series = {k: [cache[f][k] for f in hrs] for k in ("tmp", "gust", "tcdc", "vis", "snowlvl")}
        mid = ws + (we - ws) / 2
        fm = min(real_hours(cycle, ws - pd.Timedelta(hours=3), we + pd.Timedelta(hours=3)) or hrs or [0], key=lambda f: abs((cycle + pd.Timedelta(hours=f)) - mid)) if hrs else None
        ratio = field(cycle, fm, grid, rf":SNOWLR:surface:{fm} hour fcst:50% level:$") if fm else np.full(n, np.nan)
        stack = lambda k: np.vstack(series[k]) if series[k] else np.full((1, n), np.nan)
        for i, z in enumerate(zones):
            hourly = {"lh": [], "block": [], "precip_in": [], "temp_f": [], "gust_mph": [], "cloud_pct": [], "vis_mi": [], "snow_level_ft": []}
            for f in hrs_all:
                c = cache[f]
                v = lambda x, nd: None if np.isnan(x[i]) else round(float(x[i]), nd)
                hourly["lh"].append((cycle + pd.Timedelta(hours=f)).tz_localize("UTC").astimezone(PT).hour)
                hourly["block"].append(1 if f <= 48 else 3)       # hours of the day this sample stands for
                hourly["precip_in"].append(v(c["apcp"], 3))
                hourly["temp_f"].append(None if np.isnan(c["tmp"][i]) else round(float(c["tmp"][i]) * 9 / 5 + 32))
                hourly["gust_mph"].append(v(c["gust"], 0))
                hourly["cloud_pct"].append(v(c["tcdc"], 0))
                hourly["vis_mi"].append(v(c["vis"], 1))
                hourly["snow_level_ft"].append(v(c["snowlvl"], 0))
            # the two 6 h liquid totals that cover the ski day (they end 18Z and 00Z, about 10 am and 4 pm): the only precipitation timing
            # the NBM has beyond 48 h, when its files carry a 1 h snapshot every third hour and miss rain that falls in between
            hourly["blocks"] = [{"end_lh": (ss + pd.Timedelta(hours=6 * (k + 1))).tz_localize("UTC").astimezone(PT).hour, "liquid_in": nbm.r(qpf[k][i], 2)}
                                for k in (2, 3) if qpf[k] is not None]
            g = lambda arr, fn: nbm.r(fn(arr[:, i]), 1) if arr.size and not np.isnan(arr[:, i]).all() else None
            res[z["id"]].append({
                "date": str(d), "hours_sampled": hrs,
                "snow_method": sn.get("method"),
                "snow_p25_in": nbm.r(sn["p25"][i], 1) if sn.get("method") else None,
                "snow_p50_in": nbm.r(sn["p50"][i], 1) if sn.get("method") else None,
                "snow_p75_in": nbm.r(sn["p75"][i], 1) if sn.get("method") else None,
                "snow_det_in": nbm.r(sn["deterministic"][i], 1) if sn.get("method") and "deterministic" in sn else None,
                "liquid_in": nbm.r(liquid[i], 2) if liquid is not None else None,
                **{f"prior_snow_{p}_in": nbm.r(prior[p][i], 1) if prior.get("method") else None for p in ("p25", "p50", "p75")},
                "prior_snow_from_cycle_utc": f"{cycle_for(cycle, ps):%Y-%m-%dT%H:%MZ}",
                "snow_ratio": nbm.r(ratio[i], 1) if not np.isnan(ratio[i]) else None,
                "snow_level_ft": g(stack("snowlvl"), np.nanmean) if series["snowlvl"] else None,
                "gust_mph": g(stack("gust"), np.nanmax) if series["gust"] else None,
                "cloud_pct": g(stack("tcdc"), np.nanmean) if series["tcdc"] else None,
                "vis_mi": g(stack("vis"), np.nanmean) if series["vis"] else None,
                "temp_f": nbm.r(np.nanmean(stack("tmp")[:, i]) * 9 / 5 + 32, 0) if series["tmp"] and not np.isnan(stack("tmp")[:, i]).all() else None,
                "hourly": hourly,
            })
    out = {"schema": 1, "generated_utc": f"{datetime.now(timezone.utc):%Y-%m-%dT%H:%MZ}", "cycle_utc": f"{cycle:%Y-%m-%dT%H:%MZ}",
           "model": "NOAA National Blend of Models (core CONUS, 2.5 km), via Herbie", "km_to_grid_point": dict(zip(res, grid.km)),
           "windows_utc": [{"date": str(d), "ski": [f"{w[0]:%Y-%m-%dT%H:%MZ}", f"{w[1]:%Y-%m-%dT%H:%MZ}"], "snow": [f"{w[2]:%Y-%m-%dT%H:%MZ}", f"{w[3]:%Y-%m-%dT%H:%MZ}"]} for d, w in zip(days, wins)],
           "notes": ["Nearest grid point to each zone's forecast point; temperature, snowfall and wind are not corrected for the elevation of the point.",
                     "Snowfall is the median of the NBM (with 25th and 75th percentiles) over the 24 hours ending 00Z after the ski day, from four 6 h windows combined with the fitted scaled sum.",
                     "Prior snow is the same estimate over the 24 hours ending 12Z on the ski day; windows before this cycle come from an earlier long cycle.",
                     "Snow level, gust, cloud, visibility and temperature are over 07:00 to 16:00 local time (Pacific)."],
           "zones": res}
    OUT.write_text(json.dumps(out, indent=1), encoding="utf-8")
    print(f"wrote {OUT} in {time.time() - t0:.0f}s")


if __name__ == "__main__":
    main()
