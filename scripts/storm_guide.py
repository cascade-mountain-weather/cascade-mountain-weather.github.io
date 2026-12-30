"""Forecaster's guide for the Powder Stash Predictor: how much more or less water each area gets, by wind direction and temperature.

    python scripts/storm_guide.py          # writes assets/data/storm_guide.json (about a minute); rerun once a year

For every SNOTEL storm day (data/storms/, from storm_zones.py) this reads two numbers off ERA5 (data/era5/, not in git), averaged over
00 and 12 UTC: the 500 hPa geostrophic wind over Washington, from the height differences 50-44 N and 128-118 W, and the 850 hPa
temperature at 47 N, 122 W. scripts/pattern_forecast.py takes the same two numbers from the forecast with flow() below.
"pct" is an area's share of the water against its share over all storm days (area total / total of the other Washington areas), so the
average storm is zero for every area.
"sig" needs a 90% range (resampling whole seasons) clear of zero and the same sign in both halves of the record.
"""
import json
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
SECTORS = {"S": (157.5, 202.5), "SW": (202.5, 247.5), "W": (247.5, 292.5), "NW": (292.5, 337.5)}
COLD_C = -3.0
MIN_DAYS = 40
POINTS = {"n": (50, -123), "s": (44, -123), "w": (47, -128), "e": (47, -118), "c": (47, -122)}


def flow(n, s, w, e):
    """Heights (m) at the four points -> direction the wind blows from (degrees) and speed (kt)."""
    g_f = 9.81 / 1.067e-4
    u, v = g_f * (s - n) / 667e3, g_f * (e - w) / 760e3
    return np.degrees(np.arctan2(-u, -v)) % 360, np.hypot(u, v) * 1.944


def _read(job):
    import xarray as xr
    var, year = job
    d = xr.open_dataset(ROOT / "data" / "era5" / f"{var}_{year}.nc")
    x = d[list(d.data_vars)[0]].squeeze(drop=True)
    tc = "valid_time" if "valid_time" in x.dims else "time"
    x = x.isel({tc: x[tc].dt.hour.isin([0, 12]).values})
    wrap = (lambda q: q % 360) if float(x.longitude.max()) > 180 else (lambda q: q)
    pts = "nswe" if var == "z500" else "c"
    return var, {k: x.sel(latitude=POINTS[k][0], longitude=wrap(POINTS[k][1]), method="nearest").to_pandas() for k in pts}


def era5(years):
    import pandas as pd
    with ProcessPoolExecutor(6) as ex:
        parts = list(ex.map(_read, [(v, y) for v in ("z500", "t850") for y in years]))
    cols = {}
    for k, v in (("n", "z500"), ("s", "z500"), ("w", "z500"), ("e", "z500"), ("c", "t850")):
        s = pd.concat([p[k] for var, p in parts if var == v])
        s = s[~s.index.duplicated()]
        cols[k] = s.groupby(pd.to_datetime(s.index).normalize()).mean()
    f = pd.DataFrame(cols).dropna()
    f[list("nswe")] /= 9.80665
    f["dir"], f["kt"] = flow(f.n, f.s, f.w, f.e)
    f["t"] = f.c - 273.15
    return f


def build(Z, F, days, seed=0):
    rng = np.random.default_rng(seed)
    areas = [c[5:] for c in Z if c.startswith("anom_")]
    wash = [a for a in areas if a != "Mt. Hood"]
    others = {a: Z[[w for w in wash if w != a]].mean(axis=1) for a in areas}
    G, D, T, season = Z.loc[days], F.dir[days].values, F.t[days].values, Z.season[days].values
    out = {}
    for name, (lo, hi) in SECTORS.items():
        for temp, keep in (("all", T > -99), ("cold", T < COLD_C), ("mild", T >= COLD_C)):
            m = (D >= lo) & (D < hi) & keep
            if m.sum() < MIN_DAYS:
                continue
            cell = {"days": int(m.sum()), "areas": {}}
            for a in areas:
                got, exp = G[a].values, others[a][days].values
                k = np.isfinite(got) & np.isfinite(exp)
                exp = exp * got[k].sum() / exp[k].sum()                 # so that all storm days together come to zero
                k = m & np.isfinite(got) & np.isfinite(exp)
                yrs, i = np.unique(season[k], return_inverse=True)
                sg, se = np.bincount(i, got[k]), np.bincount(i, exp[k])
                w = rng.integers(0, len(yrs), (2000, len(yrs)))
                r = np.percentile(100 * (sg[w].sum(1) / se[w].sum(1) - 1), [5, 95])
                old = yrs < np.median(season)
                h = [sg[j].sum() - se[j].sum() for j in (old, ~old)]
                cell["areas"][a] = {"pct": round(float(100 * (sg.sum() / se.sum() - 1))), "lo": round(float(r[0])), "hi": round(float(r[1])),
                                    "sig": bool(r[0] * r[1] > 0 and h[0] * h[1] > 0)}
            out[name + "_" + temp] = cell
    return out


def terms(u, v, t, mean, sd):
    """Standardized height differences (m, S-N and E-W) and 850 hPa temperature (C) -> the formula's columns. assets/pattern-forecast.js repeats this."""
    u, v, t = ((np.atleast_1d(q) - m) / s for q, m, s in zip((u, v, t), mean, sd))
    return np.column_stack([np.ones(len(u)), u, v, t, u * u, v * v, u * v, u * t, v * t, t * t])


def formula(Z, F, days, penalty=20.0):
    """Ridge fit, per area, of inches of water above or below its usual. This is what the page uses for its call: on archived ECMWF
    forecasts of storm days it had not seen it beat both the lookup table and the six storm types."""
    f = F.loc[days]
    raw = (f.s - f.n).values, (f.e - f.w).values, f.t.values
    mean, sd = [float(q.mean()) for q in raw], [float(q.std()) for q in raw]
    X, out = terms(*raw, mean, sd), {}
    P = penalty * np.eye(X.shape[1])
    P[0, 0] = 0
    for c in Z:
        if c.startswith("anom_"):
            y = Z[c][days].values
            k = np.isfinite(y)
            coef = np.linalg.solve(X[k].T @ X[k] + P, X[k].T @ y[k])
            out[c[5:]] = {"coef": [round(float(q), 4) for q in coef], "base_in": round(float(y[k].mean()), 4), "usual_in": round(float(Z[c[5:]][days].mean()), 3)}
    return {"mean": [round(q, 3) for q in mean], "sd": [round(q, 3) for q in sd], "areas": out}


def main():
    import pandas as pd
    Z = pd.read_csv(ROOT / "data" / "storms" / "zone_daily.csv", index_col=0, parse_dates=True)
    days = pd.read_csv(ROOT / "data" / "storms" / "idisp_days_nwac_k6.csv", parse_dates=["date"]).date
    F = era5(range(1991, 2027))
    days = pd.DatetimeIndex(days).intersection(F.index)
    out = {"storm_days": len(days), "first": f"{days[0]:%Y-%m-%d}", "last": f"{days[-1]:%Y-%m-%d}", "sectors": SECTORS, "cold_c": COLD_C, "formula": formula(Z, F, days), "cells": build(Z, F, days)}
    (ROOT / "assets" / "data" / "storm_guide.json").write_text(json.dumps(out, indent=1) + "\n", encoding="utf-8")
    print("storm days", len(days), {k: v["days"] for k, v in out["cells"].items()})


if __name__ == "__main__":
    main()
