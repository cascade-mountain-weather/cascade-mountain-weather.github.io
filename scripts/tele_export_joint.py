"""Fit and export the coefficients for the on-site "tea leaves" predictor: assets/data/tele_joint.json.

    python scripts/tele_analysis.py && python scripts/tele_export_joint.py

This is the joint regression of tele_joint.py (PNA, ONI, PDO and the lagged MJO fitted together) with two changes:
  ENSO by time of year   ONI has no effect in November and early December, where the record shows none once the PNA is
                         known. It gets one coefficient for mid-winter and another for spring, with linear ramps between
                         (ENSO_RAMPS: Dec 15 to Jan 15, Mar 15 to Apr 15).
  time-of-year normals   every month has its own intercept. For snowfall, rain and big-snow days the effects are a
                         fraction of the normal for the date (y = a_month + clim(date) * sum(b * x)), so low-snow
                         months cannot produce runaway percentages.
Shape: lag, stats (mean and sd used to standardize PNA, ONI and PDO), mjo_freq (share of cold-season days in each MJO
class, 0 = weak), enso_ramps, and tiers -> metric -> term -> [coef, lo, hi] for the terms PNA, PDO, ONI_MID, ONI_SPRING
and MJO1..MJO8 (relative to a weak MJO). The page predicts the departure from normal for the date:
    sum(b_i * z_i) + (w_mid * b_mid + w_spring * b_spring) * z_ONI + (c_phase - sum(f_k * c_k))
Uncertainty: 90% bootstrap over whole seasons.
"""
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
import tele_analysis as ta  # noqa: E402
import tele_joint as tj  # noqa: E402

ROOT, RES = ta.ROOT, ta.RES
OUT = ROOT / "assets" / "data" / "tele_joint.json"
TIER = {"all stations": "all", "low (<4000 ft)": "low", "mid (4000-5000 ft)": "mid", "high (>=5000 ft)": "high"}
LAG = 8
# [start, end] as month-day: mid-winter ENSO fades in over the first ramp and hands over to spring over the second
ENSO_RAMPS = {"in": ["12-15", "01-15"], "spring": ["03-15", "04-15"]}


def season_day(month, day):
    """Days since Sep 1, so a winter runs forward without wrapping. Feb 29 counts as Feb 28."""
    if month == 2:
        day = min(day, 28)
    return (pd.Timestamp(2001 if month >= 9 else 2002, month, day) - pd.Timestamp(2001, 9, 1)).days


def enso_weights(idx):
    """Share of the mid-winter and spring ENSO coefficients that applies on each date."""
    d = np.array([season_day(t.month, t.day) for t in idx])

    def ramp(key):
        a, b = (season_day(*map(int, s.split("-"))) for s in ENSO_RAMPS[key])
        return np.clip((d - a) / (b - a), 0, 1)

    fade_in, spring = ramp("in"), ramp("spring")
    return fade_in * (1 - spring), fade_in * spring


def climatology(idx, y):
    """Normal for the date: monthly means of y, interpolated between mid-months."""
    m = pd.Series(y, index=idx).groupby(idx.month).mean()
    order = [11, 12, 1, 2, 3, 4, 5]
    return np.interp([season_day(t.month, t.day) for t in idx], [season_day(k, 15) for k in order], [m[k] for k in order])


def main():
    z = np.load(RES / "panel.npz")
    idx = pd.DatetimeIndex(z["idx"])
    season = z["season"]
    st = pd.read_csv(RES / "stations.csv", dtype={"id": str})
    X = tj.predictors(idx, LAG)                                      # also sets ta.PHASE_SHIFT
    ind, _ = ta.indices(idx, LAG)
    mj = ind["mjo"].values
    freq = {str(k): round(float((mj == k).mean()), 4) for k in range(1, 9)}
    freq["0"] = round(1 - sum(freq.values()), 4)                     # weak, or no OMI value
    w_mid, w_spring = enso_weights(idx)
    terms = ["PNA", "PDO", "ONI_MID", "ONI_SPRING"] + [f"MJO{k}" for k in range(1, 9)]
    base = X.assign(ONI_MID=X["ONI"] * w_mid, ONI_SPRING=X["ONI"] * w_spring)[terms]
    months = {f"M{m}": (idx.month == m).astype(float) for m in [12, 1, 2, 3, 4, 5]}      # November is the intercept
    elev = st["elev_ft"].values
    rng = np.random.default_rng(11)
    tiers = {}
    for metric in ["tanom", "swe", "rain", "bigsnow"]:
        M = z[metric] if metric == "tanom" else z[metric] / np.nanmean(z[metric], axis=0)
        for tier, pick in tj.TIERS.items():
            y = np.nanmean(M[:, pick(elev) & (np.isfinite(M).mean(axis=0) > 0.6)], axis=1)
            A = base if metric == "tanom" else base.mul(climatology(idx, y), axis=0)
            A = A.assign(**months)
            b, lo, hi = tj.fit_boot(A, y, season, terms + list(months), 300, rng)
            tiers.setdefault(TIER[tier], {})[metric] = {t: [round(float(v), 4) for v in (b[i + 1], lo[i + 1], hi[i + 1])] for i, t in enumerate(terms)}
        print("done", metric)
    out = {"generated_utc": f"{datetime.now(timezone.utc):%Y-%m-%dT%H:%MZ}", "lag": LAG, "stats": X.attrs["stats"], "mjo_freq": freq,
           "enso_ramps": ENSO_RAMPS, "tiers": tiers, "period": "Nov-May, seasons 1992-2026, 36 SNOTEL stations"}
    OUT.write_text(json.dumps(out, separators=(",", ":")), encoding="utf-8")
    print("wrote", OUT, OUT.stat().st_size // 1024, "KB")
    for tier in ["all", "low"]:
        for metric, c in tiers[tier].items():
            print(f"  {tier:4s} {metric:8s}", "  ".join(f"{t} {c[t][0]:+.2f} [{c[t][1]:+.2f},{c[t][2]:+.2f}]" for t in terms[:4]))


if __name__ == "__main__":
    main()
