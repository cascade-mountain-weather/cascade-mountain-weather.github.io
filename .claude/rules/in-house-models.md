---
paths:
  - "in-house/**"
  - "outlooks/**"
  - "assets/pattern-forecast.js"
  - "assets/ski-model*"
  - "assets/tele-*"
  - "assets/outlooks*"
  - "_data/resort_status.yml"
  - "data/forecast_model/**"
  - "data/mjo/**"
  - "data/ski/**"
  - "scripts/pattern_*.py"
  - "scripts/storm_*.py"
  - "scripts/rmm_*.py"
  - "scripts/tele_*.py"
  - "scripts/avalanche_now.py"
  - "scripts/fetch_subseasonal.py"
  - "scripts/check_s2s_update.py"
---

# In-house models and long-range tools

- **Sub-seasonal weather regimes and S2S alert** (Nov 2026): `scripts/fetch_subseasonal.py` saves the IRI/CW3E regime figures to `assets/data/subseasonal/` (bot-generated) every Wednesday; `scripts/check_s2s_update.py` watches CW3E's S&S Outlooks RSS feed (last post in `data/s2s/last_seen.json`) and the workflow `s2s_update.yml` opens a GitHub issue labeled `s2s-update` for a new post. `assets/model-viewer.js` has an opt-in side-by-side mode (a view returns `compare: [{label, view}, {label, view}]`; pages add a `layout` selector).
- **Powder Stash Predictor** (Nov 2026, `in-house/powder-stash.html`, name in `_config.yml` as `powder_model_name`): five-day ECMWF anomaly viewer plus a storm-pattern call and a zone map of how much more or less water a pattern brings than a normal storm. `scripts/pattern_model.py` builds `data/forecast_model/` (pattern centres, ERA5 baseline, zone table; committed, small) from the ERA5 storm-day analysis (`storm_idisp.py --k 6` must have run); `scripts/pattern_forecast.py` reads ECMWF open data (det and 50-member ENS, 12-hourly to 120 h), classifies each member and writes frames and JSON to `assets/forecast/` (gitignored). The page reads them from the `forecast-data` branch (`forecast_data_url` in `_config.yml`, same force-pushed single-commit approach as the satellite looper; the workflow is not built yet) and falls back to the local `assets/forecast/`. `assets/pattern-forecast.js` draws everything; its zone maps use `assets/data/basins.geojson` and `assets/data/pnw_basemap.json` (`scripts/build_pnw_basemap.py`). Dry/wet labels come from the median member's precipitation over the Cascades box. **Mt. Hood** (Mt Hood Test Site SNOTEL 651, `EXTRA_STATIONS` in `scripts/storm_zones.py`) is an extra zone: scored against the mean of the nine Washington zones, but it does not enter the storm-day mean or any Washington zone's baseline, so adding it changed none of the existing numbers. Its map polygon is HUC8 17070105 in `assets/data/basins.geojson` (rebuilt with `scripts/build_basins.py`).
- **Both tools, Dec 2026 redesign:** Powder Stash opens on the next wet day with a one-line answer, then one table: zones grouped by the storm-type verdict, beside NBM new snow, snow level and drive time from `ski_features.json` (pattern days and that snowfall cover the same 24 hours, ending 4 PM Pacific; Mt. Hood uses `hood_timberline`). The call always uses the ensemble; the weather maps load only when opened. The Fun Finder shows a top three with a why and a catch (`reasons()`: where an area differs most from the others that fit), a short list, and an area-by-day table. The goal buttons and "I'm feeling lucky" only set the slider weights (`GOALS`, `LUCKY`); lucky also picks the day, and in backcountry mode never one without a released NWAC rating. Both hide past days, warn when the forecast is old (NBM 18 h, ECMWF 30 h) and share the starting area in localStorage `cmw-home`.
- **Our MJO index** (Dec 2026, "Reading the Tea Leaves"): `scripts/rmm_forecast.py` (workflow `mjo.yml`, daily, deps `scripts/requirements-mjo.txt`) computes the Wheeler-Hendon RMM from ECMWF open data (u850, u200, ttr; high-resolution run plus 11 members) into `assets/data/rmm_now.json` and `rmm_phase.png` (bot-generated, do not hand-edit). Reference patterns `data/mjo/rmm_reference.npz` are committed, built once by `scripts/rmm_reference.py`; field caches in `data/mjo/cache` are gitignored. `scripts/rmm_validate.py` checks against BoM's official RMM. The page falls back to ROMI (`tele_now.json`) when the run is over 3 days old. The tea-leaves coefficients (`scripts/tele_export_joint.py`) count no ENSO before mid-December and measure snow and rain against normal for the date.
- **Avalanche ratings** (Dec 2026): `scripts/avalanche_now.py` (workflow `avalanche.yml`, hourly) writes `assets/data/avalanche_now.json` (bot-generated, do not hand-edit) from avalanche.org for the Type I Fun Finder. It must fail closed: `assets/ski-model.js` uses a rating only if it is unexpired, fetched within 12 h and dated for the chosen day (the highest band's danger); days past what a working feed covers stay listed in backcountry mode with a "not released" caveat, while a stale or missing feed rules them out; a failed zone keeps its old fetch time and the workflow goes red. `nwac_zone` in `data/ski/destinations.yml` must match a zone name in `assets/data/nwac_zones.geojson`.
- **Resort calendars** (Dec 2026): `_data/resort_status.yml` holds resorts' published open and closed dates, entered by hand (only what the resort has published; update `checked`, entries are ignored after 14 days). In the Fun Finder's resort mode a covered date replaces the snow-depth gate.
