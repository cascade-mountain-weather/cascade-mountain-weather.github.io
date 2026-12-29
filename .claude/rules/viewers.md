---
paths:
  - "tools/**"
  - "assets/model-*"
  - "assets/satellite-loop.js"
  - "assets/data/sst/**"
  - "scripts/sst_anomaly_maps.py"
  - "scripts/*satellite*.py"
  - ".github/workflows/update_satellite_loop.yml"
---

# Forecast tools and image viewers

- **Shared viewer** (`assets/model-viewer.js`, `.css`): one look for the satellite loop and every forecast tool. A slim control strip under the image, tap to expand on a dark background. Forecast maps show the valid time, model run and any "previous run" note in the strip (maps carry titles and color scales at their edges); only a `clock` loop stamps its time on the image. Do not add a second style or a per-page variant.
- **Satellite and Radar Loop** (Dec 2026, `tools/satellite-loop.html`): runs in the shared model viewer (`assets/satellite-loop.js` feeds it, using the viewer's `observed` + `clock`, `startAtEnd`, `frameScale` and `overlay` options, so play, speed, zoom and Expand match the tools pages). Three loops on the force-pushed `satellite-data` branch, both the last 6 hours at about 10 minutes: Pacific Northwest true color + radar at the branch root, North Pacific air mass in `airmass/`, western US air mass in `airmass-west/` (`update_satellite_loop.yml`; `build_cod_satellite_loop.py` reads the product from the COD URL, `publish_satellite_frames.py --subdir airmass`). The air mass steps are `continue-on-error`, and the page leaves a loop out of its menu while its `manifest.json` is missing. The NWAC zone and area overlay is fitted to the Pacific Northwest frame only.
- **Forecast Tools / Upper Air and Surface Weather** (Nov 2026): the nav menu "Model Tools" is now "Forecast Tools" and `tools/model-tools-synoptic.html` is "Upper Air and Surface Weather" (URLs unchanged). `assets/model-tools-synoptic.js` groups: Utah overview, upper level, mid and surface level, moisture. UW WRF 4 km 850 hPa temperature and the UW WRF 10 m wind, gust and max-gust maps (`ww_wssfc`, `ww_wgsfc`, `ww_wgmax`, 4 km to 120 h, 1.33 km to 72 h) are on the same page. The ECMWF Open Charts products were removed; `.github/workflows/ecmwf_charts.yml` and `scripts/fetch_ecmwf_charts.py` are now unused.
- **WeatherNext 3 meteograms** (Dec 2026): the precipitation tools page shows ai-weather-guy.com's ensemble meteograms by loading their page in an iframe cropped to the chart (`view.frame` in `assets/model-viewer.js`; `wn3Product` and each area's `wn3` point in `assets/model-tools-areas.js`). Their chart has no image URL. The crop is measured on their layout at 1100x800, so if it looks shifted, re-measure. Blewett uses their Mission Ridge point; Mt. Hood uses Timberline; Washington Pass has no point. The freezing level page uses the same frame for 2 m temperature. The upper air page only links out to ai-weather-guy.com (their hotlinked map frames went stale and were removed).
- **North Pacific SST anomaly** (Nov 2026): `scripts/sst_anomaly_maps.py` (workflow `sst_anomaly.yml`, daily) renders NOAA OISST v2.1 anomaly maps for Japan to the Washington coast into `assets/data/sst/` (a frame every 5 days plus the latest, 60 days kept; bot-generated, do not hand-edit); the synoptic tools page reads `manifest.json` as the "North Pacific SST anomaly" product. **Image viewer backstop:** `assets/model-viewer.js` `pickRun` judges a run with many frames from a sample (first, middle, last hour) instead of downloading every frame (Utah maps are over 1 MB each, which made the Utah and CW3E products slow or blank); a failed image shows a Try again button.
