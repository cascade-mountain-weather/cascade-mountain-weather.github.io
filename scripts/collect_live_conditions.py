"""Collect live station conditions for the homepage/live-conditions map.

Reads _data/areas.yml, pulls the last ~3 days of hourly data for every station
(NWAC via Synoptic, SNOTEL via NRCS AWDB), derives 24h/72h changes and
data-trust flags, and writes assets/data/live_conditions.json.

Run from the repo root:  python scripts/collect_live_conditions.py
"""
import json
import math
import os
import re
import sys
from bisect import bisect_left, bisect_right
from datetime import datetime, timedelta, timezone
from statistics import median
from zoneinfo import ZoneInfo
from pathlib import Path

import requests
import yaml

from snotel_obs import get_json as awdb_json

REPO = Path(__file__).resolve().parent.parent
AREAS_FILE = REPO / '_data' / 'areas.yml'
OUT_FILE = REPO / 'assets' / 'data' / 'live_conditions.json'

# Never commit the token: it comes from the SYNOPTIC_TOKEN secret (Actions) or the environment.
SYNOPTIC_TOKEN = (os.environ.get('SYNOPTIC_TOKEN') or '').strip()  # a pasted secret often carries a trailing newline
if not SYNOPTIC_TOKEN:
    raise SystemExit('SYNOPTIC_TOKEN is not set. Add it as a repository secret (Actions) or export it locally.')
SYNOPTIC_URL = 'https://api.synopticdata.com/v2/stations/timeseries'

LOOKBACK_HOURS = 72
SNOW_TOTAL_DAYS = 5          # length of the running snowfall total
HOURLY_STEPS = 48            # hourly history kept per station for the popup chart (SWE and precipitation)
FETCH_HOURS = 24 * 30        # Synoptic's max; keeps long-dead stations visible, flagged
TREND_HOURS = 3              # the warming/cooling rate is the average over this many hours
STALE_HOURS = 6              # last report older than this -> flagged stale

# Checklist thresholds
SNOW_DEPTH_RISE_IN = 2.0     # 72h net depth increase counted as "recent snow"
SWE_RISE_IN = 0.25           # 72h SWE increase counted as "recent snow"
PRECIP_72H_IN = 0.10
HUMID_RH = 90
FOG_SPREAD_F = 3.0           # air temp minus dew point at or below this -> visibility flag

# Depth sensor spikes (e.g. Alpental Mid-Mountain jumping from 13 in to 54 or 248 in for an hour)
SPIKE_WINDOW_H = 12          # each reading is compared with the median of the readings this many hours either side of it
SPIKE_IN = 12.0              # further than this from that median is a spike and is dropped (a real storm moves the median with it)
SMOOTH_H = 3                 # the snowfall total samples depth as the median of this many hours, so sensor jitter does not add up

# Data-trust flags (caution only, the data is still shown)
DEPTH_SWING_IN = 36.0        # depth range within 24h larger than this is suspect
OFFSEASON_END = (10, 15)     # snow depth reported before Oct 15 is flagged unless water equivalent backs it up; from Oct 15 on it is never flagged for the season
OFFSEASON_SWE_IN = 0.5       # SWE (own, or any SNOTEL in the area) at least this deep confirms real early-season snow
DEPTH_VS_REF_IN = 24.0       # depth this far above every SNOTEL in the area is suspect
UNSUPPORTED_RISE_IN = 3.0    # slack (in) on top of what the nearby SWE gain or precipitation could build
REGION_KM = 40.0             # "the region" for that check: stations within this distance (the station's own SWE and precip count too)
MAX_SNOW_RATIO = 20.0        # snow-to-liquid ratio of the lightest powder: the most depth a given amount of liquid can build

now = datetime.now(timezone.utc)


# --- small series helpers -------------------------------------------------

def last_value(series):
    """(time, value) of the newest non-null point, or (None, None)."""
    for t, v in reversed(series):
        if v is not None:
            return t, v
    return None, None


def value_at(series, when, tolerance_h=6):
    """Newest non-null value at or before `when`, if within tolerance."""
    best = None
    for t, v in series:
        if v is None or t > when:
            continue
        best = (t, v)
    if best and (when - best[0]) <= timedelta(hours=tolerance_h):
        return best[1]
    return None


def temp_trend(series):
    """Temperature change in F per hour, averaged over the last TREND_HOURS; None without a reading near both ends."""
    end_t, end = last_value(series)
    if end is None:
        return None
    start = value_at(series, end_t - timedelta(hours=TREND_HOURS), tolerance_h=1)
    return None if start is None else round((end - start) / TREND_HOURS, 1)


def in_window(series, hours):
    cutoff = now - timedelta(hours=hours)
    return [(t, v) for t, v in series if v is not None and t >= cutoff]


def net_change(series, hours, tolerance_h=6):
    cur_t, cur = last_value(series)
    if cur is None:
        return None
    past = value_at(series, cur_t - timedelta(hours=hours), tolerance_h)
    return None if past is None else round(cur - past, 2)


def clean_depth(series):
    """The depth series without spikes. A bad run longer than SPIKE_WINDOW_H survives; reject_unsupported_rises is the guard for that."""
    pts = [(t, v) for t, v in series if v is not None]
    times = [t for t, _ in pts]
    span = timedelta(hours=SPIKE_WINDOW_H)
    return [(t, v) for t, v in pts
            if abs(v - median(w for _, w in pts[bisect_left(times, t - span):bisect_right(times, t + span)])) <= SPIKE_IN]


def depth_at(series, when):
    """Median depth over the SMOOTH_H hours ending at `when`; with nothing in them, the last reading before (as value_at)."""
    vals = [v for t, v in series if v is not None and when - timedelta(hours=SMOOTH_H) < t <= when]
    return median(vals) if vals else value_at(series, when)


def snow_total(series, days=SNOW_TOTAL_DAYS):
    """Running snowfall over `days`: the sum of each 24 h rise in snow depth (end minus start, a fall counts as 0), so settling between
    storms does not cancel new snow. None unless every one of the days can be measured, so a gappy record never shows a partial total."""
    end_t, _ = last_value(series)
    if end_t is None:
        return None
    total = 0.0
    for k in range(days):
        later = depth_at(series, end_t - timedelta(hours=24 * k))
        earlier = depth_at(series, end_t - timedelta(hours=24 * (k + 1)))
        if later is None or earlier is None:
            return None
        total += max(later - earlier, 0.0)
    return round(total, 2)


def hourly_grid():
    """The hour ends covered by the hourly history: HOURLY_STEPS hours ending at the current hour (UTC)."""
    end = now.replace(minute=0, second=0, microsecond=0)
    return [end - timedelta(hours=HOURLY_STEPS - 1 - i) for i in range(HOURLY_STEPS)]


def hourly_series(series, grid, digits=1):
    """One value per grid hour: the newest reading in the hour ending then (None if there was none).
    SNOTEL reports on the hour; NWAC stations report every 10 to 15 minutes, so the last reading of each hour is used."""
    pts = [(t, v) for t, v in series if v is not None]
    out = []
    for h_end in grid:
        in_hour = [v for t, v in pts if h_end - timedelta(hours=1) < t <= h_end]
        out.append(round(in_hour[-1], digits) if in_hour else None)
    return out if sum(v is not None for v in out) >= 2 else None


def precip_hourly(raw, grid=None):
    """Precipitation in each grid hour (inches). SNOTEL reports a running total, so each hour is the step in that total
    (a drop, such as a reset, counts as 0; a missing reading leaves the hour unknown). NWAC stations report an hourly amount."""
    grid = grid or hourly_grid()
    if raw['precip_accum']:
        ext = [grid[0] - timedelta(hours=1)] + grid
        acc = hourly_series(raw['precip_accum'], ext, 2) or [None] * len(ext)
        out = [None if acc[i] is None or acc[i + 1] is None else round(max(acc[i + 1] - acc[i], 0.0), 2) for i in range(len(grid))]
    else:
        out = hourly_series(raw['precip_hourly'], grid, 2) or [None] * len(grid)
    return out if sum(v is not None for v in out) >= 2 else None


def accum_change(series, hours):
    """Change in a running accumulation (e.g. SNOTEL PREC, which reports sparsely); resets clamp to 0."""
    change = net_change(series, hours, tolerance_h=12)
    return None if change is None else max(change, 0.0)


def summed(series, hours):
    vals = [v for _, v in in_window(series, hours)]
    return round(sum(vals), 2) if vals else None


def dew_point_f(temp_f, rh):
    if temp_f is None or rh is None or rh <= 0:
        return None
    t_c = (temp_f - 32) * 5 / 9
    a, b = 17.625, 243.04
    g = math.log(rh / 100.0) + a * t_c / (b + t_c)
    return round((b * g / (a - g)) * 9 / 5 + 32, 1)


def wet_bulb_f(temp_f, rh):
    """Wet-bulb temperature (deg F) from air temperature (deg F) and relative humidity (%), Stull (2011). Good for RH 5 to 99% and -20 to 50 C;
    outside that range (or with no humidity) it returns None rather than a wrong number."""
    if temp_f is None or rh is None or not (5 <= rh <= 100):
        return None
    t = (temp_f - 32) * 5 / 9
    if not (-20 <= t <= 50):
        return None
    rh = min(rh, 99.0)
    tw = (t * math.atan(0.151977 * (rh + 8.313659) ** 0.5) + math.atan(t + rh) - math.atan(rh - 1.676331)
          + 0.00391838 * rh ** 1.5 * math.atan(0.023101 * rh) - 4.686035)
    return tw * 9 / 5 + 32


def r(x, n=1):
    return None if x is None else round(x, n)


# --- fetchers -------------------------------------------------------------

def parse_iso(s):
    return datetime.fromisoformat(s.replace('Z', '+00:00')).astimezone(timezone.utc)


def fetch_synoptic(stids):
    resp = requests.get(SYNOPTIC_URL, params={
        'token': SYNOPTIC_TOKEN,
        'stid': ','.join(stids),
        # Fetch a wider window than the 72 h we summarize so a station that went
        # quiet still appears (flagged stale) instead of vanishing from the map.
        'recent': FETCH_HOURS * 60,
        'obtimezone': 'utc',
        'units': 'english,speed|mph',
    }, timeout=60)
    resp.raise_for_status()
    data = resp.json()
    if data['SUMMARY'].get('RESPONSE_CODE') not in (1, 2):
        raise RuntimeError(f"Synoptic error: {data['SUMMARY']}")
    out = {}
    for st in data.get('STATION', []):
        obs = st['OBSERVATIONS']
        times = [parse_iso(t) for t in obs.get('date_time', [])]

        def var(name):
            key = next((k for k in obs if k.startswith(name + '_set_1')), None)
            return list(zip(times, obs[key])) if key else []

        out[st['STID']] = {
            'name': st['NAME'],
            'lat': float(st['LATITUDE']),
            'lon': float(st['LONGITUDE']),
            'elev_ft': float(st['ELEVATION']),
            'temp': var('air_temp'),
            'rh': var('relative_humidity'),
            'dew': var('dew_point_temperature'),
            'wind': var('wind_speed'),
            'gust': var('wind_gust'),
            'wdir': var('wind_direction'),
            'depth': var('snow_depth'),
            'swe': [],
            'precip_hourly': var('precip_accum_one_hour'),
            'precip_accum': [],
        }
    return out


# --- east-flow watch ------------------------------------------------------
# Sea-level pressure at Mt. Si High School (NGC81, North Bend, west of the crest) minus Pangborn Memorial in Wenatchee (KEAT, east), in mb. East of the
# crest has the higher pressure when air is pushed west through the passes, so the gradient goes negative; at or below EAST_FLOW_MB it is flagged.
EAST_FLOW_STATIONS = ('NGC81', 'KEAT')
EAST_FLOW_MB = -4.0
EAST_FLOW_HOURS = 48         # hourly gradient history kept


def east_flow_summary(raw, grid):
    """{'NGC81': {'name', 'slp': [(time, mb)], 'alt': [...]}, ...} -> the east-flow block for the JSON, or None without a usable pair.
    Hourly values (the last reading of each hour, as for the SNOTEL series) are paired by hour; the gradient is NGC81 minus KEAT from sea-level
    pressure, or from the altimeter setting when either station has no sea-level pressure that hour (never one of each: they are not comparable)."""
    west, east = (raw.get(s) for s in EAST_FLOW_STATIONS)
    if not west or not east:
        return None
    hourly = {s: {k: hourly_series(raw[s][k], grid, 2) or [None] * len(grid) for k in ('slp', 'alt')} for s in EAST_FLOW_STATIONS}
    series, basis = [], []
    for i in range(len(grid)):
        pair = None
        for key in ('slp', 'alt'):
            w, e = hourly[EAST_FLOW_STATIONS[0]][key][i], hourly[EAST_FLOW_STATIONS[1]][key][i]
            if w is not None and e is not None:
                pair = (round(w - e, 1), key)
                break
        series.append(pair[0] if pair else None)
        basis.append(pair[1] if pair else None)
    idx = max((i for i, v in enumerate(series) if v is not None), default=None)
    if idx is None:
        return None
    g = series[idx]
    key = basis[idx]

    def latest(name):
        # newest reading of the west station's wind (speed, gust, direction) within the last 3 hours of the data
        vals = [(t, v) for t, v in raw[EAST_FLOW_STATIONS[0]].get(name, []) if v is not None]
        if not vals:
            return None
        t, v = max(vals, key=lambda x: x[0])
        return round(v, 1) if (grid[-1] - t) <= timedelta(hours=3) else None
    wind = {'speed_mph': latest('wspd'), 'gust_mph': latest('gust'), 'dir_deg': latest('wdir')}
    return {
        'gradient_mb': g,                          # NGC81 minus KEAT: negative when the east side is higher
        'threshold_mb': EAST_FLOW_MB,
        'west': EAST_FLOW_STATIONS[0],
        'east': EAST_FLOW_STATIONS[1],
        'active': g <= EAST_FLOW_MB,
        'valid_utc': grid[idx].strftime('%Y-%m-%dT%H:%M:%SZ'),
        'basis': 'sea-level pressure' if key == 'slp' else 'altimeter setting',
        'stations': {s: {'name': raw[s]['name'], 'pressure_mb': hourly[s][key][idx]} for s in EAST_FLOW_STATIONS},
        'wind': wind if any(v is not None for v in wind.values()) else None,   # at the west station (mph, degrees)
        'series_mb': series,                       # one value per hour, oldest first, the last ending at series_end_utc
        'series_end_utc': grid[-1].strftime('%Y-%m-%dT%H:%M:%SZ'),
    }


def fetch_east_flow():
    grid = [g for g in hourly_grid()][-EAST_FLOW_HOURS:]
    resp = requests.get(SYNOPTIC_URL, params={
        'token': SYNOPTIC_TOKEN, 'stid': ','.join(EAST_FLOW_STATIONS), 'vars': 'sea_level_pressure,altimeter,wind_speed,wind_gust,wind_direction',
        'recent': (EAST_FLOW_HOURS + 6) * 60, 'obtimezone': 'utc', 'units': 'pres|mb,speed|mph',
    }, timeout=60)
    resp.raise_for_status()
    data = resp.json()
    if data['SUMMARY'].get('RESPONSE_CODE') not in (1, 2):
        raise RuntimeError(f"Synoptic error: {data['SUMMARY']}")
    raw = {}
    for st in data.get('STATION', []):
        obs = st['OBSERVATIONS']
        times = [parse_iso(t) for t in obs.get('date_time', [])]

        def var(name):
            key = name + '_set_1' if name + '_set_1' in obs else next((k for k in obs if k.startswith(name + '_set_1')), None)
            return list(zip(times, obs[key])) if key else []

        raw[st['STID']] = {'name': st['NAME'], 'slp': var('sea_level_pressure'), 'alt': var('altimeter'),
                          'wspd': var('wind_speed'), 'gust': var('wind_gust'), 'wdir': var('wind_direction')}
    return east_flow_summary(raw, grid)


def fetch_awdb(triplets):
    meta = {m['stationTriplet']: m for m in awdb_json('stations', {'stationTriplets': ','.join(triplets)}, timeout=60)}

    begin = (now - timedelta(hours=max(LOOKBACK_HOURS, 24 * SNOW_TOTAL_DAYS) + 30)).strftime('%Y-%m-%d')
    end = (now + timedelta(days=1)).strftime('%Y-%m-%d')
    rows = awdb_json('data', {
        'stationTriplets': ','.join(triplets),
        'elements': 'SNWD,WTEQ,PREC,TOBS,RHUM,WSPDV,WSPDX,WDIRV',
        'duration': 'HOURLY',
        'beginDate': begin,
        'endDate': end,
    }, timeout=90)

    out = {}
    for entry in rows:
        trip = entry['stationTriplet']
        m = meta.get(trip, {})
        tz_h = float(m.get('dataTimeZone', -8.0))
        series = {}
        for el in entry.get('data', []):
            code = el['stationElement']['elementCode']
            pts = []
            for p in el.get('values', []):
                # AWDB times are naive station-local standard time.
                t = datetime.strptime(p['date'], '%Y-%m-%d %H:%M').replace(tzinfo=timezone.utc) - timedelta(hours=tz_h)
                pts.append((t, p.get('value')))
            series[code] = pts
        out[trip] = {
            'name': m.get('name', trip),
            'lat': m.get('latitude'),
            'lon': m.get('longitude'),
            'elev_ft': m.get('elevation'),
            'temp': series.get('TOBS', []),
            'rh': series.get('RHUM', []),
            'dew': [],
            'wind': series.get('WSPDV', []),
            'gust': series.get('WSPDX', []),
            'wdir': series.get('WDIRV', []),
            'depth': series.get('SNWD', []),
            'swe': series.get('WTEQ', []),
            'precip_hourly': [],
            'precip_accum': series.get('PREC', []),
        }
    return out


# --- per-station summary --------------------------------------------------

def summarize(cfg, raw):
    raw = dict(raw, depth=clean_depth(raw['depth']))   # spikes never reach the depth, its changes or the snowfall total
    obs_t, temp = last_value(raw['temp'])
    _, rh = last_value(raw['rh'])
    _, dew = last_value(raw['dew'])
    if dew is None:
        dew = dew_point_f(temp, rh)
    _, wind = last_value(raw['wind'])
    _, gust = last_value(raw['gust'])
    _, wdir = last_value(raw.get('wdir', []))   # degrees the wind blows FROM; not every station reports it
    d_t, depth = last_value(raw['depth'])
    s_t, swe = last_value(raw['swe'])
    newest = max([t for t in (obs_t, d_t, s_t) if t], default=None)

    if raw['precip_accum']:
        p6 = accum_change(raw['precip_accum'], 6)
        p24 = accum_change(raw['precip_accum'], 24)
        p72 = accum_change(raw['precip_accum'], 72)
        p_total = accum_change(raw['precip_accum'], 24 * SNOW_TOTAL_DAYS)
    else:
        p6 = summed(raw['precip_hourly'], 6)
        p24 = summed(raw['precip_hourly'], 24)
        p72 = summed(raw['precip_hourly'], 72)
        p_total = summed(raw['precip_hourly'], 24 * SNOW_TOTAL_DAYS)

    depth_window = [v for _, v in in_window(raw['depth'], 24)]
    temps_24h = [v for _, v in in_window(raw['temp'], 24)]   # rolling 24 h (not the calendar day)
    return {
        'id': cfg['id'],
        'label': cfg.get('label') or raw['name'],
        'network': cfg['network'],
        'primary': bool(cfg.get('primary')),
        'lat': raw['lat'],
        'lon': raw['lon'],
        'elev_ft': round(raw['elev_ft']) if raw['elev_ft'] is not None else None,
        'obs_time': newest.strftime('%Y-%m-%dT%H:%M:%SZ') if newest else None,
        'temp_f': r(temp),
        'temp_hi_24h_f': r(max(temps_24h)) if temps_24h else None,
        'temp_lo_24h_f': r(min(temps_24h)) if temps_24h else None,
        'temp_trend_f_per_h': temp_trend(raw['temp']),
        'rh': r(rh, 0),
        'dewpoint_f': r(dew),
        'wind_mph': r(wind),
        'gust_mph': r(gust),
        'wind_dir_deg': r(wdir, 0),
        'wetbulb_f': r(wet_bulb_f(temp, rh)),
        'snow_depth_in': r(depth),
        'swe_in': r(swe, 1) if swe is not None else None,
        'precip_6h_in': r(p6, 2),
        'precip_24h_in': r(p24, 2),
        'precip_72h_in': r(p72, 2),
        'swe_change_1h_in': net_change(raw['swe'], 1, tolerance_h=3),
        'swe_change_6h_in': net_change(raw['swe'], 6, tolerance_h=6),
        'swe_change_24h_in': net_change(raw['swe'], 24),
        'depth_change_24h_in': net_change(raw['depth'], 24),
        'depth_change_72h_in': net_change(raw['depth'], 72),
        'swe_change_72h_in': net_change(raw['swe'], 72),
        'snow_5d_in': snow_total(raw['depth']),
        '_liquid_5d': max(p_total or 0, net_change(raw['swe'], 24 * SNOW_TOTAL_DAYS) or 0),
        '_depth_range_24h': (max(depth_window) - min(depth_window)) if depth_window else None,
        'has_swe': bool(raw['swe']),
        'swe_hourly_in': hourly_series(raw['swe'], hourly_grid(), 2),
        'precip_hourly_in': precip_hourly(raw),
        'trust': {'ok': True, 'reasons': []},
    }


def km_between(a, b):
    p1, p2 = math.radians(a['lat']), math.radians(b['lat'])
    h = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(b['lon'] - a['lon']) / 2) ** 2
    return 12742 * math.asin(math.sqrt(h))


def reject_unsupported_rises(all_stations):
    """Snow cannot appear from nothing: a depth rise larger than the slack plus what the most SWE gain or precipitation at any station within
    REGION_KM (itself included) could build at MAX_SNOW_RATIO is a sensor error (e.g. Alpental Base reporting 233 in on a bare slope). The depth
    and its changes are blanked, the reported value is kept in snow_depth_raw_in, and the station is flagged so nothing downstream counts it."""
    for s in all_stations:
        rises = [c for c in (s['depth_change_24h_in'], s['depth_change_72h_in']) if c is not None]
        if not rises or max(rises) <= UNSUPPORTED_RISE_IN:
            continue
        near = [o for o in all_stations if km_between(s, o) <= REGION_KM]
        liquid = max([max(o['swe_change_72h_in'] or 0, o['precip_72h_in'] or 0) for o in near], default=0)
        if max(rises) <= UNSUPPORTED_RISE_IN + MAX_SNOW_RATIO * liquid:
            continue
        s['snow_depth_raw_in'] = s['snow_depth_in']
        s['_rejected'] = (f'Snow depth rose {max(rises):.0f} in but SWE and precipitation within {REGION_KM:.0f} km only support about {MAX_SNOW_RATIO * liquid:.0f} in: '
                          f'reported {s["snow_depth_in"]:.0f} in, ignored')
        s['snow_depth_in'] = s['depth_change_24h_in'] = s['depth_change_72h_in'] = s['snow_5d_in'] = None
    # The same test for the 5-day total, against 5 days of liquid nearby
    for s in all_stations:
        if s['snow_5d_in'] is not None and s['snow_5d_in'] > UNSUPPORTED_RISE_IN:
            liquid = max((o['_liquid_5d'] for o in all_stations if km_between(s, o) <= REGION_KM), default=0)
            if s['snow_5d_in'] > UNSUPPORTED_RISE_IN + MAX_SNOW_RATIO * liquid:
                s['snow_5d_in'] = None
    for s in all_stations:
        del s['_liquid_5d']


def apply_trust_flags(stations):
    """Add caution reasons. Never drops data, just marks it questionable."""
    refs = [s for s in stations if s['network'] == 'SNOTEL' and s['snow_depth_in'] is not None]
    ref_max_depth = max((s['snow_depth_in'] for s in refs), default=None)
    ref_max_swe = max((s['swe_in'] for s in stations if s['network'] == 'SNOTEL' and s['swe_in'] is not None), default=0)

    for s in stations:
        reasons = []
        depth = s['snow_depth_in']
        if s.get('_rejected'):
            reasons.append(s.pop('_rejected'))

        if s['obs_time'] is None:
            reasons.append('No recent data')
        elif now - parse_iso(s['obs_time']) > timedelta(hours=STALE_HOURS):
            hrs = int((now - parse_iso(s['obs_time'])).total_seconds() // 3600)
            age = f'{hrs} h' if hrs < 48 else f'{hrs // 24} days'
            reasons.append(f'No report in {age}')

        if s['temp_f'] is not None and not -35 <= s['temp_f'] <= 115:
            reasons.append('Implausible temperature reading')

        if depth is not None:
            if depth < 0:
                reasons.append('Negative snow depth')
            if (now.month, now.day) < OFFSEASON_END and now.month >= 7 and depth > 0 and max(s['swe_in'] or 0, ref_max_swe) < OFFSEASON_SWE_IN:
                reasons.append('Snow depth reported in the off-season, may be sensor error')
            if s['_depth_range_24h'] is not None and s['_depth_range_24h'] > DEPTH_SWING_IN:
                reasons.append(f'Snow depth swung {s["_depth_range_24h"]:.0f} in within 24 h')
            if s['has_swe'] and s['swe_in'] is not None and depth > 3 and s['swe_in'] <= 0:
                reasons.append('Snow depth with zero SWE')
            if (s['network'] != 'SNOTEL' and ref_max_depth is not None
                    and depth > ref_max_depth + DEPTH_VS_REF_IN):
                reasons.append('Snow depth far above nearby SNOTEL')

        s['trust'] = {'ok': not reasons, 'reasons': reasons}
        del s['_depth_range_24h']
        del s['has_swe']


def build_checklist(stations):
    def is_unusable(s):
        return any(x.startswith(('No ', 'Implausible')) for x in s['trust']['reasons'])

    usable = [s for s in stations if s['obs_time'] and not is_unusable(s)]
    trusted = [s for s in stations if s['trust']['ok']]
    primary = next((s for s in usable if s['primary']), None) or (usable[0] if usable else None)

    def best(key):
        """Largest value among trusted stations; if none of them report this
        metric, fall back to flagged-but-live stations and mark it unverified."""
        for pool, unverified in ((trusted, False), (usable, True)):
            vals = [s[key] for s in pool if s[key] is not None]
            if vals:
                return max(vals), unverified
        return None, False

    snow_depth, u1 = best('depth_change_72h_in')
    swe_rise, u2 = best('swe_change_72h_in')
    precip72, u3 = best('precip_72h_in')
    precip24, u4 = best('precip_24h_in')
    snow_tag = ' (unverified)' if (snow_depth is not None and u1) or (swe_rise is not None and u2) else ''
    precip_tag = ' (unverified)' if (precip72 is not None and u3) else ''

    def flag(known, hit):
        return 'unknown' if not known else ('yes' if hit else 'no')

    items = [{
        'key': 'snow_72h',
        'label': 'Snow in the last 72 h',
        'status': flag(snow_depth is not None or swe_rise is not None,
                       (snow_depth or 0) >= SNOW_DEPTH_RISE_IN or (swe_rise or 0) >= SWE_RISE_IN),
        'detail': (', '.join(x for x in (
            f'depth {snow_depth:+.1f} in' if snow_depth is not None else '',
            f'SWE {swe_rise:+.2f} in' if swe_rise is not None else '') if x) + snow_tag) or None,
    }, {
        'key': 'precip_72h',
        'label': 'Precipitation in the last 72 h',
        'status': flag(precip72 is not None, (precip72 or 0) >= PRECIP_72H_IN),
        'detail': (f'{precip72:.2f} in' + (f' ({precip24:.2f} in in 24 h)' if precip24 is not None else '') + precip_tag)
                  if precip72 is not None else None,
    }]

    temp = primary['temp_f'] if primary else None
    items.append({
        'key': 'temp',
        'label': 'Below freezing',
        'status': flag(temp is not None, (temp or 99) <= 32),
        'detail': f'{temp:.0f}°F at {primary["label"]}' if temp is not None else None,
    })

    rh = primary['rh'] if primary else None
    items.append({
        'key': 'humidity',
        'label': 'High humidity',
        'status': flag(rh is not None, (rh or 0) >= HUMID_RH),
        'detail': f'{rh:.0f}% RH' if rh is not None else None,
    })

    spread = None
    if primary and primary['temp_f'] is not None and primary['dewpoint_f'] is not None:
        spread = primary['temp_f'] - primary['dewpoint_f']
    items.append({
        'key': 'visibility',
        'label': 'Possible low visibility (fog/cloud)',
        'status': flag(spread is not None, (spread if spread is not None else 99) <= FOG_SPREAD_F),
        'detail': f'temp and dew point {spread:.1f}°F apart' if spread is not None else None,
    })
    return items


def known_stations():
    """Where each station is and when it last reported, from the last file written (and SNOTEL locations from normals.json),
    so a station whose source is down can stay on the map without any old readings."""
    out = {}
    for path, key in ((OUT_FILE.with_name('normals.json'), 'triplet'), (OUT_FILE, 'id')):   # the last live file wins
        try:
            for a in json.loads(path.read_text(encoding='utf-8'))['areas']:
                out.update({s[key]: s for s in a.get('stations', [a])})
        except (OSError, ValueError, KeyError):
            pass
    return out


def offline_station(cfg, last):
    """A station with no data this run: location and last report time only, every reading empty."""
    seen = last.get('obs_time')
    since = parse_iso(seen).astimezone(ZoneInfo('America/Los_Angeles')) if seen else None
    reason = (f'Data not updated since {since:%b} {since.day}, {since.hour % 12 or 12}:{since:%M %p %Z}'
              if since else 'Data not currently updating')
    empty = ('temp_f temp_hi_24h_f temp_lo_24h_f temp_trend_f_per_h rh dewpoint_f wind_mph gust_mph wind_dir_deg wetbulb_f snow_depth_in swe_in precip_6h_in '
             'precip_24h_in precip_72h_in swe_change_1h_in swe_change_6h_in swe_change_24h_in depth_change_24h_in depth_change_72h_in '
             'swe_change_72h_in snow_5d_in swe_hourly_in precip_hourly_in').split()
    return {'id': cfg['id'], 'label': cfg.get('label') or cfg['id'], 'network': cfg['network'], 'primary': bool(cfg.get('primary')),
            'lat': last['lat'], 'lon': last['lon'], 'elev_ft': None if last.get('elev_ft') is None else round(last['elev_ft']),
            'obs_time': seen, 'offline': True, **dict.fromkeys(empty), 'trust': {'ok': False, 'reasons': [reason]}}


# --- main -----------------------------------------------------------------

def main():
    areas = yaml.safe_load(AREAS_FILE.read_text(encoding='utf-8'))['areas']

    nwac_ids = sorted({s['id'] for a in areas for s in a['stations'] if s['network'] in ('NWAC', 'RAWS')})   # both come from Synoptic
    snotel_ids = sorted({s['id'] for a in areas for s in a['stations'] if s['network'] == 'SNOTEL'})

    raw = {}
    errors = []
    for name, ids, fetch in (('Synoptic', nwac_ids, fetch_synoptic), ('AWDB', snotel_ids, fetch_awdb)):
        try:
            raw.update(fetch(ids))
        except Exception as exc:  # keep going so one outage doesn't blank the map
            errors.append(f'{name}: {exc}')
            print(f'WARNING: {name} fetch failed: {exc}', file=sys.stderr)

    if not raw:
        print('No data from any source; leaving existing JSON untouched.', file=sys.stderr)
        sys.exit(1)

    known = known_stations()
    summarized = {}
    for area in areas:
        stations = []
        for cfg in area['stations']:
            if cfg['id'] in raw:
                stations.append(summarize(cfg, raw[cfg['id']]))
            else:
                print(f'WARNING: no data returned for {cfg["id"]}', file=sys.stderr)
                if cfg['id'] in known:
                    stations.append(offline_station(cfg, known[cfg['id']]))
        summarized[area['id']] = stations
    reject_unsupported_rises([s for st in summarized.values() for s in st if not s.get('offline')])

    out_areas = []
    for area in areas:
        stations = summarized[area['id']]
        if not stations:
            continue
        live = [s for s in stations if not s.get('offline')]
        apply_trust_flags(live)
        stations.sort(key=lambda s: s['elev_ft'] or 0, reverse=True)
        out_areas.append({
            'id': area['id'],
            'name': area['name'],
            'basin': area.get('basin'),
            'basins': area.get('basins') or [area.get('basin')],
            'page': area.get('page'),
            'note': area.get('note'),
            'webcams': area.get('webcams', []),
            'lat': round(sum(s['lat'] for s in stations) / len(stations), 5),
            'lon': round(sum(s['lon'] for s in stations) / len(stations), 5),
            'stations': stations,
            'checklist': build_checklist(live),
        })

    east_flow = None
    try:
        east_flow = fetch_east_flow()
        if east_flow is None:
            errors.append('East flow: no NGC81/KEAT pressure pair')
    except Exception as exc:  # the map still works without the flag
        errors.append(f'East flow: {exc}')
        print(f'WARNING: east-flow fetch failed: {exc}', file=sys.stderr)

    payload = {
        'generated_utc': now.strftime('%Y-%m-%dT%H:%M:%SZ'),
        'east_flow': east_flow,
        # swe_hourly_in / precip_hourly_in on each station: one value per hour, oldest first, the last one ending at hourly_end_utc
        'hourly_end_utc': hourly_grid()[-1].strftime('%Y-%m-%dT%H:%M:%SZ'),
        'hourly_step_h': 1,
        'sources': {'NWAC': 'Synoptic Data API', 'RAWS': 'Synoptic Data API', 'SNOTEL': 'NRCS AWDB'},
        'errors': errors,
        'areas': out_areas,
    }
    OUT_FILE.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(payload, indent=1)
    # json.dumps(indent=1) puts every array element on its own line; keep the numeric hourly series on one line each
    text = re.sub(r'\[\s*((?:-?\d+(?:\.\d+)?|null)(?:,\s*(?:-?\d+(?:\.\d+)?|null))+)\s*\]',
                  lambda m: '[' + re.sub(r'\s+', '', m.group(1)) + ']', text)
    OUT_FILE.write_text(text, encoding='utf-8')
    n_st = sum(len(a['stations']) for a in out_areas)
    print(f'Wrote {OUT_FILE.relative_to(REPO)}: {len(out_areas)} areas, {n_st} stations.')


if __name__ == '__main__':
    main()
