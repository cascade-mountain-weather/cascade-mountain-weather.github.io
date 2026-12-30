// Model comparison heat table. Reads assets/data/meteograms.json (the home-page point forecast, written by
// scripts/meteograms.py): models.{nbm,hrrr,rrfs,hrdps}.{cycle_utc, time_utc[], sites.{name}.{temp_f, rh, wind_mph, precip_in,
// and optionally dewpoint_f, wind_dir, gust_mph}}, hourly. Without dewpoint_f the dew point is computed from temperature and RH.
// UW WRF wind and gusts come from assets/data/uw_wind.json (scripts/uw_wind_maps.py), added here as models.uw_wrf; it has no other fields.
// The palettes are approximations of the National Weather Service graphical forecast colors, not the
// exact NWS tables; edit the stops below to tune them.
(function () {
    'use strict';
    const root = document.getElementById('mt');
    if (!root) return;

    // ---- palettes: [value, color] stops, blended linearly between stops ----
    const PAL = {
        // temperature and dew point cover a Cascades winter; anything past either end keeps the end color
        t: [[0, '#5b1a8a'], [7, '#8a3fc0'], [13, '#4a4fd6'], [20, '#3b7cf0'], [26, '#4fb3f2'], [32, '#b9e6fa'], [36, '#7fd6a0'],
            [41, '#4fbf4a'], [46, '#c9e04a'], [50, '#f6d83a'], [55, '#f7a531']],
        td: [[-10, '#7b4a1e'], [5, '#b88a4a'], [15, '#e6d29a'], [22, '#bfe0a0'], [28, '#7cc77c'], [32, '#3fae7a'], [36, '#25a0a8'], [40, '#2a7fd0'], [45, '#4b4fc4']],
        rh: [[0, '#8c5a2b'], [20, '#c8a063'], [40, '#e8dca0'], [60, '#a8d89a'], [80, '#4fb87a'], [100, '#1f8f6a']],
        wind: [[0, '#ffffff'], [4, '#d6eefa'], [8, '#9ad3f2'], [12, '#5fb4ea'], [16, '#4fc58a'], [20, '#a6d94a'], [24, '#f0d83a'],
            [27, '#f59a2e'], [30, '#e8402a']],
        gust: [[0, '#ffffff'], [6, '#d6eefa'], [12, '#9ad3f2'], [18, '#5fb4ea'], [24, '#4fc58a'], [30, '#a6d94a'], [36, '#f0d83a'],
            [42, '#f59a2e'], [50, '#e8402a'], [60, '#9b2fc4']],
        pcp: [[0, '#ffffff'], [0.01, '#c7f0c7'], [0.05, '#8be08b'], [0.1, '#3fc03f'], [0.25, '#2f9fd8'], [0.5, '#1e5fd0'],
            [0.75, '#5a3fc8'], [1, '#9b2fc4']],
    };
    const hex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
    function color(stops, v) {
        if (v <= stops[0][0]) return hex(stops[0][1]);
        for (let i = 1; i < stops.length; i++) {
            if (v <= stops[i][0]) {
                const [v0, c0] = stops[i - 1], [v1, c1] = stops[i], f = (v - v0) / (v1 - v0), a = hex(c0), b = hex(c1);
                return a.map((x, k) => Math.round(x + (b[k] - x) * f));
            }
        }
        return hex(stops[stops.length - 1][1]);
    }
    const css = c => `rgb(${c[0]},${c[1]},${c[2]})`;
    const ink = c => ((0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]) > 150 ? '#0f172a' : '#fff');
    const gradient = stops => { const lo = stops[0][0], hi = stops[stops.length - 1][0];
        return `linear-gradient(90deg, ${stops.map(([v, c]) => `${c} ${((v - lo) / (hi - lo) * 100).toFixed(1)}%`).join(', ')})`; };

    // ---- time formatting (Pacific first) ----
    const TZ = 'America/Los_Angeles';
    const fDay = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short', month: 'numeric', day: 'numeric' });
    const fKey = new Intl.DateTimeFormat('en-CA', { timeZone: TZ });
    const fHour = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', hourCycle: 'h23' });
    const fFull = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short', hour: 'numeric', timeZoneName: 'short' });
    const pacHour = d => { const h = +fHour.format(d); return h === 0 ? '12a' : h < 12 ? h + 'a' : h === 12 ? '12p' : (h - 12) + 'p'; };
    const dayName = d => fDay.format(d).replace(',', '');

    const store = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { /* ignore */ } return null; };
    const fixedSite = !!root.dataset.site;
    const state = { site: null, span: 48, step: 3, humid: 'rh', units: store('mg-units') === 'metric' ? 'metric' : 'us' };
    let data = null;
    const F2C = v => (v - 32) * 5 / 9, MPH2MS = 0.44704, IN2MM = 25.4;
    const SHORT = { nbm: 'NBM', hrrr: 'HRRR', rrfs: 'RRFS', hrdps: 'HRDPS', uw_wrf: 'UW WRF' };
    const UW_MAX_H = 36;     // an older UW run is left out
    const isWind = s => s.key === 'wind' || s.key === 'gust';

    // dew point (F) from temperature (F) and relative humidity (%) when the data file has no dew point (Magnus)
    function dewFrom(tF, rh) {
        if (tF == null || rh == null || rh <= 0) return null;
        const t = F2C(tF), g = Math.log(rh / 100) + 17.625 * t / (243.04 + t);
        return (243.04 * g / (17.625 - g)) * 9 / 5 + 32;
    }
    // one value per model per column: instantaneous fields sampled at the column time, precipitation summed over the step
    function series(m, siteName, key, cols, step) {
        const md = data.models[m], s = md.sites[siteName];
        if (!s) return null;
        const idx = new Map(md.time_utc.map((t, i) => [Date.parse(t), i]));
        return cols.map(c => {
            const i = idx.get(+c.d);
            if (key === 'precip_in') {
                let tot = 0;
                for (let k = 0; k < step; k++) { const j = idx.get(+c.d - k * 3600e3); if (j == null || s.precip_in[j] == null) return null; tot += s.precip_in[j]; }
                return tot;
            }
            if (key === 'dewpoint_f' && !s.dewpoint_f) return i == null ? null : dewFrom(s.temp_f[i], s.rh[i]);
            return i == null || !s[key] ? null : s[key][i];
        });
    }

    // Precipitation type is estimated, not a model output: the wet-bulb temperature (Stull 2011, from 2 m temperature and RH)
    // averaged over the hours in a column that had precipitation. At or below 0.25 C snow, above 1 C rain, between is mixed (tight: our air is moist, so the wet-bulb gain over the air temperature is small).
    const PTYPE = { snow: ['❄️', 'snow'], rain: ['🌧️', 'rain'], mix: ['🌧️❄️', 'rain/snow mix'] };
    function wetBulbC(tF, rh) {
        if (tF == null || rh == null) return null;
        const t = F2C(tF), r = Math.min(Math.max(rh, 5), 99);
        return t * Math.atan(0.151977 * Math.sqrt(r + 8.313659)) + Math.atan(t + r) - Math.atan(r - 1.676331)
            + 0.00391838 * Math.pow(r, 1.5) * Math.atan(0.023101 * r) - 4.686035;
    }
    function ptypes(m, siteName, cols, step) {
        const md = data.models[m], s = md.sites[siteName];
        if (!s || !s.temp_f || !s.rh) return [];
        const idx = new Map(md.time_utc.map((t, i) => [Date.parse(t), i]));
        return cols.map(c => {
            let sum = 0, n = 0;
            for (let k = 0; k < step; k++) {
                const j = idx.get(+c.d - k * 3600e3);
                if (j == null || !(s.precip_in[j] >= 0.003)) continue;
                const tw = wetBulbC(s.temp_f[j], s.rh[j]);
                if (tw != null) { sum += tw; n++; }
            }
            if (!n) return null;
            const tw = sum / n;
            return tw <= 0.25 ? 'snow' : tw > 1 ? 'rain' : 'mix';
        });
    }

    const SECTIONS = [
        { key: 'temp', field: 'temp_f', title: () => state.units === 'us' ? 'Temperature (°F)' : 'Temperature (°C)' },
        { key: 'dew', field: () => state.humid === 'td' ? 'dewpoint_f' : 'rh', title: () => state.humid === 'td' ? (state.units === 'us' ? 'Dew point (°F)' : 'Dew point (°C)') : 'Relative humidity (%)' },
        { key: 'wind', field: 'wind_mph', title: () => state.units === 'us' ? 'Wind speed (mph) and direction' : 'Wind speed (m/s) and direction' },
        { key: 'gust', field: 'gust_mph', title: () => (state.units === 'us' ? 'Wind gusts (mph' : 'Wind gusts (m/s') + `, highest in each ${state.step} hours)` },
        { key: 'pcp', field: 'precip_in', title: () => (state.units === 'us' ? 'Liquid precipitation (in' : 'Liquid precipitation (mm') + ' per ' + (state.step === 1 ? 'hour)' : state.step + ' hours)') },
    ];
    const palFor = s => ({ temp: PAL.t, dew: state.humid === 'td' ? PAL.td : PAL.rh, wind: PAL.wind, gust: PAL.gust, pcp: PAL.pcp })[s.key];
    // display value from the stored US value; colors always use the US value
    function show(s, v) {
        if (state.units === 'us') return s.key === 'pcp' ? v.toFixed(2) : Math.round(v);
        if (s.key === 'temp' || (s.key === 'dew' && state.humid === 'td')) return Math.round(F2C(v));
        if (isWind(s)) return (v * MPH2MS).toFixed(1);
        if (s.key === 'pcp') return (v * IN2MM).toFixed(1);
        return Math.round(v);
    }
    const unitOf = s => state.units === 'us' ? (s.key === 'temp' || (s.key === 'dew' && state.humid === 'td') ? '°F' : isWind(s) ? ' mph' : s.key === 'pcp' ? ' in' : '%')
        : (s.key === 'temp' || (s.key === 'dew' && state.humid === 'td') ? '°C' : isWind(s) ? ' m/s' : s.key === 'pcp' ? ' mm' : '%');

    function ctl(label, inner) { return `<div class="mt-group"><span class="mt-label">${label}</span>${inner}</div>`; }
    const chips = (name, opts, cur) => `<div class="mt-chips">${opts.map(([v, l]) => `<button type="button" class="mt-chip" data-${name}="${v}" aria-pressed="${String(cur) === String(v)}">${l}</button>`).join('')}</div>`;

    function render() {
        const all_ms = Object.keys(data.models), ms = all_ms.filter(m => m !== 'uw_wrf');
        const step = state.step, stepMs = step * 3600e3;
        // columns: every `step` hours on the UTC clock, from about now to the end of the chosen span
        const t0 = Date.now() - stepMs, t1 = Date.now() + state.span * 3600e3;
        const all = new Set();
        ms.forEach(m => data.models[m].time_utc.forEach(t => all.add(Date.parse(t))));
        const cols = [...all].filter(t => t >= t0 && t <= t1 && (t / 3600e3) % step === 0).sort((a, b) => a - b).map(t => ({ d: new Date(t) }));
        const siteName = state.site;

        const days = [];
        cols.forEach(c => { const k = fKey.format(c.d); const last = days[days.length - 1];
            if (last && last.k === k) last.n++; else days.push({ k, n: 1, label: dayName(c.d) }); });
        const isMid = c => +fHour.format(c.d) === 0;
        const winHours = cols.length * step;
        const head = total => `<tr><th class="mt-name"></th>${days.map(d => `<th class="mt-day" colspan="${d.n}">${d.label}</th>`).join('')}${total ? `<th class="mt-day mt-total-h" rowspan="2" title="Sum over every column shown (${winHours} hours)">Total<small>${winHours} h</small></th>` : ''}</tr>
            <tr><th class="mt-name"></th>${cols.map(c => `<th class="mt-hour${isMid(c) ? ' mt-midnight' : ''}" title="${fFull.format(c.d)}">${pacHour(c.d)}</th>`).join('')}</tr>`;

        let body = '';
        SECTIONS.forEach(s => {
            const field = typeof s.field === 'function' ? s.field() : s.field;
            const rows = s.key === 'gust' ? all_ms.filter(m => (data.models[m].sites[state.site] || {}).gust_mph) : s.key === 'wind' ? all_ms : ms;
            if (!rows.length) return;
            const stops = palFor(s);
            const lo = stops[0][0], hi = stops[stops.length - 1][0];
            const legend = `<span class="mt-legend"><span>${lo}</span><span class="mt-legend-bar" style="background:${gradient(stops)}"></span><span>${hi}${stops === PAL.rh ? '' : '+'}</span><span>${s.key === 'temp' || (s.key === 'dew' && state.humid === 'td') ? '\u00b0F' : isWind(s) ? 'mph' : s.key === 'pcp' ? 'in per 3 h' : '%'} scale</span></span>`;
            body += `<tr class="mt-section"><th class="mt-sec" colspan="${cols.length + 1}"><div class="mt-sec-in">${s.title()}${legend}</div></th></tr>${head(s.key === 'pcp')}`;
            rows.forEach(m => {
                const vals = series(m, siteName, field, cols, step) || [];
                const dirs = s.key === 'wind' ? (series(m, siteName, 'wind_dir', cols, step) || []) : [];
                const gusts = s.key === 'wind' ? (series(m, siteName, 'gust_mph', cols, step) || []) : [];
                const types = s.key === 'pcp' ? ptypes(m, siteName, cols, step) : [];
                body += `<tr><th class="mt-name" title="${data.models[m].label}">${SHORT[m] || m}<small>${data.models[m].cycle_utc ? data.models[m].cycle_utc.slice(11, 13) + 'Z run' : ''}</small></th>`;
                cols.forEach((c, i) => {
                    const v = vals[i], mid = isMid(c) ? ' mt-midnight' : '';
                    if (v == null) { body += `<td class="mt-cell mt-null${mid}">–</td>`; return; }
                    const col = color(stops, s.key === 'pcp' ? v / step * 3 : v);   // palette is per 3 hours; scale other steps to it
                    let txt = show(s, v);
                    if (s.key === 'pcp' && v < 0.005) txt = '';
                    if (s.key === 'wind' && dirs[i] != null) txt += `<span class="mt-arrow" style="transform:rotate(${(dirs[i] + 180) % 360}deg)">↑</span>`;
                    const pt = s.key === 'pcp' && v >= 0.005 && types[i] ? PTYPE[types[i]] : null;
                    if (pt) txt += `<span class="mt-ptype">${pt[0]}</span>`;
                    const tip = `${SHORT[m] || m}, ${fFull.format(c.d)}: ${show(s, v)}${unitOf(s)}${s.key === 'wind' && dirs[i] != null ? ' from ' + Math.round(dirs[i]) + '°' : ''}${pt ? ', likely ' + pt[1] : ''}`;
                    body += `<td class="mt-cell${isWind(s) ? ' mt-wind' : ''}${mid}" style="background:${css(col)};color:${ink(col)}" title="${tip}">${txt}</td>`;
                });
                if (s.key === 'pcp') {   // accumulation over the whole window: sum of the columns shown; * = the model does not cover all of them
                    const have = vals.filter(v => v != null), sum = have.reduce((a, b) => a + b, 0);
                    if (!have.length) body += '<td class="mt-cell mt-null mt-total">–</td>';
                    else {
                        const part = have.length < cols.length, txt = show(s, sum) + (part ? '*' : '');
                        const tip = `${SHORT[m] || m} total over ${winHours} hours: ${show(s, sum)}${unitOf(s)}` + (part ? ` (model data covers ${have.length} of ${cols.length} columns)` : '');
                        body += `<td class="mt-cell mt-total" title="${tip}">${txt}<small>${unitOf(s).trim()}</small></td>`;
                    }
                }
                body += '</tr>';
            });
        });

        const gen = new Date(data.generated_utc);
        const ageH = (Date.now() - gen) / 36e5;
        const old = ageH > 12 ? `<p class="cmw-old">This forecast is ${Math.round(ageH)} hours old. It normally updates every 6 hours, so newer model runs are missing.</p>` : '';
        root.innerHTML = `${fixedSite ? '' : `<label class="mt-area">Forecast for <select class="mt-select" id="mt-site">${data.sites.map(s => `<option value="${s.name}"${s.name === siteName ? ' selected' : ''}>${s.name}</option>`).join('')}</select></label>`}${old}<div class="mt-controls">
            ${ctl('Humidity', chips('humid', [['rh', 'Relative humidity'], ['td', 'Dew point']], state.humid))}
            ${ctl('Units', chips('units', [['us', '°F, mph, in'], ['metric', '°C, m/s, mm']], state.units))}
        </div>
        <div class="mt-scroll"><table class="mt-table">${body}</table></div>
        <p class="mt-note">Each row is one model: when the colors match, the models agree. Values come from the model grid cell nearest the ski area and are not adjusted for elevation. Precipitation is liquid water, and ❄️ or 🌧️ is our estimate of the type. Wind arrows point the way the wind is blowing. ${data.models.uw_wrf ? 'UW WRF wind and gusts are read from the colors on its maps, so they are good to about 3 mph. ' : ''}Pacific time, updated ${fFull.format(gen)}. Models: NOAA (NBM, HRRR, RRFS)${data.models.uw_wrf ? ', Environment Canada (HRDPS) and the University of Washington (UW WRF)' : ' and Environment Canada (HRDPS)'}.</p>`;
        if (!fixedSite) root.querySelector('#mt-site').addEventListener('change', e => { state.site = e.target.value; store('mg-site', state.site); render(); });
        const bind = (name, fn) => root.querySelectorAll(`[data-${name}]`).forEach(b => b.addEventListener('click', () => { fn(b.dataset[name]); render(); }));
        bind('humid', v => { state.humid = v; });
        bind('units', v => { state.units = v; store('mg-units', v); });
    }

    const hash = new URLSearchParams(location.hash.slice(1));
    const load = u => fetch(u, { cache: 'no-cache' }).then(r => { if (!r.ok) throw new Error(r.status); return r.json(); });
    // the table still shows when the UW file is missing
    Promise.all([load(root.dataset.src), root.dataset.uw ? load(root.dataset.uw).catch(() => null) : null])
        .then(([d, uw]) => {
            data = d;
            if (uw && Date.now() - Date.parse(uw.cycle_utc) < UW_MAX_H * 3600e3) data.models.uw_wrf = uw;
            const names = d.sites.map(s => s.name);
            // an area page pins the site (data-site) and shows no Area selector; the home page remembers the last pick
            state.site = [root.dataset.site, hash.get('site'), store('mg-site'), names[0]].find(n => n && names.includes(n));
            render();
        })
        .catch(() => { root.innerHTML = '<div class="mt-empty">The point forecast table is not available right now.</div>'; });
}());
