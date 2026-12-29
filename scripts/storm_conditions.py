"""Save the wind and freezing level off the coast for each scored weekend, so the evaluation page can sort storms by type.

    python scripts/storm_conditions.py            # every scored weekend that is not saved yet
    python scripts/storm_conditions.py --force    # all of them again

Source: archived GFS values at Quillayute from Open-Meteo's historical forecast API (no key, a request or two per season).
Its freezing levels were checked against 204 Quillayute soundings from the scored weekends: r = 0.89, typical difference
about 210 ft. The winds were not checked. It is used instead of the soundings because one request covers a season and none are missing.

Writes data/evaluation/storm_conditions.json: {Friday: [[hours after Friday 12Z, freezing level ft, 700 hPa wind direction,
700 hPa wind speed m/s], ...]}, every 6 hours to Monday 12Z. scripts/build_evaluation_json.py turns that into one freezing level
and one wind direction per weekend, weighted toward the days when the snow fell. Needs only requests.
"""
import argparse
import json
from datetime import datetime, timedelta
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "evaluation" / "storm_conditions.json"
URL = "https://historical-forecast-api.open-meteo.com/v1/forecast"
QUILLAYUTE = {"latitude": 47.94, "longitude": -124.56}
FIELDS = ("freezing_level_height", "wind_direction_700hPa", "wind_speed_700hPa")
M_TO_FT = 3.2808


def scored_weekends():
    names = [p.stem.replace("score_", "") for d in ("backfill", ".") for p in (ROOT / "data" / "evaluation" / d).glob("score_*.json")]
    return sorted(set(names))


def load():
    return json.loads(OUT.read_text(encoding="utf-8")) if OUT.exists() else {}


def fetch(first_day, last_day):
    """{time: (freezing level, direction, speed)} by the hour, from the first Friday to the Monday after the last one."""
    end = (datetime.fromisoformat(last_day) + timedelta(days=3)).date().isoformat()
    r = requests.get(URL, params={**QUILLAYUTE, "start_date": first_day, "end_date": end, "hourly": ",".join(FIELDS),
                                  "models": "gfs_global", "wind_speed_unit": "ms"}, timeout=60)
    r.raise_for_status()
    h = r.json()["hourly"]
    return dict(zip(h["time"], zip(*(h[f] for f in FIELDS))))


def update(force=False):
    saved = {} if force else load()
    todo = [d for d in scored_weekends() if d not in saved]
    while todo:
        group = [d for d in todo if (datetime.fromisoformat(d) - datetime.fromisoformat(todo[0])).days < 200]   # about a season a request
        todo = todo[len(group):]
        hours = fetch(group[0], group[-1])
        for day in group:
            start, rows = datetime.fromisoformat(day) + timedelta(hours=12), []
            for h in range(0, 73, 6):
                v = hours.get(f"{start + timedelta(hours=h):%Y-%m-%dT%H:%M}")
                if v and None not in v:
                    rows.append([h, round(v[0] * M_TO_FT), round(v[1]), round(v[2], 1)])
            if len(rows) == 13:      # an incomplete weekend is asked for again next time
                saved[day] = rows
            else:
                print(f"{day}: only {len(rows)} of 13 times available, not saved")
    OUT.write_text("{\n" + ",\n".join(f'"{d}": {json.dumps(saved[d])}' for d in sorted(saved)) + "\n}\n", encoding="utf-8")
    print(f"storm conditions saved for {len(saved)} weekends")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--force", action="store_true", help="download every weekend again")
    update(ap.parse_args().force)
