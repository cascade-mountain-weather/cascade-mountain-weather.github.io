---
paths:
  - "assets/conditions-map*"
  - "assets/normals*"
  - "assets/radiosonde*"
  - "assets/snow-leaders*"
  - "assets/data/live_conditions.json"
  - "assets/data/normals.json"
  - "_data/areas.yml"
  - "data/snotel/**"
  - "tools/conditions-map.html"
  - "tools/radiosonde.html"
  - "scripts/collect_*.py"
  - "scripts/radiosonde_skewt.py"
  - "scripts/build_basins.py"
  - ".github/workflows/observations.yml"
---

# Live conditions, soundings and normals

- `assets/data/live_conditions.json` (hourly with `observations.yml`, `scripts/collect_live_conditions.py`; each station also carries the last 48 hours of `swe_hourly_in` and `precip_hourly_in`, one value per hour ending at `hourly_end_utc`, which the card's "All stations" section draws as one chart for the first SNOTEL station: SWE change and precipitation accumulation on the same axis, both starting at 0 at the left edge, so their signals can be compared. SNOTEL is fetched hourly from AWDB; SNOTEL snow depth is whole inches, so depth change is not charted) and `assets/data/normals.json` (daily, `scripts/collect_normals.py`) are bot-generated from `_data/areas.yml`; do not hand-edit. `assets/data/basins.geojson` is static (`scripts/build_basins.py`). The normals script reads a cached 1991-2020 temperature climatology (daily mean plus 25th/50th/75th percentiles, used for the popup charts) in `data/snotel/tavg_climo.json`; rebuild it with `--rebuild-climo` when a SNOTEL station is added.
- **Station outages:** when a source returns nothing for a station, `collect_live_conditions.py` keeps it in the file with `offline: true`, its location and last `obs_time`, and no readings (never old values); the map shows "Data not updated since X". Locations come from the previous file, or `normals.json` for SNOTEL.
- **Condition cards** (Dec 2026): the map popup, the all-areas cards and the area pages share `areaBody` in `assets/conditions-map.js`: one sentence, three big numbers (top gust, new snow, temperature; precipitation fills in for a missing one), and the stations behind a button, with the full table and SWE chart under "All readings". Each number comes from a station that measures it. `headline` writes the sentence from the cutoffs in `WIND_WORDS` (Danny's gust levels: breezy 15, strong 25, very windy 35 mph) and `SNOW_WORDS`; it describes readings and gives no advice. A wind sensor reading 0 is called possibly iced over, never calm.
- **Webcams** are listed per area in `_data/areas.yml` and reach the page through `live_conditions.json`, so a new one appears after the next hourly run on `main`. Types: `windy`, `youtube`, `iframe` (Roundshot, and `player.brownrice.com/embed/NAME` for Stevens and White Pass; `/snapshot/NAME` is a still for checking one), `image` (a still that its owner keeps replacing, such as the National Park Service cameras).
- **Condition Rankings** (Dec 2026, `assets/snow-leaders.js`): the homepage shows one drifting line with the top three of each category; "All categories" swaps it for a row per category with the top five. Density is 24-hour precipitation over 24-hour snowfall at one station (the one with the most new snow that measures both), lightest first, and needs at least 2 inches of new snow.
- **AWDB (SNOTEL) drops requests** (14 of 170 hourly runs in Dec 22-29, 2026: connection timeouts and 403s, never two runs in a row). Always go through `get_json` in `scripts/snotel_obs.py`, which retries both with growing pauses; the live conditions and normals scripts import it.
- **NWS alerts** (Dec 2026): `addAlerts` in `assets/conditions-map.js` reads watches, warnings and advisories in the browser from the NWS map service (`mapservices.weather.noaa.gov`, WWA layer 1, marine alerts left out), every 10 minutes, and the full text from `api.weather.gov` when an alert is opened. No bot and no saved file. A failed or old (over 2 hours) feed says so and draws nothing; ended alerts are dropped. The layer uses the NWS's own colors (`ALERT_COLORS`) and sits under the NWAC zones, which drop their shading to outlines while alerts are shown; the button on the map hides them. One line under the map names the colors in view, with no list of alerts, and a zone's popup lists the alerts at the clicked spot.
- **Every NWAC zone is drawn only if an area in `_data/areas.yml` has stations in it.** `west-slopes-central` and `east-slopes-south` exist for that; they have no ski area or forecast page, and `normals: false` keeps them off the homepage season charts.
- **East-flow watch** (Nov 2026): `live_conditions.json` also carries `east_flow`, the NGC81 (Mt. Si High School) minus KEAT sea-level-pressure gradient in mb (Synoptic, same hourly run and token; `fetch_east_flow` in `scripts/collect_live_conditions.py`, altimeter setting only if either station lacks SLP that hour). At or below -4 mb (NGC81 lower, east side higher) `assets/conditions-map.js` puts a flag on the crest that darkens with every half mb, plus a "East Flow Watch" chip bottom left; both appear only while active, and the chip popup adds wind and gust at Mt. Si High School. A failed fetch only sets `east_flow` to null and logs to `errors`; the map still works.
- **Radiosonde skew-Ts are pre-rendered** (Oct 2026): `scripts/radiosonde_skewt.py` (MetPy, deps in `scripts/requirements-skewt.txt`, workflow `observations.yml`, hourly, which also runs the live-conditions and radiosonde-history scripts) writes PNGs and `manifest.json` to `assets/data/radiosonde/` (newest 8 cycles per station; bot-generated, do not hand-edit). `assets/radiosonde.js` just reads the manifest; there is no in-browser Python anymore. Header logo/photo have small mobile copies (`cmw_logo-256.png`, `cascade_pano-mobile.jpeg`); the originals are kept.
