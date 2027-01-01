"""Read UW WRF 10 m wind speed and gusts for our sites off the UW wind maps, for the point forecast table.

    python scripts/uw_wind_maps.py                      # newest run whose maps are all posted
    python scripts/uw_wind_maps.py --init 2026123012
    python scripts/uw_wind_maps.py --check              # score wind speed against UW's station CSVs (4 km grid)

Output: assets/data/uw_wind.json (generated, do not hand-edit), every 3 hours to 72: `wind_mph` is the speed at that
hour, `gust_mph` the highest gust of the 3 hours up to it. The colors are 5 kt wide, so values are good to about
3 mph either way. Method and map geometry are in uw_snow_maps.py; what differs for wind:

  - Barbs and pressure lines hide different pixels every hour. The max gust map (wgmax) has neither, so each site's
    pixel is chosen there once, and the other maps use the readable pixel nearest to that one.
  - wgmax is the highest gust since the run started. Where it rises, it is the window's highest gust. Where it does not,
    the hourly gust maps are used, never above wgmax (a reading above it slipped to a neighboring cell).
  - There are no station numbers for gusts, so only wind speed can be scored.
About 240 images per run: the western Washington maps, and the statewide ones for Mt. Hood.
"""
import argparse
import csv
import io
import json
import re
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime

import numpy as np
import yaml
from PIL import Image

import uw_snow_maps as uw
from uw_snow_maps import HOST, LAST_H, ROOT, STEP, MapChanged, get, nearest, pixel

OUT = ROOT / "assets" / "data" / "uw_wind.json"
KT_TO_MPH = 1.150779
CALM_KT = 1.25           # white: under 2.5 kt
OVER_KT = 55             # the speed bar turns white again above 52.5 kt
uw.DOMAINS["ww_d4"] = dict(uw.DOMAINS["d4"], x=((100, 94), (350, 834)), y=((600, 146), (400, 738)), frame=(49, 849, 107, 827))
uw.DOMAINS["ww_d3"] = dict(uw.DOMAINS["d3"], x=((100, 163), (150, 596)), y=((200, 497), (150, 930)), frame=(59, 836, 116, 818))
MAPS = {"ww_d4": ("d4", "ww", 867), "d4": ("d4", "wa", 867), "ww_d3": ("d3", "ww", 845)}     # folder, prefix, color bar column
# color k is centered on 5 * (k + 1) kt
GUST = [(191, 191, 255), (191, 255, 191), (255, 204, 153), (255, 255, 127), (255, 127, 127), (206, 206, 206), (127, 255, 145),
        (170, 239, 239), (119, 145, 239), (91, 91, 255), (15, 76, 137), (255, 127, 0), (191, 153, 127), (239, 22, 22),
        (137, 0, 0), (204, 132, 0), (142, 43, 237), (255, 0, 255), (255, 255, 0)]
SPEED = GUST[:9] + [GUST[13]]


def decode(raw, domain, var):
    """Knots at every pixel; NaN outside the map and where a line, barb or label covers the color."""
    img = np.array(Image.open(io.BytesIO(raw)).convert("RGB")).astype(np.int64)
    if img.shape != (900, 900, 3):
        raise MapChanged(f"size {img.shape}")
    x0, x1, y0, y1 = uw.DOMAINS[domain]["frame"]
    code = img[..., 0] << 16 | img[..., 1] << 8 | img[..., 2]
    colors = [r << 16 | g << 8 | b for r, g, b in (SPEED if var == "wssfc" else GUST)]
    box = (y1 - y0) / (len(colors) + (var == "wssfc"))      # half a box of white below the first color
    for k in range(len(colors)):
        mid, col = y1 - box * (k + 1), MAPS[domain][2]
        patch = code[max(y0 + 1, round(mid - box * .4)):round(mid + box * .4), col - 2:col + 3]
        seen = [(patch == q).sum() for q in colors]
        if not max(seen) or int(np.argmax(seen)) != k:
            raise MapChanged(f"{var} color bar box {k} is not the expected color")
    out = np.full(code.shape, np.nan)
    inside = np.zeros(code.shape, bool)
    inside[y0 + 1:y1, x0 + 1:x1] = True
    out[inside & (code == 0xFFFFFF)] = CALM_KT
    for k, c in enumerate(colors):
        out[inside & (code == c)] = 5 * (k + 1)
    return out


def map_url(init, domain, var, h):
    folder, prefix, _ = MAPS[domain]
    return f"{HOST}/wrfrt/data/{init}/images_{folder}/{prefix}_{var}.{h:02d}.0000.gif"


def posted(init):
    """True when the run's last maps are up and were made after the run started (not left over from an old run)."""
    start = datetime.strptime(init, "%Y%m%d%H").replace(tzinfo=timezone.utc)
    for domain in ("ww_d4", "d4"):
        for var in ("wgmax", "wgsfc", "wssfc"):
            r = get(map_url(init, domain, var, LAST_H))
            if r is None or ("last-modified" in r.headers and parsedate_to_datetime(r.headers["last-modified"]) < start):
                return False
    return True


def newest():
    now = datetime.now(timezone.utc)
    base = now.replace(hour=now.hour // 12 * 12, minute=0, second=0, microsecond=0)
    runs = (f"{base - timedelta(hours=12 * k):%Y%m%d%H}" for k in range(5))
    return next((r for r in runs if posted(r)), None)


def on_map(domain, p):
    x0, x1, y0, y1 = uw.DOMAINS[domain]["frame"]
    x, y = pixel(domain, *p)
    return x0 + 6 < x < x1 - 6 and y0 + 6 < y < y1 - 6


def fetch(init, domain, want):
    """{(var, hour): knots at every pixel}"""
    def one(q):
        r = get(map_url(init, domain, *q))
        return q, None if r is None else decode(r.content, domain, q[0])

    with ThreadPoolExecutor(3) as pool:
        got = dict(pool.map(one, want))
    missing = [q for q in want if got[q] is None]
    if missing:
        raise RuntimeError(f"{len(missing)} maps could not be downloaded, first {missing[0]}")
    return got


def window_gusts(hourly, peak):
    """Highest gust of each 3 hours, from hourly gusts and the running maximum at the end of each window (None = hidden)."""
    out, before = [], 0
    for k, top in enumerate(peak):
        seen = [g for g in hourly[STEP * k:STEP * (k + 1)] if g is not None]
        out.append(top if top > before else min(max(seen), top) if seen else None)
        before = top
    return out


def read_run(init, domain, points):
    """{name: {"wind": knots, "gust": knots, "px": farthest pixel used}} every 3 hours; None for a site that is hidden."""
    ends = list(range(STEP, LAST_H + 1, STEP))
    maps = fetch(init, domain, [("wgmax", h) for h in ends] + [("wssfc", h) for h in ends]
                 + [("wgsfc", h) for h in range(1, LAST_H + 1)])
    # readable on every max gust map, so the running maximum always comes from one pixel
    clear = np.where(np.isnan(np.stack([maps["wgmax", h] for h in ends])).any(0), np.nan, 0.)
    out, m = {}, uw.MAX_PX
    for name, p in points.items():
        x, y = pixel(domain, *p)
        a, b = int(round(x)), int(round(y))
        yy, xx = np.mgrid[b - m:b + m + 1, a - m:a + m + 1]
        d = np.where(np.isnan(clear[yy, xx]), np.inf, np.hypot(xx - x, yy - y))
        k = np.unravel_index(d.argmin(), d.shape)
        if d[k] > m:
            out[name] = None
            continue
        row, col, used = int(yy[k]), int(xx[k]), [float(d[k])]

        def at(var, h):
            hit = nearest(maps[var, h], maps[var, h], col, row)
            if hit is None:
                return None
            used.append(float(d[k]) + hit[2])
            return hit[0]

        gust = window_gusts([at("wgsfc", h) for h in range(1, LAST_H + 1)], [float(maps["wgmax", h][row, col]) for h in ends])
        # white is calm, or over 52.5 kt; the gust tells which
        wind = [OVER_KT if w == CALM_KT and g is not None and g >= 45 else w for w, g in zip([at("wssfc", h) for h in ends], gust)]
        # wind above the gust is a reading that slipped to a neighboring cell
        wind = [w if w is None or g is None else min(w, g) for w, g in zip(wind, gust)]
        out[name] = {"wind": wind, "gust": gust, "px": max(used)}
    return out


def check(init):
    """Read the 4 km speed maps at UW's plume stations and compare with the CSVs (column WRFRT, same run, knots)."""
    page = get(f"{HOST}/wrfrt/ensembles/plumes.html").text
    names, lats, lons = (re.findall(r"'([^']*)'", re.search(rf"var {v}=\[(.*?)\]", page, re.S)[1])
                         for v in ("hinames", "hilats", "hilons"))
    stations = {n: (float(a), float(b)) for n, a, b in zip(names, lats, lons) if on_map("ww_d3", (float(a), float(b)))}
    hours = range(STEP, LAST_H + 1, STEP)
    maps = fetch(init, "ww_d3", [("wssfc", h) for h in hours])

    def exact(s):
        r = get(f"{HOST}/mm5rt/ensembles/{init}/WRFd3{s}{init}spd10.csv")
        return s, {int(x["time"]): float(x["WRFRT"]) for x in csv.DictReader(io.StringIO(r.text)) if x.get("WRFRT")} if r else {}

    with ThreadPoolExecutor(3) as pool:
        truth = dict(pool.map(exact, stations))
    pairs = []
    for s, p in stations.items():
        for h in hours:
            hit = nearest(maps["wssfc", h], maps["wssfc", h], *pixel("ww_d3", *p))
            if hit and h in truth[s]:
                pairs.append((hit[0], truth[s][h]))
    e, t = np.array(pairs).T
    for label, m in (("all", t >= 0), ("10 kt or more", t >= 10), ("20 kt or more", t >= 20)):
        if m.any():
            print(f"{label}: n={m.sum()}  mean miss {abs(e - t)[m].mean():.1f} kt  bias {(e - t)[m].mean():+.1f}"
                  f"  within its color {(abs(e - t)[m] <= 2.6).mean():.0%}")
    print(f"strongest wind {t.max():.0f} kt")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--init", help="run as YYYYMMDDHH (default: the newest complete one)")
    ap.add_argument("--check", action="store_true", help="compare with UW's station CSVs instead of writing the file")
    args = ap.parse_args()
    t0 = time.time()
    init = args.init or newest()
    if init is None:
        sys.exit("no complete UW run found")
    print("run", init)
    if args.check:
        check(init)
        return
    start = datetime.strptime(init, "%Y%m%d%H").replace(tzinfo=timezone.utc)
    if not args.init and OUT.exists():     # UW runs twice a day, the workflow more often: do not fetch the same maps again
        if json.loads(OUT.read_text(encoding="utf-8"))["cycle_utc"] == f"{start:%Y-%m-%dT%H:%MZ}":
            print("already have this run")
            return
    cfg = yaml.safe_load((ROOT / "data" / "nbm" / "sites.yml").read_text(encoding="utf-8"))
    points = {s["name"]: (s["lat"], s["lon"]) for s in cfg["sites"] + cfg.get("plume_only_sites", [])}
    west = {n: p for n, p in points.items() if on_map("ww_d4", p)}      # drawn larger, so easier to read
    rest = {n: p for n, p in points.items() if n not in west}
    sites = {}
    for domain, group in (("ww_d4", west), ("d4", rest)):
        for n, g in (read_run(init, domain, group) if group else {}).items():
            if g is None:
                print(f"{n}: not readable, left out")
                continue
            mph = {k: [None if v is None else round(v * KT_TO_MPH, 1) for v in g[k]] for k in ("wind", "gust")}
            sites[n] = {"km_to_grid_point": round(g["px"] * uw.km_per_px(domain), 1), "wind_mph": mph["wind"], "gust_mph": mph["gust"]}
    out = {"schema": 1, "generated_utc": f"{datetime.now(timezone.utc):%Y-%m-%dT%H:%MZ}", "label": "UW WRF (1.33 km)",
           "cycle_utc": f"{start:%Y-%m-%dT%H:%MZ}",
           "notes": ["Read from the colors of the UW WRF 1.33 km wind maps, which are 5 kt wide, so good to about 3 mph either way.",
                     "wind_mph: 10 m speed at that hour. gust_mph: highest gust of the 3 hours up to it."],
           "time_utc": [f"{start + timedelta(hours=h):%Y-%m-%dT%H:%MZ}" for h in range(STEP, LAST_H + 1, STEP)], "sites": sites}
    OUT.write_text(json.dumps(out, separators=(",", ":")), encoding="utf-8")
    print(f"wrote {len(sites)} sites in {time.time() - t0:.0f}s")


if __name__ == "__main__":
    main()
