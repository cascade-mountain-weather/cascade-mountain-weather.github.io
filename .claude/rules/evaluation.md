---
paths:
  - "evaluation*.html"
  - "assets/evaluation*"
  - "assets/data/evaluation.json"
  - "data/evaluation/**"
  - "data/forecasts/**"
  - "data/slr_model/**"
  - "scripts/*eval*.py"
  - "scripts/score_forecast.py"
  - "scripts/nbm_snapshot.py"
  - "scripts/weekend_runs.py"
  - "scripts/snotel_obs.py"
  - "scripts/ours_from_posts.py"
  - "scripts/hires_*.py"
  - "scripts/slr_*.py"
  - "scripts/cocorahs_obs.py"
  - "scripts/post_plume.py"
---

# Forecast evaluation

- **Evaluation (replaced Oct 2026):** `evaluation.html` is a client-side page driven by `assets/data/evaluation.json` (`assets/evaluation.js`, `assets/evaluation.css`), with a season selector. Per forecast: `scripts/nbm_snapshot.py` saves the NBM at forecast time, `scripts/score_forecast.py` scores it (observations in `scripts/snotel_obs.py`; your ranges are read from the posts by `scripts/ours_from_posts.py`), and `scripts/build_evaluation_json.py` rebuilds the page data. Seasons run September to August; add a new one to `SEASONS` in `build_evaluation_json.py`. The 2025-26 season was rebuilt with `scripts/backfill_evaluation.py`. The original page is archived at `evaluation-2025-26-original.html` (noindex); its scripts (`populate_evaluation_html.py`, `build_fx_evaluation.py`, etc.) are retired. **HRRR, RRFS and HRDPS** (`scripts/hires_models.py`, read through Herbie) are saved into each snapshot under `hires` (snow, liquid precipitation, and for HRRR and RRFS the freezing level at the sounding sites; the NBM adds `precip_in`, the sum of its deterministic 6 h APCP; the page has a Snowfall/Precipitation selector and a freezing level section, and the snow level is no longer shown) for the windows they reach in 48 hours (Friday) and scored on a "Friday only" view of the page; HRRR was backfilled for 2025-26 with `scripts/backfill_hires.py`, HRDPS is not archived so it starts with 2026-27 (its snowfall assumes 10:1). **Weekend totals for HRRR, RRFS and HRDPS** (Dec 2026): `scripts/weekend_runs.py` (needs Herbie; the Monday workflow runs it) uses the snapshot's run for every full day it reaches, then a newer 12Z run from the first missing day, and writes `data/forecasts/weekend_runs_<Friday>.json`, which `build_evaluation_json.py` adds to the totals. The page says these have a lead-time advantage; Friday only stays one run each. HRDPS runs expire after a few weeks, so its totals start Dec 4, 2026. **Our forecast windows** (Dec 2026 on): `scripts/post_plume.py` writes `ours.json` with `_windows` and per-site `days` (Friday = Thu 4 pm to Fri 4 pm, Saturday = Fri 4 pm to Sat 4 pm, Sunday = Sat 4 pm to Mon 4 am; total Thu 4 pm to Mon 4 am, edges 00Z/12Z), and the plume covers the same span; `score_forecast.py` scores our days and total over those windows (`observed_for_ours`), the models over their own. Older `ours.json` files (12-hour `periods`, total 4 am Fri to 4 am Mon) still score as before. **CoCoRaHS** volunteer reports within 25 km (`scripts/cocorahs_obs.py`) are saved as a cross-check, not a score. The precipitation tools page draws HRRR and HRDPS over the NBM plume from `assets/data/hires_plumes.json` (`scripts/hires_plume.py`, workflow `model_data.yml`, which also builds the NBM plumes and the meteograms). **Depth sensor out** (Nov 2026): when a SNOTEL station's depth series is mostly missing, `scripts/snotel_obs.py` (via the `fill` argument that `score_forecast.py` passes) estimates snowfall as SWE times a station-specific ratio adjusted for the Quillayute/Salem 700 hPa temperature and the storm's SWE, instead of the fixed 11% density; `scripts/slr_depth_model.py` holds the estimator and `data/slr_model/depth_model.json` (committed) the fitted levels. Rebuild with `scripts/slr_model_swe.py --export` after pulling hourly SNOTEL (`slr_pull_snotel_hourly.py`) and soundings (`slr_pull_soundings.py`); the study scripts (`slr_*.py`) write to git-ignored `data/slr/`. Skill, leave-one-season-out: typical error about 2 in on an 8 in storm (R^2 0.74 against 0.63 for one fixed ratio); the estimate is what a working SNOTEL depth sensor would have read, a lower bound on true new snow.
