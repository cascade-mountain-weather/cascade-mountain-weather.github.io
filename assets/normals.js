// Homepage "season vs normal": bar chart plus a map. Pick a variable, timeframe and unit.
// Bars are drawn with plain DOM/CSS. The map uses Leaflet (loaded by the conditions-map include);
// without Leaflet only the bars show. Hovering (or focusing) a bar highlights its dot, and
// hovering a dot highlights its bar. Clicking either opens a popup with mini charts.
// Data: assets/data/normals.json, written daily by scripts/collect_normals.py.
// A missing value renders as an en dash with no bar, and a hollow grey dot.

(function () {
    'use strict';

    const root = document.getElementById('season-normals');
    if (!root) return;
    const grid = document.getElementById('normals-grid');
    const foot = document.getElementById('normals-foot');
    const varBox = document.getElementById('normals-var');   // three buttons, one per variable
    const noteEl = document.getElementById('normals-note');
    let current = 'swe';
    const tfSel = document.getElementById('normals-tf');
    const unitSel = document.getElementById('normals-unit');
    const mapWrap = document.getElementById('normals-mapwrap');
    const legendEl = document.getElementById('normals-legend');

    const DASH = '–';
    const esc = s => String(s).replace(/[&<>"']/g, c => (
        { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    const TIMEFRAMES = [
        { key: '7', label: 'Last 7 days' },
        { key: '30', label: 'Last 30 days' },
        { key: 'wy', label: 'Water year' },
    ];

    // units: first entry is the default for that variable.
    const VARS = {
        precip: { label: 'Precipitation', button: 'Precipitation', units: [['pct', '% of normal'], ['in', 'Inches'], ['cm', 'Centimeters']] },
        swe: { label: 'Snow water equivalent (SWE)', button: 'SWE', units: [['pct', '% of normal'], ['in', 'Inches'], ['cm', 'Centimeters']] },
        temp: { label: 'Temperature', button: 'Temperature', units: [['f', '°F vs normal'], ['c', '°C vs normal']] },
    };

    const PCT_CAP = 200;      // percent axis runs 0-200%, with the 100% marker centered
    // Temperature bars and colors saturate at +/-9 F or +/-5 C (whichever unit is selected)
    const TEMP_CAP = { f: 9, c: 5 };
    const IN_TO_CM = 2.54;
    // Choosing centimeters or °C makes metric stick: it is applied when switching variables and in the popup charts.
    let metric = false;

    // The bars, the map dots and the legend share one scale, which follows the selected unit (scaleFor).
    // Compared with normal (percent, temperature): red to blue with a grey midpoint at normal. Dry and warm are red; wet and cold are blue.
    // Amounts (inches, centimeters): light to dark blue from zero up, or red to blue around zero when some stations lost snow.
    const SCALE = ['#b2182b', '#e5694d', '#f2b79a', '#cfd6dd', '#9ec8e2', '#4a90c4', '#2166ac'];
    const AMOUNT = ['#c6dff0', '#8fbfe0', '#4a90c4', '#2166ac', '#123a6b'];
    const hex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
    // f runs 0 to 1 along the list of colors
    function ramp(stops, f) {
        const x = Math.max(0, Math.min(1, f)) * (stops.length - 1);
        const i = Math.min(stops.length - 2, Math.floor(x));
        const a = hex(stops[i]), b = hex(stops[i + 1]), t = x - i;
        return 'rgb(' + a.map((v, k) => Math.round(v + (b[k] - v) * t)).join(',') + ')';
    }

    const niceUp = v => { const p = Math.pow(10, Math.floor(Math.log10(v))); return [1, 2, 3, 4, 5, 6, 8, 10].find(n => n * p >= v - 1e-9) * p; };

    // { title, stops, labels, color(cell) } for the current selection
    let scale = null;
    function scaleFor(variable, tf, unit, areas) {
        if (variable === 'temp') {
            const t = unit === 'c' ? '5°C' : '9°F';
            return { title: 'Difference from normal', stops: SCALE.slice().reverse(), labels: [`Colder (−${t})`, 'Normal', `Warmer (+${t})`], color: c => ramp(SCALE, (c.s + 1) / 2) };
        }
        if (unit === 'pct') {
            return { title: 'Percent of normal', stops: SCALE, labels: ['0% (dry)', '100%', '200% (wet)'], color: c => (c.s === null ? null : ramp(SCALE, (c.s + 1) / 2)) };
        }
        const vals = areas.map(a => cell(variable, tf, unit, a)).filter(Boolean).map(c => c.value);
        const top = niceUp(Math.max(unit === 'cm' ? 2 : 1, ...vals.map(Math.abs)));
        const change = variable === 'swe' && tf !== 'wy';
        const show = v => `${+v.toFixed(1)} ${unit}`;
        const title = `${variable === 'precip' ? 'Precipitation' : change ? 'Change in SWE' : 'SWE'} (${unit === 'cm' ? 'centimeters' : 'inches'})`;
        return vals.some(v => v <= -0.05)
            ? { title, stops: SCALE, labels: [`−${show(top)}`, '0', `+${show(top)}`], color: c => ramp(SCALE, (c.value / top + 1) / 2) }
            : { title, stops: AMOUNT, labels: [show(0), show(top / 2), show(top)], color: c => ramp(AMOUNT, c.value / top) };
    }

    function nameCell(a) {
        return `<span class="nbar-name">${esc(a.station)}${a.resort ? `<small>${esc(a.resort)}</small>` : ''}</span>`;
    }

    function rowOpen(a, extra) {
        return `<li class="nbar" tabindex="0" data-id="${esc(a.id)}"${extra || ''}>`;
    }

    function emptyRow(a) {
        return `${rowOpen(a)}${nameCell(a)}<span class="nbar-track"></span><span class="nbar-val">${DASH}</span></li>`;
    }

    // One row's data: { value, normal, label, title, s } or null when missing.
    // s is how far from normal it is, -1 to 1 (null = no normal to compare with).
    function cell(variable, tf, unit, a) {
        const m = a.metrics[variable][tf];
        if (m === null || m === undefined) return null;
        if (variable === 'temp') {
            const v = unit === 'c' ? m * 5 / 9 : m;
            return { value: v, s: -v / TEMP_CAP[unit === 'c' ? 'c' : 'f'], label: `${v > 0 ? '+' : ''}${v.toFixed(1)}°` };
        }
        const s = m.pct === null ? null : (Math.min(m.pct, PCT_CAP) - 100) / 100;
        if (unit === 'pct') {
            if (m.pct === null) return null;
            const k = metric ? IN_TO_CM : 1, lu = metric ? 'cm' : 'in';
            return { value: m.pct, s, label: `${m.pct}%`, title: m.normal === null ? '' : `${(m.obs * k).toFixed(1)} ${lu} vs ${(m.normal * k).toFixed(1)} ${lu} normal` };
        }
        const sign = variable === 'swe' && tf !== 'wy' && m.obs > 0 ? '+' : '';
        const k = unit === 'cm' ? IN_TO_CM : 1, lu = unit === 'cm' ? 'cm' : 'in';
        return { value: m.obs * k, normal: m.normal === null ? null : m.normal * k, s, label: `${sign}${(m.obs * k).toFixed(1)} ${lu}`,
            title: m.normal === null ? '' : `Normal: ${(m.normal * k).toFixed(1)} ${lu}` };
    }

    const fillStyle = c => { const color = scale.color(c); return color ? `background:${color};` : ''; };

    function renderRows(variable, tf, unit, areas) {
        const cells = areas.map(a => [a, cell(variable, tf, unit, a)]);
        if (!cells.some(c => c[1])) return null;

        if (variable === 'temp') {
            return cells.map(([a, c]) => {
                if (!c) return emptyRow(a);
                const cap = TEMP_CAP[unit === 'c' ? 'c' : 'f'];
                const half = Math.min(Math.abs(c.value), cap) / cap * 50;
                const warm = c.value >= 0;
                const pos = warm ? `left:50%;width:${half}%` : `left:${50 - half}%;width:${half}%`;
                return `${rowOpen(a)}${nameCell(a)}
                    <span class="nbar-track nbar-track--mid"><span class="nbar-fill" style="${pos};${fillStyle(c)}"></span></span>
                    <span class="nbar-val">${c.label}</span></li>`;
            }).join('');
        }

        if (unit === 'pct') {
            return cells.map(([a, c]) => {
                if (!c) return emptyRow(a);
                const width = Math.min(c.value, PCT_CAP) / PCT_CAP * 100;
                return `${rowOpen(a, ` title="${esc(c.title)}"`)}${nameCell(a)}
                    <span class="nbar-track nbar-track--mid"><span class="nbar-fill" style="left:0;width:${width}%;${fillStyle(c)}"></span></span>
                    <span class="nbar-val">${c.label}</span></li>`;
            }).join('');
        }

        // Inches: bar from zero to the observed value, tick at the normal. The axis fits the
        // data, so it can include negative values (SWE change during melt).
        const vals = cells.filter(c => c[1]).flatMap(([, c]) => [c.value, c.normal === null || c.normal === undefined ? 0 : c.normal]);
        const lo = Math.min(0, ...vals);
        const hi = Math.max(0.5, ...vals);
        const pos = v => (v - lo) / (hi - lo) * 100;
        return cells.map(([a, c]) => {
            if (!c) return emptyRow(a);
            const x0 = pos(Math.min(0, c.value)), x1 = pos(Math.max(0, c.value));
            const tick = c.normal === null || c.normal === undefined ? ''
                : `<span class="nbar-tick" style="left:${pos(c.normal)}%"></span>`;
            return `${rowOpen(a, ` title="${esc(c.title)}"`)}${nameCell(a)}
                <span class="nbar-track"><span class="nbar-fill" style="left:${x0}%;width:${x1 - x0}%;${fillStyle(c)}"></span>${tick}</span>
                <span class="nbar-val">${c.label}</span></li>`;
        }).join('');
    }

    function caption(variable, tf, unit) {
        if (variable === 'temp') {
            return `Average temperature over the window minus the station’s 1991–2020 average for the same days. The center line is normal; bars and colors top out at ±${unit === 'c' ? '5°C' : '9°F'}.`;
        }
        if (variable === 'precip') {
            return unit === 'pct'
                ? 'Precipitation over the window as a percent of the NRCS median for the same days. The line marks 100% (normal).'
                : `Precipitation over the window, in ${unit === 'cm' ? 'centimeters' : 'inches'}. The dark tick marks the NRCS median for the same days.`;
        }
        if (tf === 'wy') {
            return unit === 'pct'
                ? 'Snow water equivalent today as a percent of the NRCS median for today. The line marks 100% (normal).'
                : `Snow water equivalent today, in ${unit === 'cm' ? 'centimeters' : 'inches'}. The dark tick marks the NRCS median for today.`;
        }
        return unit === 'pct'
            ? 'Change in SWE over the window as a percent of the median change. Blank when the normal change is near zero or negative (melt season).'
            : `Change in SWE over the window, in ${unit === 'cm' ? 'centimeters' : 'inches'} (negative is melt). The dark tick marks the median change.`;
    }

    function fillUnits() {
        const prev = unitSel.value;
        const units = VARS[current].units;
        unitSel.innerHTML = units.map(([k, label]) => `<option value="${k}">${esc(label)}</option>`).join('');
        if (units.some(u => u[0] === prev)) unitSel.value = prev;
        else if (metric) { const m = units.find(u => u[0] === 'cm' || u[0] === 'c'); if (m) unitSel.value = m[0]; }
    }

    // Percent is not a unit of length, so it leaves the preference alone.
    function noteMetric() {
        const u = unitSel.value;
        if (u === 'cm' || u === 'c') metric = true;
        else if (u === 'in' || u === 'f') metric = false;
    }

    // ---- map -------------------------------------------------------------------------------

    let map = null;
    const markers = {};          // area id -> Leaflet circle marker
    let hotId = null;

    // Bigger dots for a finger than for a mouse pointer
    const COARSE = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
    const BASE = { radius: COARSE ? 11 : 9, weight: 1.5, color: '#334155', fillOpacity: 0.95 };
    const HOT = { radius: COARSE ? 15 : 13, weight: 3, color: '#0f172a' };

    function initMap(areas) {
        const pts = areas.filter(a => typeof a.lat === 'number' && typeof a.lon === 'number');
        if (!window.L || !pts.length || !document.getElementById('normals-map')) return;
        mapWrap.hidden = false;
        map = L.map('normals-map', {
            scrollWheelZoom: false,
            dragging: true,   // one finger moves the map on phones too (the map is short, so the page still scrolls around it)
            maxZoom: 12,
        }).setView([47.5, -121.6], 7);
        L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}', {
            attribution: 'Tiles &copy; Esri',
            maxZoom: 12,
        }).addTo(map);
        pts.forEach(a => {
            const m = L.circleMarker([a.lat, a.lon], Object.assign({ fillColor: '#e2e8f0' }, BASE)).addTo(map);
            m.on('mouseover', () => hot(a.id));
            m.on('mouseout', unhot);
            m.on('click', () => { hot(a.id); openDetail(a.id); });  // a tap also highlights the bar
            markers[a.id] = m;
        });
        map.fitBounds(L.latLngBounds(pts.map(a => [a.lat, a.lon])).pad(0.12));
        map.on('popupclose', e => { if (e.popup === popup) { popup = null; popupId = null; } });
    }

    function legend() {
        legendEl.innerHTML = `<div class="normals-legend-title">${esc(scale.title)}</div>
            <div class="normals-legend-bar" style="background:linear-gradient(to right,${scale.stops.join(',')})"></div>
            <div class="normals-legend-labels">${scale.labels.map(l => `<span>${esc(l)}</span>`).join('')}</div>`;
    }

    function updateMap(variable, tf, unit, areas) {
        if (!map) return;
        legend();
        areas.forEach(a => {
            const m = markers[a.id];
            if (!m) return;
            const c = cell(variable, tf, unit, a);
            const color = c && scale.color(c);
            m.setStyle(color ? { fillColor: color, fillOpacity: 0.95, dashArray: null }
                             : { fillColor: '#f8fafc', fillOpacity: 0.55, dashArray: '3 3' });
            const text = c ? c.label : 'no data';
            m.unbindTooltip();
            m.bindTooltip(`<strong>${esc(a.station)}</strong>${a.resort ? `<br>${esc(a.resort)}` : ''}<br>${esc(text)}`,
                { direction: 'top', offset: [0, -8] });
        });
    }

    function hot(id) {
        if (hotId === id) return;
        unhot();
        hotId = id;
        const row = grid.querySelector(`.nbar[data-id="${CSS.escape(id)}"]`);
        if (row) row.classList.add('is-hot');
        const m = markers[id];
        if (m) { m.setStyle(HOT); m.bringToFront(); m.openTooltip(); }
    }

    function unhot() {
        if (hotId === null) return;
        const row = grid.querySelector(`.nbar[data-id="${CSS.escape(hotId)}"]`);
        if (row) row.classList.remove('is-hot');
        const m = markers[hotId];
        if (m) { m.setStyle(BASE); m.closeTooltip(); }
        hotId = null;
    }

    grid.addEventListener('mouseover', e => { const li = e.target.closest('.nbar'); if (li) hot(li.dataset.id); });
    grid.addEventListener('mouseleave', unhot);
    grid.addEventListener('focusin', e => { const li = e.target.closest('.nbar'); if (li) hot(li.dataset.id); });
    grid.addEventListener('focusout', unhot);
    grid.addEventListener('click', e => {
        const li = e.target.closest('.nbar');
        if (!li || !markers[li.dataset.id]) return;
        openDetail(li.dataset.id);
    });

    // ---- mini charts (in the popup that opens when a dot or bar is clicked) ------------------
    // Drawn as plain SVG. They follow the Timeframe selector: precipitation accumulated over the
    // window, the SWE level, and the daily temperature against its normal range.

    const DAY = 86400000;
    const parseDay = s => Date.parse(s + 'T00:00:00Z');
    const fmtDay = ms => new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    const byId = {};
    let popupId = null;

    // Indexes into the station's daily series for the selected timeframe, plus the day (ms) of each.
    function windowOf(a, tf) {
        const s = a.series;
        if (!s || !s.precip_obs.length) return null;
        const n = s.precip_obs.length, t0 = parseDay(s.start), endMs = t0 + (n - 1) * DAY;
        const startMs = tf === 'wy' ? parseDay(data.water_year_start) : endMs - (Number(tf) - 1) * DAY;
        const idx = [];
        for (let i = Math.max(0, Math.round((startMs - t0) / DAY)); i < n; i++) idx.push(i);
        return idx.length ? { idx, days: idx.map(i => t0 + i * DAY) } : null;
    }

    const CW = 300, CH = 92, PL = 32, PR = 6, PT = 8, PB = 16;

    // lines: [{vals, color, dash}]; band: {lo, hi} shaded between two series; ref: {v} a faint
    // reference line (freezing). A null value is a gap.
    function chartSvg({ days, lines, band, ref, yMin, yMax, fmt, label }) {
        const n = days.length, pw = CW - PL - PR, ph = CH - PT - PB;
        const y = v => PT + (yMax - v) / (yMax - yMin) * ph;
        const x = i => PL + (n === 1 ? 0.5 : i / (n - 1)) * pw;
        const pt = (i, v) => `${x(i).toFixed(1)} ${y(v).toFixed(1)}`;
        let g = [yMin, (yMin + yMax) / 2, yMax].map(t => `<line x1="${PL}" x2="${CW - PR}" y1="${y(t).toFixed(1)}" y2="${y(t).toFixed(1)}" class="np-grid"/>` +
            `<text x="${PL - 4}" y="${(y(t) + 3).toFixed(1)}" text-anchor="end" class="np-axis">${esc(fmt(t))}</text>`).join('');
        if (band) {
            let top = [], bottom = [];
            const flush = () => {
                if (top.length > 1) g += `<path d="M${top.join('L')}L${bottom.reverse().join('L')}Z" class="np-band"/>`;
                top = []; bottom = [];
            };
            band.hi.forEach((hi, i) => {
                const lo = band.lo[i];
                if (hi === null || lo === null) { flush(); return; }
                top.push(pt(i, hi)); bottom.push(pt(i, lo));
            });
            flush();
        }
        if (ref && ref.v > yMin && ref.v < yMax) g += `<line x1="${PL}" x2="${CW - PR}" y1="${y(ref.v).toFixed(1)}" y2="${y(ref.v).toFixed(1)}" class="np-freeze"/>`;
        (lines || []).forEach(l => {
            let d = '', pen = false, pts = 0;
            l.vals.forEach((v, i) => {
                if (v === null) { pen = false; return; }
                d += `${pen ? 'L' : 'M'}${pt(i, v)}`; pen = true; pts++;
            });
            if (pts > 1) g += `<path d="${d}" fill="none" stroke="${l.color}" stroke-width="${l.dash ? 1.4 : 2}"${l.dash ? ' stroke-dasharray="4 3"' : ''} stroke-linejoin="round"/>`;
            else if (pts === 1) { const i = l.vals.findIndex(v => v !== null); g += `<circle cx="${x(i).toFixed(1)}" cy="${y(l.vals[i]).toFixed(1)}" r="2.5" fill="${l.color}"/>`; }
        });
        g += `<text x="${PL}" y="${CH - 3}" class="np-axis">${esc(fmtDay(days[0]))}</text>` +
            (n > 1 ? `<text x="${CW - PR}" y="${CH - 3}" text-anchor="end" class="np-axis">${esc(fmtDay(days[n - 1]))}</text>` : '');
        return `<svg viewBox="0 0 ${CW} ${CH}" role="img" aria-label="${esc(label)}">${g}</svg>`;
    }

    const OBS = '#2a5298', MED = '#64748b';
    const num = (v, nd) => v === null || v === undefined ? DASH : v.toFixed(nd === undefined ? 1 : nd);
    const lastOf = arr => { for (let i = arr.length - 1; i >= 0; i--) if (arr[i] !== null && arr[i] !== undefined) return arr[i]; return null; };
    const panel = (title, svg, cap) => `<div class="np-chart"><div class="np-title">${esc(title)}</div>${svg}<div class="np-cap">${cap}</div></div>`;

    function detailHtml(a) {
        const tf = tfSel.value, tfLabel = TIMEFRAMES.find(t => t.key === tf).label.toLowerCase();
        const head = `<div class="normals-pop"><h4>${esc(a.station)}</h4><div class="np-sub">${a.resort ? esc(a.resort) + ' · ' : ''}${a.elev_ft ? a.elev_ft.toLocaleString() + ' ft · ' : ''}${esc(tfLabel)}</div>`;
        const w = windowOf(a, tf);
        if (!w) return head + '<p class="np-cap">No daily data yet.</p></div>';
        const s = a.series, pick = k => w.idx.map(i => s[k][i]);
        const cum = vals => { let t = 0; return vals.map(v => (t += (v === null ? 0 : v))); };

        const k = metric ? IN_TO_CM : 1, lu = metric ? 'cm' : 'in';
        const inUnit = arr => arr.map(v => (v === null ? null : v * k));

        // precipitation: accumulated over the window
        const pObs = inUnit(cum(pick('precip_obs'))), pMed = inUnit(cum(pick('precip_med')));
        const pMax = Math.max(0.5 * k, ...pObs, ...pMed) * 1.1;
        const precip = panel(`Precipitation, accumulated (${lu})`,
            chartSvg({ days: w.days, lines: [{ vals: pMed, color: MED, dash: true }, { vals: pObs, color: OBS }], yMin: 0, yMax: pMax, fmt: v => v.toFixed(1), label: 'Accumulated precipitation, observed and median' }),
            `Observed ${num(pObs[pObs.length - 1])} ${lu} · median ${num(pMed[pMed.length - 1])} ${lu}`);

        // SWE: the level (not accumulated)
        const sRawObs = pick('swe_obs'), sRawMed = pick('swe_med');
        const noSnow = Math.max(0, ...sRawObs.concat(sRawMed).filter(v => v !== null)) < 0.05;   // in inches
        const sObs = inUnit(sRawObs), sMed = inUnit(sRawMed);
        const sMax = Math.max(0.5 * k, ...sObs.concat(sMed).filter(v => v !== null)) * 1.1;
        const swe = panel(`Snow water equivalent (${lu})`,
            noSnow ? '<p class="np-empty">No snow on the ground yet, observed or normal.</p>'
                : chartSvg({ days: w.days, lines: [{ vals: sMed, color: MED, dash: true }, { vals: sObs, color: OBS }], yMin: 0, yMax: sMax, fmt: v => v.toFixed(1), label: 'Snow water equivalent, observed and median' }),
            `Latest ${num(lastOf(sObs))} ${lu} · median ${num(lastOf(sMed))} ${lu}`);

        // temperature: the actual daily mean against the 1991-2020 distribution for each day
        // (shaded = middle half of days, dashed = median)
        const c = metric, u = c ? 'C' : 'F';
        const conv = v => (v === null || v === undefined ? null : (c ? (v - 32) * 5 / 9 : v));
        const tAct = (s.temp_f ? pick('temp_f') : []).map(conv), tMed = (s.temp_p50 ? pick('temp_p50') : []).map(conv);
        const tLo = (s.temp_p25 ? pick('temp_p25') : []).map(conv), tHi = (s.temp_p75 ? pick('temp_p75') : []).map(conv);
        const tVals = tAct.concat(tLo, tHi).filter(v => v !== null);
        let temp;
        if (!tVals.length) {
            temp = panel(`Temperature (°${u}, daily mean)`, '<p class="np-empty">No temperature data.</p>', '');
        } else {
            const avg = arr => { const p = arr.filter(v => v !== null); return p.length ? p.reduce((q, r) => q + r, 0) / p.length : null; };
            const aAvg = avg(tAct), mAvg = avg(tMed);
            temp = panel(`Temperature (°${u}, daily mean)`,
                chartSvg({ days: w.days, band: { lo: tLo, hi: tHi }, lines: [{ vals: tMed, color: MED, dash: true }, { vals: tAct, color: OBS }],
                    ref: { v: c ? 0 : 32 }, yMin: Math.floor(Math.min(...tVals) - 1), yMax: Math.ceil(Math.max(...tVals) + 1),
                    fmt: v => Math.round(v) + '°', label: 'Daily temperature with the normal range' }),
                `${aAvg === null ? '' : `Average ${aAvg.toFixed(1)}°${u}`}${mAvg === null ? '' : ` · normal ${mAvg.toFixed(1)}°${u}`}. Shaded: middle half of 1991–2020 days.`);
        }

        return head + precip + swe + temp +
            '<div class="np-key"><span class="np-k np-k--obs"></span>Observed <span class="np-k np-k--med"></span>Median</div></div>';
    }

    // Wide screens: a popup on the map. Phones (stacked layout): a panel under the map, because three charts do
    // not fit in a popup on a short map. Both show the same content.
    const detailEl = document.getElementById('normals-detail');
    const CLOSE_BTN = '<button type="button" class="np-close" aria-label="Close details">&times;</button>';
    let detailId = null, popup = null;
    const isNarrow = () => window.matchMedia('(max-width: 900px)').matches;

    function closeDetail() {
        if (popup && map) map.closePopup(popup);
        popup = null; popupId = null; detailId = null;
        if (detailEl) { detailEl.hidden = true; detailEl.innerHTML = ''; }
    }

    function openDetail(id) {
        const a = byId[id], m = markers[id];
        if (!a || !m || !map) return;
        m.closeTooltip();
        if (isNarrow() && detailEl) {
            if (popup) { map.closePopup(popup); popup = null; popupId = null; }
            detailId = id;
            detailEl.innerHTML = CLOSE_BTN + detailHtml(a);
            detailEl.hidden = false;
            detailEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        } else {
            if (detailEl) { detailEl.hidden = true; detailEl.innerHTML = ''; detailId = null; }
            popupId = id;
            // maxHeight makes a popup taller than the map scroll inside itself instead of being cut off
            popup = L.popup({ maxWidth: 340, minWidth: 300, maxHeight: Math.max(180, map.getSize().y - 70), autoPanPadding: [12, 12], className: 'normals-popup' })
                .setLatLng(m.getLatLng()).setContent(detailHtml(a)).openOn(map);
        }
    }

    function refreshDetail() {
        if (detailId && detailEl && !detailEl.hidden) detailEl.innerHTML = CLOSE_BTN + detailHtml(byId[detailId]);
        if (popup && popupId) popup.setContent(detailHtml(byId[popupId]));
    }

    if (detailEl) detailEl.addEventListener('click', e => { if (e.target.closest('.np-close')) closeDetail(); });

    // ---- page ------------------------------------------------------------------------------

    let data = null;
    function show() {
        unhot();
        const variable = current, tf = tfSel.value, unit = unitSel.value;
        const tfLabel = TIMEFRAMES.find(t => t.key === tf).label;
        scale = scaleFor(variable, tf, unit, data.areas);
        const rows = renderRows(variable, tf, unit, data.areas);
        grid.innerHTML = `<h3>${esc(VARS[variable].label)}: ${esc(tfLabel.toLowerCase())}</h3>` +
            (rows ? `<ul class="nbars">${rows}</ul>`
                : '<p class="normals-empty">Not enough data for this selection yet. Early in the water year the normals are near zero; try a different timeframe.</p>');
        noteEl.textContent = caption(variable, tf, unit);
        varBox.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.var === variable)));
        updateMap(variable, tf, unit, data.areas);
        refreshDetail();
    }

    varBox.innerHTML = Object.entries(VARS).map(([k, v]) => `<button type="button" data-var="${k}" aria-pressed="${k === current}">${esc(v.button)}</button>`).join('');
    tfSel.innerHTML = TIMEFRAMES.map(t => `<option value="${t.key}">${esc(t.label)}</option>`).join('');
    fillUnits();

    fetch(root.dataset.src, { cache: 'no-cache' })
        .then(r => { if (!r.ok) throw new Error(r.status); return r.json(); })
        .then(d => {
            data = d;
            // North to south, so the list reads in the same order as the map. Stations without
            // coordinates go last.
            d.areas.sort((a, b) => (typeof b.lat === 'number' ? b.lat : -90) - (typeof a.lat === 'number' ? a.lat : -90));
            d.areas.forEach(a => { byId[a.id] = a; });
            // Open on a combination that has data (early in the season some are empty).
            const opens = [['swe', 'wy'], ['precip', '30'], ['precip', '7'], ['temp', '7']];
            const first = opens.find(([v, tf]) => d.areas.some(a => cell(v, tf, VARS[v].units[0][0], a)));
            if (first) { current = first[0]; tfSel.value = first[1]; fillUnits(); }
            varBox.addEventListener('click', e => { const b = e.target.closest('button'); if (b) { current = b.dataset.var; fillUnits(); show(); } });
            tfSel.addEventListener('change', show);
            unitSel.addEventListener('change', () => { noteMetric(); show(); });
            try { initMap(d.areas); if (map) root.classList.add('normals--map'); } catch (err) { console.error('Season map failed:', err); mapWrap.hidden = true; map = null; }
            show();
            if (map) map.invalidateSize();
            const through = d.areas.map(a => a.data_through).filter(Boolean).sort().pop();
            foot.textContent = (through ? `Data through ${through}. ` : '') +
                'SNOTEL stations (NRCS), updated daily and labeled with the nearest ski area. The water year starts October 1. ' +
                (map ? 'Click a bar or dot for that station’s season so far. ' : '') +
                'Mazama and Alpental have no SNOTEL station, so they are not shown.';
        })
        .catch(err => {
            console.error('Season normals failed:', err && err.stack ? err.stack : err);
            grid.innerHTML = '<p class="normals-status">Season comparisons are temporarily unavailable.</p>';
        });
}());
