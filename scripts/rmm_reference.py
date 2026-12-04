"""Reference patterns for our own RMM (Wheeler-Hendon MJO) index: run once.

    python scripts/rmm_reference.py

Data: NOAA interpolated OLR and NCEP reanalysis daily u wind at 850 and 200 hPa, 15S-15N, from NOAA PSL (OPeNDAP).
Method (Wheeler and Hendon 2004): remove the 1979-2001 mean and first three annual harmonics, remove the mean of the
previous 120 days, average 15S-15N, scale each of the three fields by its own standard deviation, and take the two
leading EOFs of the combined longitude profiles. The pair is then rotated and scaled (2 x 2 least squares) onto the
official RMM1/RMM2 in data/teleconnections/cache/rmm.csv over 1980-2001, and checked on 2002-2005, which the fit
never saw. Downloads are cached in data/mjo/cache (git-ignored). Writes data/mjo/rmm_reference.npz.
"""
import time
from pathlib import Path

import netCDF4
import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
MJO = ROOT / "data" / "mjo"
CACHE = MJO / "cache"
PSL = "https://psl.noaa.gov/thredds/dodsC/Datasets/"
YEARS = range(1979, 2006)
LONS = np.arange(0, 360, 2.5)
VARS = ["olr", "u850", "u200"]


def retry(fn, tries=5):
    for i in range(tries):
        try:
            return fn()
        except (OSError, RuntimeError) as e:
            if i == tries - 1:
                raise
            print("  retrying:", e)
            time.sleep(90 * (i + 1))        # PSL answers 429 when asked too quickly


def band(ds, name, sel_time, level=None):
    """15S-15N mean of a PSL variable for the time slice, on the 2.5 degree longitudes."""
    lat = ds["lat"][:]
    j = np.where(np.abs(lat) <= 15.01)[0]
    assert np.allclose(ds["lon"][:], LONS)
    key = [sel_time, slice(j[0], j[-1] + 1), slice(None)]
    if level is not None:
        k = int(np.where(ds["level"][:] == level)[0][0])
        key.insert(1, k)
    v = np.ma.filled(ds[name][tuple(key)].astype(float), np.nan)
    return v.mean(axis=1)


def dates(ds, sel):
    t = ds["time"]
    d = netCDF4.num2date(t[sel], t.units, only_use_cftime_datetimes=False, only_use_python_datetimes=True)
    return pd.DatetimeIndex(d).normalize()


def winds(year):
    f = CACHE / f"ncep_{year}.npz"
    if not f.exists():
        def get():
            ds = netCDF4.Dataset(f"{PSL}ncep.reanalysis/Dailies/pressure/uwnd.{year}.nc")
            out = {"date": dates(ds, slice(None)).values.astype("datetime64[D]"),
                   "u850": band(ds, "uwnd", slice(None), 850), "u200": band(ds, "uwnd", slice(None), 200)}
            ds.close()
            return out
        np.savez(f, **retry(get))
        print("winds", year, flush=True)
        time.sleep(15)
    z = np.load(f)
    return pd.DatetimeIndex(z["date"]), z["u850"], z["u200"]


def olr():
    f = CACHE / "olr_interp.npz"
    if not f.exists():
        def get():
            ds = netCDF4.Dataset(PSL + "interp_OLR/olr.day.mean.nc")
            d = dates(ds, slice(None))
            i = np.where((d.year >= YEARS[0]) & (d.year <= YEARS[-1]))[0]
            vals = [band(ds, "olr", slice(a, min(a + 366, i[-1] + 1))) for a in range(i[0], i[-1] + 1, 366)]
            ds.close()
            return {"date": d[i].values.astype("datetime64[D]"), "olr": np.concatenate(vals)}
        np.savez(f, **retry(get))
        print("olr done", flush=True)
    z = np.load(f)
    return pd.DatetimeIndex(z["date"]), z["olr"]


def harmonics(doy, coef):
    """Climatology from [mean, cos1, sin1, ..., cos3, sin3] coefficients."""
    return design(doy) @ coef


def design(doy):
    a = 2 * np.pi * (np.asarray(doy) - 1) / 365.25
    return np.column_stack([np.ones(len(a))] + [f(k * a) for k in (1, 2, 3) for f in (np.cos, np.sin)])


def rmm_phase(r1, r2):
    return (((np.degrees(np.arctan2(r2, r1)) + 180) % 360) // 45).astype(int) + 1


def main():
    CACHE.mkdir(parents=True, exist_ok=True)
    od, o = olr()
    wd, u8, u2 = [], [], []
    for y in YEARS:
        d, a, b = winds(y)
        wd.append(d), u8.append(a), u2.append(b)
    wd = wd[0].append(wd[1:])
    idx = pd.date_range(f"{YEARS[0]}-01-01", f"{YEARS[-1]}-12-31")
    raw = {"olr": pd.DataFrame(o, index=od), "u850": pd.DataFrame(np.concatenate(u8), index=wd), "u200": pd.DataFrame(np.concatenate(u2), index=wd)}
    base = idx.year <= 2001
    coef, anom, scale = {}, {}, {}
    for v in VARS:
        x = raw[v].reindex(idx).interpolate(limit=10).values
        assert np.isfinite(x).all(), (v, int((~np.isfinite(x)).sum()))
        coef[v] = np.linalg.lstsq(design(idx.dayofyear[base]), x[base], rcond=None)[0]
        a = x - harmonics(idx.dayofyear, coef[v])
        a = pd.DataFrame(a, index=idx)
        anom[v] = (a - a.rolling(120).mean().shift(1)).values
    fit = base & (idx >= "1980-01-01")
    for v in VARS:
        scale[v] = float(np.sqrt(anom[v][fit].var(axis=0).mean()))
    X = np.hstack([anom[v] / scale[v] for v in VARS])
    _, _, vt = np.linalg.svd(X[fit] - 0, full_matrices=False)
    eof = vt[:2]
    pc = X @ eof.T
    rmm = pd.read_csv(ROOT / "data" / "teleconnections" / "cache" / "rmm.csv", index_col=0, parse_dates=True)
    R = rmm.reindex(idx)[["rmm1", "rmm2"]].where(lambda t: t.abs() < 50).values
    ok = np.isfinite(R).all(axis=1) & np.isfinite(pc).all(axis=1)
    M = np.linalg.lstsq(pc[ok & fit], R[ok & fit], rcond=None)[0]
    est = pc @ M
    for label, m in [("fit 1980-2001", ok & fit), ("independent 2002-2005", ok & (idx.year >= 2002))]:
        e, r = est[m], R[m]
        strong = np.hypot(*r.T) >= 1
        dp = np.abs((rmm_phase(*e.T) - rmm_phase(*r.T) + 4) % 8 - 4)[strong]
        print(f"{label}: corr RMM1 {np.corrcoef(e[:, 0], r[:, 0])[0, 1]:.3f}, RMM2 {np.corrcoef(e[:, 1], r[:, 1])[0, 1]:.3f}; "
              f"amplitude ratio {np.hypot(*e.T).mean() / np.hypot(*r.T).mean():.2f}; active days same phase {np.mean(dp == 0):.0%}, within one {np.mean(dp <= 1):.0%}")
    np.savez_compressed(MJO / "rmm_reference.npz", lons=LONS, eof=eof, M=M,
                        **{"coef_" + v: coef[v] for v in VARS}, **{"scale_" + v: scale[v] for v in VARS})
    print("scales", {v: round(scale[v], 2) for v in VARS})


if __name__ == "__main__":
    main()
