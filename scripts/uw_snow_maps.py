"""Read UW WRF snowfall for our sites off the UW snow maps, in the same 6-hour windows as assets/data/hires_plumes.json.

    python scripts/uw_snow_maps.py                      # newest run whose maps are all posted
    python scripts/uw_snow_maps.py --init 2026122912
    python scripts/uw_snow_maps.py --check              # score the method against UW's station CSVs (4 km grid)

Output: assets/data/uw_snow.json (generated, do not hand-edit). UW posts the 1.33 km (d4) snowfall as images, so amounts
are read from pixels. The maps are lossless with a fixed palette, and their axes are the model's own grid indices:

  where   lat/lon -> grid index (Lambert projection from UW's dec22.namelist.wps.txt) -> pixel (from the axis ticks).
          The plot's index is half a cell past the mass point (HALF), found by fitting the drawn lat/lon lines.
  amount  color -> range of inches from the color bar. Roads, borders and labels hide some pixels: the nearest
          readable one within MAX_PX is used, and its distance from the site is saved.
  6-hour  every 3 h there is a run total and a 3-hour amount, each a range. The 3-hour amounts that best fit all of
          them (none negative) are solved together, then summed.

Snowfall is the model's snow water times 10 (UW labels its CSV snow 10:1 and the maps match it), like HRDPS and unlike
HRRR's ASNOW. Liquid precipitation is not read, so `precip` is null. If UW changes the picture (size, frame, color bar)
the script stops instead of writing wrong numbers. About 48 images per run; UW runs at 00Z and 12Z only.
"""
import argparse
import csv
import io
import json
import re
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path

import numpy as np
import requests
import yaml
from PIL import Image
from scipy import ndimage
from scipy.optimize import lsq_linear

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "assets" / "data" / "uw_snow.json"
HOST = "https://a.atmos.washington.edu"
HEADERS = {"User-Agent": "forecast-map-reader"}
LAST_H, STEP = 72, 3
MAX_PX = 5
HALF = 0.5
FULL_IN = 45.25          # the color bar turns white again here
DRY_IN = 0.02            # what the lowest color (0 to 0.25 in) is taken as

# Per domain: grid spacing (m), one known mass point (i, j, lat, lon) from UW's latlonelevs table, two axis ticks
# (index, pixel) each way, and the map frame (left, right, top, bottom).
DOMAINS = {
    "d4": dict(dx=36000 / 27, ref=(924, 663, 49.243603, -109.377625), x=((100, 68), (550, 778)),
               y=((650, 203), (350, 676)), frame=(44, 854, 181, 753)),
    "d3": dict(dx=4000, ref=(405, 282, 49.816185, -107.050415), x=((100, 93), (250, 819)),
               y=((250, 230), (150, 714)), frame=(35, 863, 172, 762)),
}
# Color bar: 33 boxes and one spare at the end. Box 0 is under 0.25 in; box k (1 and up) starts at 0.25 * 2^((k-1)/4).
W = (255, 255, 255)
BAR = ([W] + [(196, 255, 196)] * 4 + [(124, 255, 0)] * 4 + [(0, 204, 0)] * 2 + [(0, 137, 0)] * 2 + [(15, 76, 137)] * 2
       + [(66, 94, 255)] * 2
       + [(0, 175, 237), (0, 237, 237), (158, 101, 203), (142, 43, 237), (137, 0, 137), (137, 0, 0), (204, 0, 0),
          (237, 63, 0), (255, 124, 0), (204, 132, 0), (255, 214, 0), (237, 237, 0)]
       + [(255, 255, 0)] * 2 + [W] * 4)
# terrain, shown where snow is under 0.25 in
TERRAIN = [(251, 250, 248), (245, 241, 235), (238, 233, 222), (231, 224, 209), (225, 215, 196), (218, 207, 183),
           (211, 198, 170), (205, 189, 157), (198, 181, 144), (192, 172, 131)]


class MapChanged(Exception):
    """The picture no longer looks the way this script expects."""


def color_ranges():
    out = {c: (0.0, 0.25) for c in TERRAIN}
    for k, c in enumerate(BAR):
        if c != W:
            lo, hi = 0.25 * 2 ** ((k - 1) / 4), 0.25 * 2 ** (k / 4)
            out[c] = (out[c][0], hi) if c in out else (lo, hi)
    return out


RANGES = color_ranges()


def lambert(lat, lon):
    """Metres east and north on UW's projection (true at 30 and 60 N, centred on 121 W, sphere of 6370 km)."""
    a, b = np.radians(30), np.radians(60)

    def t(p):
        return np.tan(np.pi / 4 + p / 2)

    n = np.log(np.cos(a) / np.cos(b)) / np.log(t(b) / t(a))
    rho = 6370000.0 * np.cos(a) * t(a) ** n / n / t(np.radians(lat)) ** n
    th = n * np.radians(lon + 121)
    return rho * np.sin(th), -rho * np.cos(th)


def pixel(domain, lat, lon):
    d = DOMAINS[domain]
    i0, j0, lat0, lon0 = d["ref"]
    (x, y), (xr, yr) = lambert(lat, lon), lambert(lat0, lon0)
    i, j = i0 + (x - xr) / d["dx"] + HALF, j0 + (y - yr) / d["dx"] + HALF
    (a, pa), (b, pb) = d["x"]
    (c, pc), (e, pe) = d["y"]
    return pa + (i - a) * (pb - pa) / (b - a), pc + (j - c) * (pe - pc) / (e - c)


def km_per_px(domain):
    (a, pa), (b, pb) = DOMAINS[domain]["x"]
    return DOMAINS[domain]["dx"] / 1000 * (b - a) / (pb - pa)


def decode(raw, domain):
    """(low, high) inches at every pixel of one map; NaN outside it and where a line or label covers the color."""
    img = np.array(Image.open(io.BytesIO(raw)).convert("RGB")).astype(np.int64)
    if img.shape != (900, 900, 3):
        raise MapChanged(f"size {img.shape}")
    x0, x1, y0, y1 = DOMAINS[domain]["frame"]
    code = img[..., 0] << 16 | img[..., 1] << 8 | img[..., 2]
    for side in (code[y0, x0:x1], code[y1, x0:x1], code[y0:y1, x0], code[y0:y1, x1]):
        if (side != 0).mean() > .02:
            raise MapChanged("the map frame moved")
    for k, c in enumerate(BAR):
        if tuple(img[806, round(x0 + (k + .5) * (x1 - x0) / len(BAR))]) != c:
            raise MapChanged(f"color bar box {k} is not {c}")
    lo = np.full(code.shape, np.nan)
    hi = lo.copy()
    inside = np.zeros(code.shape, bool)
    inside[y0 + 1:y1, x0 + 1:x1] = True
    for (r, g, b), (a, z) in RANGES.items():
        m = inside & (code == (r << 16 | g << 8 | b))
        lo[m], hi[m] = a, z
    # White is under 0.25 in, or over 45.25 where the colors around the patch are the top of the scale.
    white = inside & (code == 0xFFFFFF)
    near_top = ndimage.binary_dilation(lo >= 32, iterations=2) & white
    patches = ndimage.label(white)[0]
    lo[white], hi[white] = 0, .25
    for k in np.unique(patches[near_top]):
        patch = patches == k
        edge = lo[ndimage.binary_dilation(patch, iterations=2) & ~patch]
        edge = edge[np.isfinite(edge)]
        if edge.size and np.median(edge) >= 22:
            lo[patch], hi[patch] = FULL_IN, np.inf
    return lo, hi


def nearest(lo, hi, x, y):
    """(low, high, pixels away) at the readable pixel nearest to x, y, or None."""
    a, b = int(round(x)), int(round(y))
    if not (MAX_PX <= a < 900 - MAX_PX and MAX_PX <= b < 900 - MAX_PX):
        return None
    s = slice(b - MAX_PX, b + MAX_PX + 1), slice(a - MAX_PX, a + MAX_PX + 1)
    yy, xx = np.mgrid[s]
    d = np.where(np.isnan(lo[s]), np.inf, np.hypot(xx - x, yy - y))
    k = np.unravel_index(d.argmin(), d.shape)
    return (float(lo[s][k]), float(hi[s][k]), float(d[k])) if d[k] <= MAX_PX else None


def solve(total, step):
    """3-hour amounts that best fit the run totals and 3-hour maps (lists of (low, high, px) or None), never negative."""
    n = len(total)
    rows, y = [], []
    for k in range(n):
        for got, row in ((total[k], np.arange(n) <= k), (step[k], np.arange(n) == k)):
            if got:
                lo, hi = got[0], got[1] if np.isfinite(got[1]) else got[0] * 1.2
                mid = np.sqrt(lo * hi) if lo else DRY_IN
                w = 2 / (hi - lo)
                rows.append(row * w)
                y.append(mid * w)
    return lsq_linear(np.array(rows), np.array(y), bounds=(0, np.inf)).x


_local = threading.local()


def get(u, tries=3):
    if not hasattr(_local, "session"):     # one kept-open connection per thread
        _local.session = requests.Session()
        _local.session.headers.update(HEADERS)
    for k in range(tries):
        try:
            r = _local.session.get(u, timeout=30)
            if r.status_code == 200:
                return r
            if r.status_code == 404:
                return None
        except requests.RequestException as e:
            print(f"  retry: {type(e).__name__}", file=sys.stderr)
        time.sleep(2 * (k + 1))
    return None


def map_url(init, domain, var, h):
    return f"{HOST}/wrfrt/data/{init}/images_{domain}/wa_{var}.{h:02d}.0000.gif"


def posted(init, domain):
    """True when the run's last maps are up and were made after the run started (not left over from an old run)."""
    start = datetime.strptime(init, "%Y%m%d%H").replace(tzinfo=timezone.utc)
    for var in ("snowacc", "snow3"):
        r = get(map_url(init, domain, var, LAST_H))
        if r is None or ("last-modified" in r.headers and parsedate_to_datetime(r.headers["last-modified"]) < start):
            return False
    return True


def newest(domain):
    now = datetime.now(timezone.utc)
    base = now.replace(hour=now.hour // 12 * 12, minute=0, second=0, microsecond=0)
    runs = (f"{base - timedelta(hours=12 * k):%Y%m%d%H}" for k in range(5))
    return next((r for r in runs if posted(r, domain)), None)


def read_run(init, domain, points):
    """{name: {"steps": 3-hour inches, "total": [(low, high, px)]}} for {name: (lat, lon)}; None where not readable."""
    hours = list(range(STEP, LAST_H + 1, STEP))
    want = [("snowacc", h) for h in hours] + [("snow3", h) for h in hours[1:]]     # no 3-hour map for the first 3 hours

    def one(q):
        r = get(map_url(init, domain, *q))
        if r is None:
            return q, None
        lo, hi = decode(r.content, domain)
        return q, {n: nearest(lo, hi, *pixel(domain, *p)) for n, p in points.items()}

    with ThreadPoolExecutor(3) as pool:
        got = dict(pool.map(one, want))
    missing = [q for q in want if got[q] is None]
    if missing:
        raise RuntimeError(f"{len(missing)} maps could not be downloaded, first {missing[0]}")
    out = {}
    for n in points:
        total = [got["snowacc", h][n] for h in hours]
        step = [None] + [got["snow3", h][n] for h in hours[1:]]
        out[n] = None if None in total else {"steps": solve(total, step), "total": total}
    return out


def check(init):
    """Read the 4 km maps at UW's plume stations and compare with the numbers in the CSVs (column WRFRT, same run)."""
    page = get(f"{HOST}/wrfrt/ensembles/plumes.html").text
    names, lats, lons = (re.findall(r"'([^']*)'", re.search(rf"var {v}=\[(.*?)\]", page, re.S)[1])
                         for v in ("hinames", "hilats", "hilons"))
    stations = {n: (float(a), float(b)) for n, a, b in zip(names, lats, lons)
                if 45.6 < float(a) < 49.4 and -124.8 < float(b) < -117}

    def exact(s):
        r = get(f"{HOST}/mm5rt/ensembles/{init}/WRFd3{s}{init}snow.csv")
        rows = {int(x["time"]): float(x["WRFRT"]) for x in csv.DictReader(io.StringIO(r.text)) if x.get("WRFRT")} if r else {}
        return s, np.diff([rows[h] for h in range(0, LAST_H + 1, 6)]) if LAST_H in rows else None

    with ThreadPoolExecutor(3) as pool:
        truth = {s: v for s, v in pool.map(exact, stations) if v is not None}
    got = read_run(init, "d3", {s: stations[s] for s in truth})
    use = [s for s in truth if got[s]]
    t = np.array([truth[s] for s in use])
    e = np.array([got[s]["steps"].reshape(-1, 2).sum(1) for s in use])
    plain = np.diff([[0] + [np.sqrt(a * b) if a else DRY_IN for a, b, _ in got[s]["total"]][1::2] for s in use])
    print(f"{len(use)} stations")
    for label, m in (("6 h windows, 0.25 in or more", t >= .25), ("6 h windows, 1 in or more", t >= 1),
                     ("6 h windows, under 0.05 in", t < .05)):
        if m.any():
            print(f"{label}: n={m.sum()}  mean miss {abs(e - t)[m].mean():.2f} in (subtracting totals {abs(plain - t)[m].mean():.2f})"
                  f"  bias {(e - t)[m].mean():+.2f}  largest {abs(e - t)[m].max():.2f}")
    total, est = t.sum(1), e.sum(1)
    m = total >= .25
    print(f"72 h totals, 0.25 in or more: n={m.sum()}  mean miss {abs(est - total)[m].mean():.2f} in"
          f"  bias {(est - total)[m].mean():+.2f}  largest total {total.max():.1f}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--init", help="run as YYYYMMDDHH (default: the newest complete one)")
    ap.add_argument("--check", action="store_true", help="compare with UW's station CSVs instead of writing the file")
    ap.add_argument("--out", help="output path (default assets/data/uw_snow.json)")
    args = ap.parse_args()
    t0 = time.time()
    domain = "d3" if args.check else "d4"
    init = args.init or newest(domain)
    if init is None:
        sys.exit("no complete UW run found")
    print("run", init)
    if args.check:
        check(init)
        return
    path = Path(args.out) if args.out else OUT
    start = datetime.strptime(init, "%Y%m%d%H").replace(tzinfo=timezone.utc)
    if not args.init and path.exists():     # UW runs twice a day, the workflow more often: do not fetch the same maps again
        if json.loads(path.read_text(encoding="utf-8"))["models"]["uw_wrf"]["cycle_utc"] == f"{start:%Y-%m-%dT%H:%MZ}":
            print("already have this run")
            return
    cfg = yaml.safe_load((ROOT / "data" / "nbm" / "sites.yml").read_text(encoding="utf-8"))
    points = {s["name"]: (s["lat"], s["lon"]) for s in cfg["sites"] + cfg.get("plume_only_sites", [])}
    got = read_run(init, domain, points)
    ends = [f"{start + timedelta(hours=h):%Y-%m-%dT%H:%MZ}" for h in range(6, LAST_H + 1, 6)]
    sites = {}
    for n, g in got.items():
        if g is None:
            print(f"{n}: not readable on this map, left out")
            continue
        lo, hi, _ = g["total"][-1]
        sites[n] = {"km_to_grid_point": round(max(p[2] for p in g["total"]) * km_per_px(domain), 1),
                    "snow": [round(float(v), 2) for v in g["steps"].reshape(-1, 2).sum(1)],
                    "precip": [None] * len(ends),
                    "total_range": [round(lo, 2), round(hi, 2) if np.isfinite(hi) else None]}
    out = {"schema": 1, "generated_utc": f"{datetime.now(timezone.utc):%Y-%m-%dT%H:%MZ}", "window_hours": 6,
           "units": "inches of snow per 6-hour window",
           "notes": ["Read from the colors of the UW WRF 1.33 km snow maps, so amounts are approximate; not corrected for elevation.",
                     "Snowfall is the model's snow water at an assumed 10:1 ratio. Liquid precipitation is not read.",
                     "km_to_grid_point: farthest pixel used for the site. total_range: the color range of the 72-hour total."],
           "models": {"uw_wrf": {"label": "UW WRF (1.33 km)", "cycle_utc": f"{start:%Y-%m-%dT%H:%MZ}",
                                 "window_end_utc": ends, "sites": sites}}}
    path.write_text(json.dumps(out, indent=1), encoding="utf-8")
    print(f"wrote {path} in {time.time() - t0:.0f}s")


if __name__ == "__main__":
    main()
