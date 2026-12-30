"""Save the WeatherNext 3 ensemble's snowfall totals for our sites, so it can be scored against what fell.

    python scripts/wn3_snow.py            # newest run; does nothing if it is already saved

Output: data/forecasts/wn3/<YYYYMMDDHH>.json, one small file per run (not served on the site, bot-generated). Source: the
JSON files behind the meteograms on aiweatherguy.com (Google WeatherNext 3, experimental, 64 members, 6-hourly to 15 days).
Whether they keep old runs is not known, so a run that is not saved may be lost. Per site and per snow field:

  total    25th, 50th and 75th percentile across members of the snow since the start of the run, every 6 h to 10 days
  weekend  the same for our forecast days of the next weekend that starts at or after the run (scripts/post_plume.py:
           our_days, Thursday 4 pm to Monday 4 am) and for the whole weekend. Each member is totaled over the window
           first, then ranked: the difference between two medians of `total` is not the median of the window.

Fields: snow_10to1 (their 10:1 ratio) and snow_ratio (their "realistic ratio"). Inches, at their grid elevation.
"""
import json
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd
import requests

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "forecasts" / "wn3"
BASE = "https://aiweatherguy.com/meteograms/"
FIELDS = {"snow_10to1": "snow_total", "snow_ratio": "snow_var_total"}
SITES = {"Mt. Baker": "mtbaker", "Washington Pass": "washingtonpass", "Stevens Pass": "stevens",
         "Hurricane Ridge": "hurricane", "Blewett Pass": "blewett", "Snoqualmie Pass": "snoqualmie", "Crystal": "crystal",
         "Paradise": "paradise", "White Pass": "whitepass", "Mission Ridge": "mission", "Mt. Hood": "timberline"}
LAST_H = 240
session = requests.Session()
session.headers["User-Agent"] = "forecast-verification"


def get(path):
    for k in range(3):
        try:
            r = session.get(BASE + path, timeout=30)
            r.raise_for_status()
            return r.json()
        except (requests.RequestException, ValueError):
            if k == 2:
                raise
            time.sleep(2 * (k + 1))


def next_weekend(init):
    """[(label, start, end)] in UTC: Friday, Saturday, Sunday and the total, for the first weekend starting at or after init."""
    d = init.normalize()
    while d.dayofweek != 4 or d < init:
        d += pd.Timedelta(days=1)
    day, end = pd.Timedelta(days=1), d + pd.Timedelta(days=3, hours=12)
    return d, [("Fri", d, d + day), ("Sat", d + day, d + 2 * day), ("Sun", d + 2 * day, end), ("total", d, end)]


def quantiles(a):
    return [round(float(v), 2) for v in np.percentile(a, (25, 50, 75))]


def main():
    init = pd.Timestamp(get("manifest.json")["fields"]["snow_total"]["synoptic_init"])
    path = OUT / f"{init:%Y%m%d%H}.json"
    if path.exists():
        print(f"already have {init:%Y-%m-%d %H}Z")
        return
    friday, windows = next_weekend(init)
    sites = {}
    for name, city in SITES.items():
        site = {}
        for key, field in FIELDS.items():
            d = get(f"data/{field}/{city}.json")
            if pd.Timestamp(d["init"]) != init:
                sys.exit(f"{name} {field} is from {d['init']}, not {init}: the site is updating, try again later")
            m, hours = np.array(d["values"], dtype=float), d["hours"]     # members x hours, running totals
            if m.ndim != 2 or m.shape[1] != len(hours) or len(m) < 20 or np.isnan(m).any() or hours[0] != 6:
                sys.exit(f"{name} {field}: unexpected layout {m.shape}")
            at = {0: np.zeros(len(m)), **{h: m[:, k] for k, h in enumerate(hours)}}
            wk = {}
            for label, s, e in windows:
                a, b = (int((t - init) / pd.Timedelta(hours=1)) for t in (s, e))
                if a in at and b in at:
                    wk[label] = quantiles(at[b] - at[a])
            keep = [h for h in hours if h <= LAST_H]
            site[key] = {"total": {p: [quantiles(at[h])[q] for h in keep] for q, p in enumerate(("p25", "p50", "p75"))},
                         "weekend": wk}
            ft = re.search(r"elevation:\s*(\d+)\s*ft", d["title"])
            site["elevation_ft"] = int(ft[1]) if ft else None
            time.sleep(.2)
        sites[name] = site
    out = {"schema": 1, "model": "WeatherNext 3", "members": len(m), "init_utc": f"{init:%Y-%m-%dT%H:%MZ}",
           "saved_utc": f"{datetime.now(timezone.utc):%Y-%m-%dT%H:%MZ}",
           "source": "aiweatherguy.com meteograms (Google WeatherNext 3, experimental)", "units": "inches of snow",
           "hours": keep, "weekend_first_day": f"{friday:%Y-%m-%d}",
           "weekend_windows": {la: [f"{s:%Y-%m-%dT%H:%MZ}", f"{e:%Y-%m-%dT%H:%MZ}"] for la, s, e in windows},
           "weekend_order": ["p25", "p50", "p75"], "sites": sites}
    OUT.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(out, separators=(",", ":")), encoding="utf-8")
    print(f"wrote {path} ({len(sites)} sites, weekend of {friday:%b %d})")


if __name__ == "__main__":
    main()
