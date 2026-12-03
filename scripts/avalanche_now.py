"""Fetch the current NWAC avalanche danger ratings for the ski tool and write assets/data/avalanche_now.json.

    python scripts/avalanche_now.py

The rule behind this file: an old avalanche forecast must never be shown as current. Every day entry carries the
forecast's own issue and expiry times, every zone carries the time we fetched it, and the page (assets/ski-model.js)
uses an entry only while it is unexpired AND fetched recently. A zone that cannot be fetched keeps its last entry with
its old fetch time, so it ages out on its own. The script exits non-zero after writing if any request failed, so the
workflow goes red.

Two public avalanche.org endpoints, no key:
  product    one zone's forecast: danger by elevation band for the forecast day ("current") and the next ("tomorrow")
  map-layer  all NWAC zones: one overall rating for the current period
Where both rate the same day and disagree, the higher rating wins. If the product request fails, the map layer alone
still covers the current day.

Zones are the NWAC names used in data/ski/destinations.yml (nwac_zone).
"""
import json
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import requests
import yaml

ROOT = Path(__file__).resolve().parent.parent
DESTINATIONS = ROOT / "data" / "ski" / "destinations.yml"
OUTLINES = ROOT / "assets" / "data" / "nwac_zones.geojson"      # zone ids, if the map layer is down
OUT = ROOT / "assets" / "data" / "avalanche_now.json"
MAP_URL = "https://api.avalanche.org/v2/public/products/map-layer/NWAC"
PRODUCT_URL = "https://api.avalanche.org/v2/public/product"
H = {"User-Agent": "cascade-mountain-weather.github.io", "Accept": "application/json"}
PACIFIC = ZoneInfo("America/Los_Angeles")


def parse_time(s):
    """An API timestamp as an aware datetime; the map layer leaves off the offset and means UTC."""
    t = datetime.fromisoformat(s.replace("Z", "+00:00"))
    return t if t.tzinfo else t.replace(tzinfo=timezone.utc)


def stamp(t):
    return f"{t.astimezone(timezone.utc):%Y-%m-%dT%H:%M:%SZ}"


def forecast_day(expires):
    """The day a forecast is for: NWAC issues in the evening and it expires the next evening, so the local expiry date."""
    return expires.astimezone(PACIFIC).date()


def rating(v):
    """1 (Low) to 5 (Extreme), or -1 for anything that is not a rating."""
    return v if isinstance(v, int) and 1 <= v <= 5 else -1


def get_json(url, **params):
    r = requests.get(url, params=params or None, headers=H, timeout=60)
    r.raise_for_status()
    return r.json()


def product_days(p):
    """{date: entry} from one zone's forecast product; empty for a summary or anything that is not a published forecast."""
    if p.get("product_type") != "forecast" or p.get("status") != "published":
        return {}
    issued, expires = parse_time(p["published_time"]), parse_time(p["expires_time"])
    out = {}
    for d in p.get("danger") or []:
        offset = {"current": 0, "tomorrow": 1}.get(d.get("valid_day"))
        if offset is None:
            continue
        bands = {k: rating(d.get(k)) for k in ("upper", "middle", "lower")}
        out[str(forecast_day(expires) + timedelta(days=offset))] = {
            "danger": max(bands.values()), **bands, "outlook": offset == 1,
            "issued_utc": stamp(issued), "expires_utc": stamp(expires)}
    return out


def map_days(props):
    """{date: entry} for the current period from a map-layer feature."""
    if props.get("off_season") or not props.get("start_date") or not props.get("end_date"):
        return {}
    issued, expires = parse_time(props["start_date"]), parse_time(props["end_date"])
    return {str(forecast_day(expires)): {"danger": rating(props.get("danger_level")), "outlook": False,
                                         "issued_utc": stamp(issued), "expires_utc": stamp(expires)}}


def merge(primary, check):
    """Product entries, cross-checked against the map layer: the higher rating wins, and a day only the map has is added."""
    out = {k: dict(v) for k, v in primary.items()}
    for day, m in check.items():
        p = out.get(day)
        if p is None:
            out[day] = m
        elif m["danger"] > p["danger"]:
            p["danger"] = m["danger"]
            p["raised_by_map"] = True
    return out


def main():
    cfg = yaml.safe_load(DESTINATIONS.read_text(encoding="utf-8"))
    wanted = sorted({z["nwac_zone"] for z in cfg["zones"] if z.get("nwac_zone")})
    old = json.loads(OUT.read_text(encoding="utf-8")) if OUT.exists() else {}
    errors = []

    features = {}
    try:
        for f in get_json(MAP_URL)["features"]:
            features[f["properties"]["name"]] = (f["id"], f["properties"])
    except Exception as exc:
        errors.append(f"map layer: {exc}")
    ids = {f["properties"]["zone"]: f["properties"]["id"] for f in json.loads(OUTLINES.read_text(encoding="utf-8"))["features"]}
    ids.update({name: fid for name, (fid, _) in features.items()})

    zones = {}
    for name in wanted:
        product, check, url = {}, {}, "https://nwac.us/avalanche-forecast/"
        if name not in ids:
            errors.append(f"{name}: no NWAC zone by that name (check nwac_zone in data/ski/destinations.yml)")
        else:
            try:
                p = get_json(PRODUCT_URL, type="forecast", center_id="NWAC", zone_id=ids[name])
                product = product_days(p)
                url = next((z["url"] for z in p.get("forecast_zone") or [] if z.get("id") == ids[name]), url)
            except Exception as exc:
                errors.append(f"{name} forecast: {exc}")
        if name in features:
            try:
                check = map_days(features[name][1])
                url = features[name][1].get("link") or url
            except Exception as exc:
                errors.append(f"{name} map layer: {exc}")
        days = merge(product, check)
        if days:
            zones[name] = {"fetched_utc": stamp(datetime.now(timezone.utc)), "url": url, "days": days}
        elif name in old.get("zones", {}):
            zones[name] = old["zones"][name]          # kept as it was, old fetch time included, so the page lets it expire

    OUT.write_text(json.dumps({"generated_utc": stamp(datetime.now(timezone.utc)), "source": "Northwest Avalanche Center, via api.avalanche.org",
                               "errors": errors, "zones": zones}, indent=1), encoding="utf-8")
    print(f"wrote {OUT}: {len(zones)} of {len(wanted)} zones")
    for name, z in zones.items():
        print(" ", name, {d: e["danger"] for d, e in sorted(z["days"].items())})
    if errors:
        print("\n".join(errors), file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
