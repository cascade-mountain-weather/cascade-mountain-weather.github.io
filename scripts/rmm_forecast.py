"""Our own RMM (MJO) analysis and forecast from ECMWF open data (CC-BY-4.0): high-resolution run plus ensemble members.

    python scripts/rmm_reference.py                    # once
    python scripts/rmm_forecast.py [--date YYYYMMDD]   # 00Z run; default is the newest available

Only u at 850 and 200 hPa and top net thermal radiation (ttr, from which OLR) are fetched, by byte range. The 120 days
before the run are the first day of each earlier 00Z high-resolution run; the forecast is days 0 to 7 (enough for the
tea-leaves outlook through day 14, which uses the MJO eight days earlier, even when the run is a day old). A day's wind is the mean of the 00Z and 12Z
fields; its OLR is the mean over the 24 hours. Subtracting the previous 120 days of ECMWF's own fields removes most of
the difference between ECMWF and the NOAA/NCEP records behind the reference patterns.
Fields are cached as 15S-15N means in data/mjo/cache (the daily workflow keeps it with actions/cache; if it is lost the
history is simply downloaded again). Writes assets/data/rmm_now.json (read by the tea-leaves page) and
assets/data/rmm_phase.png. Does nothing if the newest run is already in the JSON, unless --force or --date is given.
"""
import argparse
import json
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import eccodes
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
import requests

sys.path.insert(0, str(Path(__file__).resolve().parent))
import rmm_reference as ref  # noqa: E402

MJO, CACHE = ref.MJO, ref.CACHE / "ecmwf"
HOSTS = ["https://data.ecmwf.int/forecasts", "https://storage.googleapis.com/ecmwf-open-data"]      # the second keeps the archive
UA = {"User-Agent": "mjo-index-script"}
MEMBERS = [1, 6, 11, 16, 21, 26, 30, 35, 40, 45, 50]
DAYS = 8
OUT = ref.ROOT / "assets" / "data"
KEEP = 220                                                           # days of cached history the daily job holds on to
HISTORY = 120
DECODE = threading.Lock()                                            # ecCodes is not safe to call from several threads
session = requests.Session()
session.headers.update(UA)


def get(url, headers=None, tries=4):
    for i in range(tries):
        try:
            r = session.get(url, headers=headers, timeout=120)
            if r.status_code == 404:
                return None
            r.raise_for_status()
            return r
        except requests.RequestException:
            if i == tries - 1:
                raise
            time.sleep(10 * (i + 1))


def band_mean(msg):
    """15S-15N mean of one global GRIB message, box-averaged to the 2.5 degree longitudes."""
    h = eccodes.codes_new_from_message(msg)
    try:
        ni, nj = eccodes.codes_get(h, "Ni"), eccodes.codes_get(h, "Nj")
        lat0, lon0 = eccodes.codes_get(h, "latitudeOfFirstGridPointInDegrees"), eccodes.codes_get(h, "longitudeOfFirstGridPointInDegrees")
        dlat, dlon = eccodes.codes_get(h, "jDirectionIncrementInDegrees"), eccodes.codes_get(h, "iDirectionIncrementInDegrees")
        v = eccodes.codes_get_values(h).reshape(nj, ni)
    finally:
        eccodes.codes_release(h)
    lat = lat0 - dlat * np.arange(nj) if lat0 > 0 else lat0 + dlat * np.arange(nj)
    x = v[np.abs(lat) <= 15.001].mean(axis=0)
    n = int(round(2.5 / dlon))                                       # points per output cell
    w = np.ones(n + 1)
    w[[0, -1]] = 0.5
    start = int(round((0 - lon0) % 360 / dlon))                      # column of longitude 0
    return np.array([np.dot(x[(start + k * n + np.arange(-(n // 2), n // 2 + 1)) % ni], w) / n for k in range(len(ref.LONS))])


def fields(date, step, members):
    """{(member, var): profile} for one 00Z run and step; member 0 is the high-resolution run. var: u850, u200, ttr."""
    stream, kind = ("oper", "fc") if members == [0] else ("enfo", "ef")
    out, missing = {}, []
    for m in members:
        f = CACHE / f"{date}_{step}_{m}.npz"
        if f.exists():
            z = np.load(f)
            out.update({(m, k): z[k] for k in z.files})
        else:
            missing.append(m)
    if not missing:
        return out
    path = f"/{date}/00z/ifs/0p25/{stream}/{date}000000-{step}h-{stream}-{kind}"
    for host in HOSTS:
        r = get(host + path + ".index")
        if r is not None:
            break
    else:
        raise FileNotFoundError(path)
    want = []
    for line in r.text.splitlines():
        x = json.loads(line)
        m = 0 if stream == "oper" else int(x.get("number", -1))
        var = "ttr" if x["param"] == "ttr" else (f"u{x.get('levelist')}" if x["param"] == "u" and x.get("levelist") in ("850", "200") else None)
        if var and m in missing:
            want.append((m, var, x["_offset"], x["_length"]))
    new = {}
    for m, var, off, length in want:
        c = get(host + path + ".grib2", headers={"Range": f"bytes={off}-{off + length - 1}"})
        assert c is not None and c.status_code == 206 and len(c.content) == length, (path, var)
        with DECODE:
            new.setdefault(m, {})[var] = band_mean(c.content)
    for m in missing:
        need = {"u850", "u200"} | ({"ttr"} if step else set())
        assert need <= set(new.get(m, {})), (path, m, "field missing")
        np.savez(CACHE / f"{date}_{step}_{m}.npz", **new[m])
        out.update({(m, k): v for k, v in new[m].items()})
    return out


def fetch_all(jobs, skip_missing=False):
    """Fetch (date, step, members) jobs a few at a time. skip_missing leaves out files the archive does not have."""
    def one(job):
        try:
            return fields(*job)
        except (FileNotFoundError, AssertionError, requests.RequestException) as e:
            if not skip_missing:
                raise
            print("  missing:", job[0], job[1], type(e).__name__, flush=True)
            return {}
    out = {}
    with ThreadPoolExecutor(6) as pool:
        for n, (job, res) in enumerate(zip(jobs, pool.map(one, jobs)), 1):
            out[(job[0], job[1], tuple(job[2]))] = res
            if n % 100 == 0:
                print(f"  {n}/{len(jobs)}", flush=True)
    return out


def newest_run():
    d = pd.Timestamp.now("UTC").normalize().tz_localize(None)
    for k in range(3):
        s = f"{d - pd.Timedelta(days=k):%Y%m%d}"
        if get(f"{HOSTS[0]}/{s}/00z/ifs/0p25/enfo/{s}000000-168h-enfo-ef.index") is not None:
            return s
    sys.exit("no recent 00Z ensemble run found")


def days_of(F, date, member, members, count):
    """Daily {olr, u850, u200} (count x 144) for a member from one run."""
    key = tuple(members)
    pick = lambda step, v: F[(date, step, key)][(member, v)]
    u = {v: np.array([(pick(24 * k, v) + pick(24 * k + 12, v)) / 2 for k in range(count)]) for v in ("u850", "u200")}
    ttr = [np.zeros(len(ref.LONS))] + [pick(24 * (k + 1), "ttr") for k in range(count)]
    u["olr"] = -np.diff(np.array(ttr), axis=0) / 86400.0
    return u


def project(R, series, dates):
    """RMM1, RMM2 for every day after the first 120 of a continuous daily series."""
    parts = []
    for v in ref.VARS:
        a = pd.DataFrame(series[v] - ref.harmonics(dates.dayofyear, R["coef_" + v]), index=dates)
        parts.append((a - a.rolling(HISTORY, min_periods=HISTORY).mean().shift(1)).values / float(R["scale_" + v]))
    return (np.hstack(parts) @ R["eof"].T @ R["M"])[HISTORY:]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--date")
    ap.add_argument("--past", type=int, default=30, help="analysed days to keep before the run (each needs 120 days before it)")
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--prune", action="store_true", help="drop cached fields the daily run no longer needs")
    a = ap.parse_args()
    t0 = time.time()
    CACHE.mkdir(parents=True, exist_ok=True)
    run = a.date or newest_run()
    init = pd.Timestamp(run)
    old = OUT / "rmm_now.json"
    if not (a.force or a.date) and old.exists() and json.loads(old.read_text(encoding="utf-8"))["run"] == run + " 00Z":
        print(f"run {run} 00Z is already done")
        return
    past = pd.date_range(init - pd.Timedelta(days=HISTORY + a.past), init - pd.Timedelta(days=1))
    print(f"run {run} 00Z; history from {past[0]:%Y-%m-%d}", flush=True)
    jobs = [(f"{d:%Y%m%d}", s, [0]) for d in past for s in (0, 12, 24)]
    jobs += [(run, s, m) for m in ([0], MEMBERS) for s in sorted({*range(0, 24 * DAYS, 12), *range(24, 24 * DAYS + 1, 24)})]
    F = fetch_all(jobs)
    print(f"fields in after {(time.time() - t0) / 60:.1f} min", flush=True)
    R = np.load(MJO / "rmm_reference.npz")
    hist = [days_of(F, f"{d:%Y%m%d}", 0, [0], 1) for d in past]
    H = {v: np.vstack([h[v] for h in hist]) for v in ref.VARS}
    dates = past.append(pd.date_range(init, periods=DAYS))
    runs = {}
    for name, m, group in [("hres", 0, [0])] + [(f"m{m}", m, MEMBERS) for m in MEMBERS]:
        fc = days_of(F, run, m, group, DAYS)
        runs[name] = project(R, {v: np.vstack([H[v], fc[v]]) for v in ref.VARS}, dates)
    kept = dates[HISTORY:]
    n_past = len(kept) - DAYS
    ens = np.mean([runs[f"m{m}"] for m in MEMBERS], axis=0)

    def rows(x, sel):
        return [{"date": str(d.date()), "rmm1": round(float(r[0]), 3), "rmm2": round(float(r[1]), 3), "amp": round(float(np.hypot(*r)), 3),
                 "phase": int(ref.rmm_phase(*r)) if np.hypot(*r) >= 1 else 0, "octant": int(ref.rmm_phase(*r))} for d, r in zip(kept[sel], x[sel])]

    past_s, fc_s = slice(0, n_past), slice(n_past, None)
    out = {"run": run + " 00Z", "member_count": len(MEMBERS), "source": "ECMWF open data (CC-BY-4.0); reference NOAA PSL OLR and NCEP reanalysis",
           "analysis": rows(runs["hres"], past_s), "hres": rows(runs["hres"], fc_s), "ens_mean": rows(ens, fc_s),
           "members": {str(m): rows(runs[f"m{m}"], fc_s) for m in MEMBERS}}
    (OUT / "rmm_now.json").write_text(json.dumps(out, separators=(",", ":")), encoding="utf-8")

    fig, ax = plt.subplots(figsize=(8, 8))
    lim = max(4, np.abs(np.concatenate([r for r in runs.values()])).max() + 0.3)
    ax.add_patch(plt.Circle((0, 0), 1, fill=False, color="#94a3b8"))
    for ang in range(0, 360, 45):
        c, s = np.cos(np.radians(ang)), np.sin(np.radians(ang))
        ax.plot([c, lim * 1.5 * c], [s, lim * 1.5 * s], color="#e2e8f0", lw=0.8, zorder=0)
    for k in range(8):
        ang = np.radians(-180 + 45 * k + 22.5)
        ax.text(lim * 0.88 * np.cos(ang), lim * 0.88 * np.sin(ang), str(k + 1), ha="center", va="center", color="#64748b", fontsize=14)
    A = runs["hres"][:n_past]
    ax.plot(A[:, 0], A[:, 1], "-o", color="#111827", ms=3, lw=1.2, label="analysed (ECMWF day 0 of each run)")
    for k in range(4, n_past, 5):
        ax.annotate(f"{kept[k]:%b %d}", A[k], fontsize=7)
    for i, m in enumerate(MEMBERS):
        p = np.vstack([A[-1], runs[f"m{m}"][fc_s]])
        ax.plot(p[:, 0], p[:, 1], color="#60a5fa", lw=0.8, alpha=0.7, label="11 ensemble members" if i == 0 else None)
    for x, col, label in [(ens, "#1e3c72", "member mean"), (runs["hres"], "#dc2626", "high resolution")]:
        p = np.vstack([A[-1], x[fc_s]])
        ax.plot(p[:, 0], p[:, 1], "-o", color=col, ms=4, lw=2, label=label)
        for d, r in zip(kept[fc_s], x[fc_s]):
            if label == "member mean":
                ax.annotate(f"{d.day}", r, fontsize=8, color=col)
    ax.set(xlim=(-lim, lim), ylim=(-lim, lim), xlabel="RMM1", ylabel="RMM2", aspect="equal",
           title=f"MJO (RMM) computed from ECMWF open data, run {run} 00Z")
    ax.legend(fontsize=8, loc="upper left")
    fig.tight_layout()
    fig.savefig(OUT / "rmm_phase.png", dpi=100)
    if a.prune:
        for f in CACHE.glob("*.npz"):
            date, _, member = f.stem.split("_")
            age = (init - pd.Timestamp(date)).days
            if age > KEEP or (age >= 0 and member != "0"):
                f.unlink()
    print(f"done in {(time.time() - t0) / 60:.1f} min")
    for label, x in [("analysis", out["analysis"][-10:]), ("high res", out["hres"]), ("member mean", out["ens_mean"])]:
        print(label)
        for r in x:
            print(f"  {r['date']}  RMM1 {r['rmm1']:+.2f}  RMM2 {r['rmm2']:+.2f}  amp {r['amp']:.2f}  phase {r['phase'] or 'weak'}")


if __name__ == "__main__":
    main()
