---
name: run-evaluation
description: Score the latest forecast weekend against SNOTEL and soundings and refresh the evaluation page data. Use on Monday after a forecast weekend ends.
---

# Weekly forecast evaluation

Run from the repo root in the `cmw-herbie` conda env (Herbie, cfgrib, eccodes; see `docs/nbm_fields.md`).

## Each weekend

1. **Thursday, when the forecast is written:** `python scripts/nbm_snapshot.py` (newest long NBM cycle, Friday to Sunday). It writes `data/forecasts/nbm_snapshot_<first-day>.json`: NBM snowfall and liquid precipitation, plus HRRR, RRFS and HRDPS snowfall and precipitation, and the HRRR and RRFS freezing level at the sounding sites. The NBM cannot be rebuilt later for the exact run you saw, so capture it then, and write your call into `assets/images/<Thursday YYYYMMDD>_fx/ours.json` (`total`, and optionally `precip`).
   `python scripts/draft_forecast_tables.py` drafts the post's snowfall and snow-level tables from it.
2. **Monday, after the weekend:** `python scripts/score_forecast.py data/forecasts/nbm_snapshot_<first-day>.json` scores it against SNOTEL snowfall and precipitation (`scripts/snotel_obs.py`) and the radiosonde freezing level, and reads your ranges from the post's `ours.json` (or the older post tables, `scripts/ours_from_posts.py`). The snow level is still computed for the backfill but is no longer shown. Output: `data/evaluation/score_<first-day>.json`.
   `score_forecast.py` also adds HRRR/HRDPS (saved in the snapshot by `nbm_snapshot.py`) and the CoCoRaHS cross-check.
3. `python scripts/weekend_runs.py --first-day <first-day>` (needs Herbie) builds the HRRR, RRFS and HRDPS weekend totals from more than one run. The Monday workflow does it if you skip it.
4. `python scripts/storm_conditions.py` saves the weekend's wind and freezing level for the storm types (the Monday script does it too). Then `python scripts/build_evaluation_json.py` rebuilds `assets/data/evaluation.json`, which `evaluation.html` reads in the browser. The weekend's season comes from its date.

## Notes

- Your forecast ranges come from the post's weekend-total table. The saved `eval_forecast_*.json` files are retired: several held wrong ranges.
- The observed snowfall is an estimate and a wide range; see the docstring in `scripts/snotel_obs.py` for the checks (trace precipitation, rain on snow, depth spikes).
- To redo a whole past season after changing the method: `python scripts/backfill_evaluation.py --rescore`. To add HRRR to old snapshots first: `python scripts/backfill_hires.py`.
- A new season needs an entry in `SEASONS` in `scripts/build_evaluation_json.py`. Test weekends before a season's first real forecast go in `PRESEASON`.
- Run `jekyll build` and open `/evaluation.html` to check it. Do not commit or push unless asked.
