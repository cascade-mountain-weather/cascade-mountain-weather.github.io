"""Check our ECMWF-based RMM against the official BoM RMM (run by hand).

    python scripts/rmm_validate.py [--days 365] [--every 10] [--end YYYYMMDD]

Analysed values (day 0 of every 00Z run) over the last `days` days, and high-resolution forecasts to day 6 from every
`every`-th run. Official index: https://www.bom.gov.au/clim_data/IDCKGEM000/rmm.74toRealtime.txt
Needs about 3 MB per history day and 20 MB per forecast run; fields are cached in data/mjo/cache.
"""
import argparse
import sys
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
import rmm_forecast as fc  # noqa: E402
import rmm_reference as ref  # noqa: E402

BOM = "https://www.bom.gov.au/clim_data/IDCKGEM000/rmm.74toRealtime.txt"


def official():
    rows = {}
    for line in fc.get(BOM).text.splitlines():
        p = line.split()
        if len(p) >= 7 and p[0].isdigit() and abs(float(p[3])) < 100:
            rows[pd.Timestamp(int(p[0]), int(p[1]), int(p[2]))] = (float(p[3]), float(p[4]))
    return pd.DataFrame.from_dict(rows, orient="index", columns=["rmm1", "rmm2"])


def score(label, ours, bom):
    ok = np.isfinite(bom).all(axis=1) & np.isfinite(ours).all(axis=1)
    e, r = ours[ok], bom[ok]
    amp = np.hypot(*r.T)
    phase = lambda x: np.where(np.hypot(*x.T) >= 1, ref.rmm_phase(*x.T), 0)
    active = amp >= 1
    dp = np.abs((ref.rmm_phase(*e.T) - ref.rmm_phase(*r.T) + 4) % 8 - 4)[active]
    print(f"{label:14s} n {ok.sum():3d}  corr {np.corrcoef(e[:, 0], r[:, 0])[0, 1]:.2f}/{np.corrcoef(e[:, 1], r[:, 1])[0, 1]:.2f}  "
          f"bias {np.mean(e[:, 0] - r[:, 0]):+.2f}/{np.mean(e[:, 1] - r[:, 1]):+.2f}  rmse {np.sqrt(((e - r) ** 2).sum(axis=1).mean()):.2f}  "
          f"amp ratio {np.hypot(*e.T).mean() / amp.mean():.2f}  | active {active.sum():3d}: same phase {np.mean(dp == 0):.0%}, within one {np.mean(dp <= 1):.0%}  "
          f"| same class incl. weak {np.mean(phase(e) == phase(r)):.0%}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--days", type=int, default=365)
    ap.add_argument("--every", type=int, default=10)
    ap.add_argument("--end")
    a = ap.parse_args()
    bom = official()
    end = pd.Timestamp(a.end) if a.end else bom.index[-1]
    all_days = pd.date_range(end - pd.Timedelta(days=a.days + fc.HISTORY - 1), end)
    inits = all_days[fc.HISTORY:][:-fc.DAYS][::a.every]
    jobs = [(f"{d:%Y%m%d}", s, [0]) for d in all_days for s in (0, 12, 24)]
    jobs += [(f"{d:%Y%m%d}", s, [0]) for d in inits for s in sorted({*range(0, 24 * fc.DAYS, 12), *range(24, 24 * fc.DAYS + 1, 24)})]
    jobs = list({(d, s): (d, s, m) for d, s, m in jobs}.values())
    F = fc.fetch_all(jobs, skip_missing=True)
    R = np.load(ref.MJO / "rmm_reference.npz")
    H = {v: np.full((len(all_days), len(ref.LONS)), np.nan) for v in ref.VARS}
    for i, d in enumerate(all_days):
        try:
            x = fc.days_of(F, f"{d:%Y%m%d}", 0, [0], 1)
        except KeyError:
            continue
        for v in ref.VARS:
            H[v][i] = x[v][0]
    gaps = int(np.isnan(H["olr"][:, 0]).sum())
    print(f"{len(all_days)} history days, {gaps} missing from the archive (interpolated)")
    H = {v: pd.DataFrame(H[v]).interpolate(limit=3, limit_direction="both").values for v in ref.VARS}
    ana = fc.project(R, H, all_days)
    kept = all_days[fc.HISTORY:]
    B = bom.reindex(kept).values
    print(f"\n{kept[0]:%Y-%m-%d} to {kept[-1]:%Y-%m-%d}")
    score("analysis", ana, B)
    for months, name in [((11, 12, 1, 2, 3, 4, 5), "  Nov-May"),]:
        m = kept.month.isin(months)
        score(name, ana[m], B[m])
    leads = {k: ([], []) for k in range(fc.DAYS)}
    for d in inits:
        i = all_days.get_loc(d)
        try:
            f = fc.days_of(F, f"{d:%Y%m%d}", 0, [0], fc.DAYS)
        except KeyError:
            continue
        w = slice(i - fc.HISTORY, i)
        x = fc.project(R, {v: np.vstack([H[v][w], f[v]]) for v in ref.VARS}, all_days[w].append(pd.date_range(d, periods=fc.DAYS)))
        for k in range(fc.DAYS):
            leads[k][0].append(x[k])
            leads[k][1].append(bom.reindex([d + pd.Timedelta(days=k)]).values[0])
    print(f"\nhigh-resolution forecasts from {len(inits)} runs")
    for k in (0, 2, 4, 6):
        score(f"  day {k}", np.array(leads[k][0]), np.array(leads[k][1]))


if __name__ == "__main__":
    main()
