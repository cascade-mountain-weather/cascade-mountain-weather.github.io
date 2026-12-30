// Live conditions map: one box per forecast area, small dots for its stations.
// Hover shows the area name; click opens a popup with a one-sentence summary, three big
// numbers (wind, new snow, temperature) and every station behind a button.
// Data: assets/data/live_conditions.json, written hourly (observations.yml) by
// scripts/collect_live_conditions.py. Missing values render as an en dash.

(function () {
    'use strict';

    const DASH = '–';
    const STALE_DATA_HOURS = 6;

    // Two uses: the map (#conditions-map), or just the live-conditions card for one forecast area (#area-conditions, on the area pages).
    const mapEl = document.getElementById('conditions-map');
    const cardEl = document.getElementById('area-conditions');
    if (!mapEl && !cardEl) return;
    const srcEl = mapEl || cardEl;
    const statusEl = document.getElementById('conditions-status');
    const allEl = document.getElementById('conditions-all');
    const dataUrl = srcEl.dataset.src;
    const basinsUrl = mapEl && mapEl.dataset.basins;
    const zonesUrl = mapEl && mapEl.dataset.zones;
    const base = srcEl.dataset.base || '';

    function setStatus(text, isWarning) {
        if (!statusEl) return;
        statusEl.textContent = text;
        statusEl.classList.toggle('cmap-status--warn', !!isWarning);
    }

    if (mapEl && typeof L === 'undefined') {
        setStatus('The map could not load. The full station list is on the live conditions page.', true);
        return;
    }

    // ---- formatting -------------------------------------------------------

    const esc = s => String(s).replace(/[&<>"']/g, c => (
        { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    const num = (v, digits, unit) =>
        (v === null || v === undefined) ? DASH : `${Number(v).toFixed(digits)}${unit}`;

    const pacific = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/Los_Angeles',
        month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
    });

    // ---- popup / card body ------------------------------------------------

    // A wind speed of exactly zero (with no real gust) often means the anemometer is rimed or frozen rather than the air being calm, so the card says so.
    const maybeRimed = s => typeof s.wind_mph === 'number' && Math.round(s.wind_mph) === 0 && !(s.gust_mph >= 1);
    const RIME_TEXT = 'Wind reads 0: the anemometer may be rimed or frozen';

    // A station whose source is down stays listed with no readings, only when it last reported.
    const offlineText = s => s.obs_time ? `Data not updated since ${pacific.format(new Date(s.obs_time))}` : 'Data not currently updating';

    function stationRow(s) {
        const flagged = !s.trust.ok;
        if (s.offline) return `<tr class="cmap-row--flag">
            <th scope="row">${esc(s.label)} <small>${esc(s.network)}</small></th>
            <td>${s.elev_ft === null ? DASH : s.elev_ft.toLocaleString() + "'"}</td>
            <td colspan="6">${offlineText(s)}</td>
        </tr>`;
        const wind = (s.wind_mph === null || s.wind_mph === undefined) ? DASH
            : `${Math.round(s.wind_mph)} mph` + ((s.gust_mph === null || s.gust_mph === undefined)
                ? '' : ` <small>g${Math.round(s.gust_mph)}</small>`)
            + (maybeRimed(s) ? ` <span class="cmap-warn" title="${RIME_TEXT}" aria-label="${RIME_TEXT}">&#9888;</span>` : '');
        const obs = s.obs_time ? `Last report ${pacific.format(new Date(s.obs_time))}` : 'No recent report';
        return `<tr class="${flagged ? 'cmap-row--flag' : ''}">
            <th scope="row" title="${esc(obs)}">${esc(s.label)}${flagged ? ' <span class="cmap-warn" aria-label="questionable data">&#9888;</span>' : ''}
                <small>${esc(s.network)}</small></th>
            <td>${s.elev_ft === null ? DASH : s.elev_ft.toLocaleString() + "'"}</td>
            <td>${num(s.temp_f, 0, '°F')}</td>
            <td>${hiLo(s)}</td>
            <td>${wind}</td>
            <td>${num(s.snow_depth_in, 1, ' in')}</td>
            <td>${num(s.swe_in, 1, ' in')}</td>
            <td>${num(s.precip_24h_in, 2, ' in')}</td>
        </tr>`;
    }

    const hiLo = s => (s.temp_hi_24h_f == null && s.temp_lo_24h_f == null) ? DASH
        : `${num(s.temp_hi_24h_f, 0, '°')} / ${num(s.temp_lo_24h_f, 0, '°')}`;

    // The station that stands for an area on the map: its primary station if that has any readings, otherwise the first that does.
    const hasNum = v => v !== null && v !== undefined;
    const hasReadings = s => [s.temp_f, s.wind_mph, s.snow_depth_in, s.swe_in, s.precip_24h_in].some(hasNum);
    function defaultStation(area) {
        return area.stations.find(s => s.primary && hasReadings(s)) || area.stations.find(hasReadings)
            || area.stations.find(s => s.offline && s.primary) || area.stations.find(s => s.offline) || null;
    }

    // ---- hourly chart (last 48 h): SWE change and precipitation accumulation on one axis ----
    // Both lines start at 0 at the left edge, so the eye can compare them: SWE rising with the precipitation is snow
    // building the pack, precipitation with no SWE rise is usually rain, and a SWE drop is melt or settling.
    let hourlyEndMs = null;   // end of the last hourly step, from data.hourly_end_utc
    const signed = (v, unit) => (v === null || v === undefined) ? DASH : `${v > 0 ? '+' : v < 0 ? '\u2212' : ''}${Math.abs(v).toFixed(1)}${unit || ''}`;

    function hourlyChart(h) {
        const swe = h.swe_hourly_in, pr = h.precip_hourly_in;
        if (hourlyEndMs === null) return '';
        const n = (swe || pr || []).length;
        // SWE relative to its first reading in the window (can go down); precipitation as a running total of the hourly amounts
        const sweFirst = (swe || []).find(v => v !== null && v !== undefined);
        const sweS = [], prS = [];
        (swe || []).forEach((v, i) => { if (v !== null && v !== undefined) sweS.push({ i, v: v - sweFirst }); });
        let run = 0, prSeen = 0;
        (pr || []).forEach((v, i) => { if (v !== null && v !== undefined) { run += v; prSeen++; } if (prSeen) prS.push({ i, v: run }); });
        const hasSwe = sweS.length >= 2, hasPr = prSeen >= 2;
        if (!n || (!hasSwe && !hasPr)) return '';

        const W = 360, H = 150, padL = 32, padR = 34, top = 18, bot = H - 16;
        const x = i => padL + (W - padL - padR) * i / (n - 1);
        const all = (hasSwe ? sweS : []).concat(hasPr ? prS : []).map(p => p.v);
        const lo = Math.min(0, ...all), hi = Math.max(0, ...all), span = Math.max(hi - lo, 0.5), pad = span * 0.08;
        const y0 = lo - pad, y1 = Math.max(hi, lo + 0.5) + pad;
        const y = v => bot - (bot - top) * (v - y0) / (y1 - y0);
        const when = i => pacific.format(new Date(hourlyEndMs - (n - 1 - i) * 3.6e6));
        const line = (pts, color, dash, title, dot) => pts.length < 2 ? '' :
            `<polyline points="${pts.map(p => `${x(p.i).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ')}" fill="none" stroke="${color}" stroke-width="1.8"${dash ? ' stroke-dasharray="4 2"' : ''}/>`
            + (dot ? pts.map(p => `<circle cx="${x(p.i).toFixed(1)}" cy="${y(p.v).toFixed(1)}" r="1.7" fill="${color}"><title>${when(p.i)}: ${title(p.v)}</title></circle>`).join('') : '');
        const SWE_C = '#1e3c72', PR_C = '#0ea5e9';
        const closeEnds = hasSwe && hasPr && Math.abs(y(sweS[sweS.length - 1].v) - y(prS[prS.length - 1].v)) < 9;   // keep the two end labels from overlapping
        const endLbl = (pts, color, dy) => pts.length ? `<text x="${W - padR + 3}" y="${(y(pts[pts.length - 1].v) + dy).toFixed(1)}" font-size="8.5" font-weight="700" fill="${color}">${signed(pts[pts.length - 1].v)}</text>` : '';
        const tick = v => `<text x="${padL - 3}" y="${(y(v) + 3).toFixed(1)}" text-anchor="end" font-size="8.5" fill="#64748b">${v.toFixed(1)}</text>`;
        // faint horizontal lines every quarter inch, or every half inch once the data spans more than an inch
        const gridStep = (hi - lo) > 1 ? 0.5 : 0.25;
        let grid = '';
        for (let g = Math.ceil(y0 / gridStep); g * gridStep <= y1; g++) {
            if (g === 0) continue;   // the zero line is drawn separately
            const gy = y(g * gridStep).toFixed(1);
            grid += `<line x1="${padL}" x2="${W - padR}" y1="${gy}" y2="${gy}" stroke="#cbd5e1" stroke-width="0.5" opacity="0.7"/>`;
        }
        const legend = (hasSwe ? `<line x1="${padL}" x2="${padL + 16}" y1="9" y2="9" stroke="${SWE_C}" stroke-width="1.8"/><text x="${padL + 20}" y="12" font-size="8.5" fill="#334155">SWE change</text>` : '')
            + (hasPr ? `<line x1="${padL + (hasSwe ? 86 : 0)}" x2="${padL + (hasSwe ? 102 : 16)}" y1="9" y2="9" stroke="${PR_C}" stroke-width="1.8" stroke-dasharray="4 2"/><text x="${padL + (hasSwe ? 106 : 20)}" y="12" font-size="8.5" fill="#334155">Precipitation accumulation</text>` : '');
        const label = `Last ${n} hours: ${hasSwe ? 'SWE change ' + signed(sweS[sweS.length - 1].v, ' in') : ''}${hasSwe && hasPr ? ', ' : ''}${hasPr ? 'precipitation ' + prS[prS.length - 1].v.toFixed(2) + ' in' : ''}`;
        const sweLine = hasSwe ? `SWE change: ${signed(h.swe_change_1h_in, ' in')} over 1 h, ${signed(h.swe_change_6h_in, ' in')} over 6 h, ${signed(h.swe_change_24h_in, ' in')} over 24 h. ` : '';
        const prLine = (h.precip_6h_in !== null && h.precip_6h_in !== undefined) || (h.precip_24h_in !== null && h.precip_24h_in !== undefined)
            ? `Precipitation: ${num(h.precip_6h_in, 2, ' in')} in 6 h, ${num(h.precip_24h_in, 2, ' in')} in 24 h. ` : '';
        return `<div class="cmap-hourly">
            <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}">
                ${legend}
                ${grid}
                <line x1="${padL}" x2="${W - padR}" y1="${y(0).toFixed(1)}" y2="${y(0).toFixed(1)}" stroke="#94a3b8" stroke-width="0.7" stroke-dasharray="2 2"/>
                ${tick(0)}${hi > 0.05 ? tick(hi) : ''}${lo < -0.15 ? tick(lo) : ''}
                ${hasPr ? line(prS, PR_C, true, v => v.toFixed(2) + ' in precipitation so far', false) : ''}
                ${hasSwe ? line(sweS, SWE_C, false, v => signed(v, ' in') + ' SWE since the start', true) : ''}
                ${endLbl(hasSwe ? sweS : [], SWE_C, closeEnds ? 9 : 3)}${endLbl(hasPr ? prS : [], PR_C, closeEnds ? -3 : 3)}
                <text x="${padL}" y="${H - 3}" font-size="8.5" fill="#64748b">${n} h ago</text>
                <text x="${W - padR}" y="${H - 3}" text-anchor="end" font-size="8.5" fill="#64748b">now</text>
            </svg>
        </div>`;
    }

    // ---- headline card ----------------------------------------------------
    // One sentence, three big numbers, and the stations behind a button. Each number comes from a station that measures it (the primary
    // station often has no wind sensor). The sentence only describes the readings, by the cutoffs here; it gives no advice.
    const WIND_WORDS = [[35, 'very windy'], [25, 'strong wind'], [15, 'breezy'], [0, 'light wind']];   // top gust, mph; the first one is shown in red
    const CALM_MPH = 15;   // under this the wind counts as light
    const SNOW_WORDS = [[12, 'a foot or more of new snow'], [8, 'a lot of new snow'], [4, 'several inches of new snow'], [1, 'a little new snow'], [0, 'no new snow']];
    const wordFor = (table, v) => table.find(([min]) => v >= min)[1];
    const usable = s => !s.offline && !s.trust.reasons.some(r => /^(No |Implausible)/.test(r));
    const clock = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' });
    const windOf = s => Math.round(Math.max(s.gust_mph || 0, s.wind_mph || 0));
    const place = s => `${esc(s.label)}${s.elev_ft ? `, ${s.elev_ft.toLocaleString()} ft` : ''}`;

    function headline(area) {
        const list = area.stations.filter(usable);
        const byElev = list.filter(s => hasNum(s.elev_ft)).sort((a, b) => b.elev_ft - a.elev_ft);
        const words = [], used = [], big = [];
        const add = (value, unit, text, hot) => big.push(`<div${hot ? ' class="cmap-big--hot"' : ''}><strong>${value}<small>${unit}</small></strong><span>${text}</span></div>`);

        // wind: the windiest station. A sensor stuck at zero may be iced over, so calm is not claimed while one is.
        const windy = list.filter(s => hasNum(s.wind_mph) && !maybeRimed(s)).sort((a, b) => windOf(b) - windOf(a))[0];
        const iced = list.some(maybeRimed);
        if (windy) {
            const v = windOf(windy), gust = Math.round(windy.gust_mph || 0) >= v;
            if (!(iced && v < CALM_MPH)) words.push(wordFor(WIND_WORDS, v) + (byElev.length > 1 ? (windy === byElev[0] ? ' up top' : ` at ${windy.label}`) : ''));
            add(v, ' mph', `${gust ? 'Top gust' : 'Wind'}, ${esc(windy.label)}`, v >= WIND_WORDS[0][0]);
            used.push(windy);
        }
        if (iced && !(windy && windOf(windy) >= CALM_MPH)) words.push('a wind sensor that may be iced over');

        // new snow: depth now minus 24 h ago, so settling can hide some of it; the range over the stations with sound depth data
        const snowy = list.filter(s => s.trust.ok && hasNum(s.depth_change_24h_in));
        if (snowy.length) {
            const fresh = snowy.map(s => Math.round(Math.max(0, s.depth_change_24h_in))), lo = Math.min(...fresh), hi = Math.max(...fresh);
            words.push(wordFor(SNOW_WORDS, hi));
            add(lo === hi ? hi : `${lo}\u2013${hi}`, ' in', 'New snow in 24 hours');
            used.push(...snowy);
        }

        const temps = list.filter(s => hasNum(s.temp_f));
        const temp = temps.find(s => s.primary) || temps.find(s => hasNum(s.snow_depth_in)) || temps[0];   // a snow station is nearer the skiing than, say, Camp Muir
        if (temp) {
            const t = temps.map(s => Math.round(s.temp_f)), all = temps.length > 1 ? ' from top to bottom' : '';
            const high = byElev.find(s => hasNum(s.temp_f)), low = [...byElev].reverse().find(s => hasNum(s.temp_f));
            words.push(t.every(v => v < 32) ? `below freezing${all}` : t.every(v => v > 32) ? `above freezing${all}`
                : t.every(v => v <= 32) ? `at or below freezing${all}` : t.every(v => v >= 32) ? `at or above freezing${all}`
                : high && low && high.temp_f < 32 && low.temp_f > 32 ? 'below freezing up top but thawing lower down'
                : high && low && high.temp_f > 32 && low.temp_f < 32 ? 'warmer up top than down low' : 'right around freezing');
            add(`${Math.round(temp.temp_f)}°`, ' F', place(temp));
            used.push(temp);
        }

        // no wind or no snow sensor: precipitation takes the open spot
        const wet = list.filter(s => hasNum(s.precip_24h_in)).sort((a, b) => b.precip_24h_in - a.precip_24h_in)[0];
        if (wet && big.length < 3) { add(wet.precip_24h_in.toFixed(2), ' in', `Precipitation in 24 hours, ${esc(wet.label)}`); used.push(wet); }
        if (!big.length) return { time: '', html: '<p class="cmap-offline">No station in this area is reporting right now.</p>' };

        // The time shown is the oldest reading used, with its date once it is old
        const oldest = Math.min(...used.map(s => Date.parse(s.obs_time)).filter(isNum));
        const old = Date.now() - oldest > STALE_DATA_HOURS * 3.6e6;
        const time = isFinite(oldest) ? `<span class="cmap-time${old ? ' cmap-time--old' : ''}">${(old ? pacific : clock).format(new Date(oldest))}</span>` : '';
        const text = words.length > 2 ? `${words.slice(0, -1).join(', ')}, and ${words[words.length - 1]}` : words.join(' and ');
        return { time, html: `${text ? `<p class="cmap-headline">${esc(text[0].toUpperCase() + text.slice(1))}.</p>` : ''}<div class="cmap-big">${big.join('')}</div>` };
    }

    // One short line per station: what it measures, or why it is blank
    function stationLine(s) {
        const ok = usable(s), parts = [];
        if (ok && maybeRimed(s)) parts.push('Wind sensor may be iced over');
        else if (ok && hasNum(s.gust_mph) && s.gust_mph >= 1) parts.push(`Gusts ${Math.round(s.gust_mph)} mph`);
        else if (ok && hasNum(s.wind_mph)) parts.push(`Wind ${Math.round(s.wind_mph)} mph`);
        if (ok && hasNum(s.snow_depth_in)) parts.push(s.trust.ok
            ? `${hasNum(s.depth_change_24h_in) ? `${Math.round(Math.max(0, s.depth_change_24h_in))} in new, ` : ''}${Math.round(s.snow_depth_in)} in deep` : 'Snow depth questionable');
        const note = s.offline ? 'Not updating' : !ok ? 'No usable data' : parts.join('; ') || (hasNum(s.precip_24h_in) ? `${s.precip_24h_in.toFixed(2)} in precipitation` : '');
        return `<li><span>${esc(s.label)}</span><strong>${ok && hasNum(s.temp_f) ? `${Math.round(s.temp_f)}°` : DASH}</strong><span>${note}</span></li>`;
    }

    function areaBody(area, headingTag) {
        const flagged = area.stations.filter(s => !s.trust.ok);
        const pillow = area.stations.find(s => usable(s) && s.swe_hourly_in);
        const cautions = flagged.map(s =>
            `<li><strong>${esc(s.label)}</strong>: ${s.trust.reasons.map(esc).join('; ')}</li>`).join('')
            + area.stations.filter(maybeRimed).map(s => `<li><strong>${esc(s.label)}</strong>: ${RIME_TEXT}</li>`).join('');
        const link = area.page ? `<a class="cmap-more" href="${esc(base + area.page)}">Forecast tools</a>` : '';
        const cams = (area.webcams || []).map(c =>
            `<button type="button" class="cmap-cam" data-type="${esc(c.type)}" data-id="${esc(c.id)}" data-label="${esc(c.label)}">${esc(c.label)}${/cam(era)?\b/i.test(c.label) ? '' : ' camera'}</button>`).join('');
        const n = area.stations.length, head = headline(area);

        return `<div class="cmap-head"><${headingTag} class="cmap-title">${esc(area.name)}</${headingTag}>${head.time}</div>
            ${area.note ? `<p class="cmap-note">${esc(area.note)}</p>` : ''}
            ${head.html}
            <details class="cmap-stations">
                <summary><span class="cmap-when-closed">${n > 1 ? `See all ${n} stations` : 'See the station'}</span><span class="cmap-when-open">Hide the station${n > 1 ? 's' : ''}</span></summary>
                <ul class="cmap-lines">${area.stations.map(stationLine).join('')}</ul>
                <details class="cmap-all-readings">
                    <summary>All readings</summary>
                    <div class="cmap-scroll"><table class="cmap-table">
                        <thead><tr><th scope="col">Station</th><th scope="col">Elev</th><th scope="col">Temp</th><th scope="col" title="Highest and lowest temperature in the last 24 hours">24h hi / lo</th>
                            <th scope="col">Wind</th><th scope="col">Depth</th><th scope="col">SWE</th>
                            <th scope="col">Precip 24h</th></tr></thead>
                        <tbody>${area.stations.map(stationRow).join('')}</tbody>
                    </table></div>
                    ${pillow ? `<p class="cmap-from">SWE and precipitation at ${esc(pillow.label)}, last 48 hours</p>${hourlyChart(pillow)}` : ''}
                    ${cautions ? `<ul class="cmap-cautions">${cautions}</ul>` : ''}
                </details>
            </details>
            ${(area.webcams || []).length > 2
                ? `<details class="cmap-camlist"><summary>${area.webcams.length} cameras</summary><div class="cmap-links">${cams}</div></details>${link ? `<div class="cmap-links">${link}</div>` : ''}`
                : cams || link ? `<div class="cmap-links">${cams}${link}</div>` : ''}`;
    }

    // ---- map --------------------------------------------------------------

    // Popup content for one or several areas sharing a watershed. With more than
    // one, each area gets a tab so every region in the basin stays reachable.
    const zoneNote = zone => zone ? `<p class="cmap-zone-note">Shaded: the <strong>${esc(zone)}</strong> NWAC forecast zone, shown only to group nearby stations. <strong>This is not an NWAC forecast.</strong> For avalanche forecasts go to <a href="https://nwac.us" target="_blank" rel="noopener noreferrer">nwac.us</a>.</p>` : '';
    function popupContent(areas, zone) {
        if (areas.length === 1) return `<div class="cmap-popup-body">${areaBody(areas[0], 'div')}${zoneNote(zone)}</div>`;
        const tabs = areas.map((a, i) =>
            `<button type="button" class="cmap-tab" role="tab" aria-selected="${i === 0}" data-tab="${i}">${esc(a.name)}</button>`).join('');
        const panels = areas.map((a, i) =>
            `<div class="cmap-panel" role="tabpanel" data-panel="${i}"${i ? ' hidden' : ''}>${areaBody(a, 'div')}</div>`).join('');
        return `<div class="cmap-popup-body"><div class="cmap-tabs" role="tablist">${tabs}</div>${panels}${zoneNote(zone)}</div>`;
    }

    // Delegated so it works however Leaflet builds the popup DOM.
    let openPopupRef = null;
    document.addEventListener('click', e => {
        const tab = e.target.closest && e.target.closest('.cmap-tab');
        if (!tab) return;
        const body = tab.closest('.cmap-popup-body');
        body.querySelectorAll('.cmap-tab').forEach(t => t.setAttribute('aria-selected', String(t === tab)));
        body.querySelectorAll('.cmap-panel').forEach(p => { p.hidden = p.dataset.panel !== tab.dataset.tab; });
        // popup.update() would re-render the stored HTML and undo the switch, so only
        // re-measure (Leaflet 1.9 internals; the version is pinned in the include).
        if (openPopupRef && openPopupRef._updateLayout) { openPopupRef._updateLayout(); openPopupRef._updatePosition(); }
    });

    // Opening the stations makes the popup taller, so it is measured again ("toggle" does not bubble, so it is caught on the way down)
    document.addEventListener('toggle', e => {
        const d = e.target;
        if (!d.matches || !d.matches('.leaflet-popup .cmap-stations, .leaflet-popup .cmap-all-readings, .leaflet-popup .cmap-camlist') || !openPopupRef || !openPopupRef._updateLayout) return;
        const box = openPopupRef._contentNode, top = box.scrollTop;
        openPopupRef._updateLayout(); openPopupRef._updatePosition(); openPopupRef._adjustPan();
        box.scrollTop = top;
    }, true);

    // ---- webcam viewer ----------------------------------------------------

    // One modal shared by every webcam button (map popups and the all-areas cards).
    // YouTube streams use a plain iframe. Windy's timelapse player is an anchor plus
    // a script that upgrades anchors when it loads, so the script is re-added per open.
    let camModal;
    function openCam(type, id, label) {
        if (!camModal) {
            camModal = document.createElement('div');
            camModal.className = 'cmap-modal';
            camModal.hidden = true;
            camModal.innerHTML = '<div class="cmap-modal-box" role="dialog" aria-modal="true" aria-label="Webcam">' +
                '<button type="button" class="cmap-modal-close" aria-label="Close">&times;</button>' +
                '<div class="cmap-modal-title"></div><div class="cmap-modal-body"></div></div>';
            document.body.appendChild(camModal);
            const close = () => { camModal.hidden = true; camModal.querySelector('.cmap-modal-body').innerHTML = ''; };
            camModal.addEventListener('click', e => { if (e.target === camModal) close(); });
            camModal.querySelector('.cmap-modal-close').addEventListener('click', close);
            document.addEventListener('keydown', e => { if (e.key === 'Escape' && !camModal.hidden) close(); });
        }
        const body = camModal.querySelector('.cmap-modal-body');
        camModal.querySelector('.cmap-modal-title').textContent = label;
        if (type === 'youtube') {
            body.innerHTML = `<div class="cmap-video"><iframe src="https://www.youtube.com/embed/${encodeURIComponent(id)}?autoplay=1&mute=1"
                title="${esc(label)}" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen></iframe></div>`;
        } else if (type === 'image') {
            // A still that its owner replaces every few minutes (National Park Service cameras); the added time skips an old saved copy
            const url = /^https:\/\//.test(id) ? id : '';
            body.innerHTML = `<img class="cmap-still" src="${esc(url)}?${Date.now()}" alt="Latest picture from the ${esc(label)} camera">
                <p class="cmap-cam-note"><a href="${esc(url)}" target="_blank" rel="noopener noreferrer">Open in a new tab &rarr;</a></p>`;
        } else if (type === 'iframe') {
            // Generic embed (e.g. Roundshot panoramas); id is the full https URL.
            const url = /^https:\/\//.test(id) ? id : '';
            body.innerHTML = `<div class="cmap-video"><iframe src="${esc(url)}" title="${esc(label)}" allow="autoplay; fullscreen" allowfullscreen></iframe></div>
                <p class="cmap-cam-note"><a href="${esc(url)}" target="_blank" rel="noopener noreferrer">Open in a new tab &rarr;</a></p>`;
        } else {
            body.innerHTML = `<a name="windy-webcam-timelapse-player" data-id="${esc(id)}" data-play="day" data-loop="0" data-auto-play="0"
                data-force-full-screen-on-overlay-play="0" data-interactive="1" href="https://windy.com/webcams/${esc(id)}"
                target="_blank" rel="noopener">${esc(label)}</a>`;
            const s = document.createElement('script');
            s.async = true;
            s.src = 'https://webcams.windy.com/webcams/public/embed/v2/script/player.js?' + Date.now();
            body.appendChild(s);
        }
        camModal.hidden = false;
    }
    document.addEventListener('click', e => {
        const b = e.target.closest && e.target.closest('.cmap-cam');
        if (b) openCam(b.dataset.type, b.dataset.id, b.dataset.label);
    });

    // point-in-polygon (ray casting) for one ring, and for a GeoJSON Polygon/MultiPolygon
    function inRing(x, y, ring) {
        let c = false;
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            const [xi, yi] = ring[i], [xj, yj] = ring[j];
            if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c;
        }
        return c;
    }
    function inGeom(lon, lat, g) {
        const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
        return polys.some(p => inRing(lon, lat, p[0]) && !p.slice(1).some(h => inRing(lon, lat, h)));
    }

    // ---- station plot (NWS style) -------------------------------------------
    // Wind barbs are drawn in knots: the staff points toward where the wind comes from, a half feather is 5 kt, a full feather 10 kt, a flag 50 kt.
    // Feathers sit on the right-hand side looking out along the staff, as on NWS maps. Under about 2 kt the wind is calm: a ring, no staff.
    const KT_PER_MPH = 0.868976;
    const PLOT_W = 100, PLOT_H = 66, PLOT_CX = 50, PLOT_CY = 33;
    const isNum = v => typeof v === 'number' && isFinite(v);
    function barbPath(dirDeg, mph) {
        const kt = mph * KT_PER_MPH;
        if (kt < 2.5) return `<circle cx="${PLOT_CX}" cy="${PLOT_CY}" r="6" fill="none" class="cmap-barb"/>`;
        const rad = dirDeg * Math.PI / 180, ux = Math.sin(rad), uy = -Math.cos(rad);   // unit vector toward where the wind comes from (screen: y down)
        const rx = -uy, ry = ux;                                                      // looking out along the staff, to the right
        const at = (d, k) => [PLOT_CX + ux * d + (k || 0) * rx, PLOT_CY + uy * d + (k || 0) * ry];
        const L = 19, STEP = 3.3, FEATHER = 6.5;
        let n = Math.round(kt / 5) * 5, d = L, path = `M${PLOT_CX},${PLOT_CY} L${at(L).map(v => v.toFixed(1)).join(',')}`;
        const flags = Math.floor(n / 50); n %= 50;
        const fulls = Math.floor(n / 10), half = n % 10 >= 5;
        for (let i = 0; i < flags; i++) { const a = at(d), b = at(d - 4.5), tip = at(d - 2.2, FEATHER); path += ` M${a.map(v => v.toFixed(1))} L${tip.map(v => v.toFixed(1))} L${b.map(v => v.toFixed(1))}`; d -= 5.5; }
        if (flags && (fulls || half)) d -= 1;
        for (let i = 0; i < fulls; i++) { const a = at(d), b = at(d + 1.5, FEATHER); path += ` M${a.map(v => v.toFixed(1))} L${b.map(v => v.toFixed(1))}`; d -= STEP; }
        if (half) { if (!flags && !fulls) d -= STEP; const a = at(d), b = at(d + 0.8, FEATHER / 2); path += ` M${a.map(v => v.toFixed(1))} L${b.map(v => v.toFixed(1))}`; }
        return `<path d="${path}" fill="none" class="cmap-barb cmap-barb--halo"/><path d="${path}" fill="none" class="cmap-barb"/>`;
    }
    // Dot, wind barb (when the station reports direction), temperature up and to the left and the gust in red down and to the right.
    function plotIcon(s) {
        const ok = s.trust.ok ? '' : ' cmap-plot-dot--flag';
        const dot = s.network !== 'SNOTEL'
            ? `<rect x="${PLOT_CX - 3}" y="${PLOT_CY - 3}" width="6" height="6" transform="rotate(45 ${PLOT_CX} ${PLOT_CY})" class="cmap-plot-dot${ok}"/>`
            : `<circle cx="${PLOT_CX}" cy="${PLOT_CY}" r="3.6" class="cmap-plot-dot${ok}"/>`;
        let svg = '';
        if (isNum(s.wind_dir_deg) && isNum(s.wind_mph)) svg += barbPath(s.wind_dir_deg, s.wind_mph);
        svg += `<circle cx="${PLOT_CX}" cy="${PLOT_CY}" r="5.2" class="cmap-plot-hit"/>` + dot;
        if (isNum(s.temp_f)) svg += `<text x="${PLOT_CX - 5}" y="${PLOT_CY - 5}" text-anchor="end" class="cmap-plot-t">${Math.round(s.temp_f)}&deg;</text>`;
        if (isNum(s.gust_mph) && s.gust_mph >= 1) svg += `<text x="${PLOT_CX + 5}" y="${PLOT_CY + 12}" text-anchor="start" class="cmap-plot-g">g${Math.round(s.gust_mph)}</text>`;
        return L.divIcon({
            className: 'cmap-pin cmap-plot',
            html: `<svg width="${PLOT_W}" height="${PLOT_H}" viewBox="0 0 ${PLOT_W} ${PLOT_H}" aria-hidden="true" focusable="false">${svg}</svg>`,
            iconSize: [PLOT_W, PLOT_H], iconAnchor: [PLOT_CX, PLOT_CY],
        });
    }

    function build(data, basins, zones) {
        // Test mode: add ?barbtest to the page address to give every station made-up wind (cycling direction, speed and gust)
        // so the barbs can be checked before the collector has saved real wind direction. Nothing is saved; reload without it for real data.
        if (/[?&]barbtest\b/.test(location.search)) {
            const speeds = [0, 4, 8, 13, 18, 25, 33, 45, 58, 70];
            let i = 0;
            data.areas.forEach(a => a.stations.forEach(s => {
                s.wind_dir_deg = (i * 37) % 360; s.wind_mph = speeds[i % speeds.length];
                s.gust_mph = s.wind_mph ? s.wind_mph + 9 : null;
                i++;
            }));
        }
        const map = L.map(mapEl, {
            scrollWheelZoom: true,   // the wheel (mouse or trackpad) zooms the map; touch screens have no wheel, so a swipe still scrolls the page
            dragging: true,   // one finger moves the map on phones too; the map is capped in height so there is page above and below it to scroll with
            maxZoom: 12,
            zoomSnap: 0.25,   // lets the opening view fit the region closely instead of rounding to a whole zoom level
        }).setView([47.4, -121.6], 7); // Leaflet needs a view before vector layers are added; refit below
        L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}', {
            attribution: 'Tiles &copy; Esri',
            maxZoom: 12,
        }).addTo(map);

        const popupWidth = Math.min(400, mapEl.clientWidth - 56);   // leaves room for the popup's own margins, so its close button stays on the map
        // Group areas by the shaded region they belong to: an NWAC forecast zone (the zone that holds most of the
        // area's stations) when the zone outlines are available, otherwise the USGS watershed the area lists.
        const regions = zones || basins;
        const keyOf = zones ? f => f.properties.zone : f => f.properties.huc8;
        const nameOf = zones ? f => f.properties.zone : f => f.properties.name;
        const areasByKey = new Map();
        const zoneOfArea = new Map();
        if (zones) {
            const near = (lon, lat) => {           // fall back to the nearest zone vertex for a point outside every outline
                let best = null, bd = Infinity;
                zones.features.forEach(f => { const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
                    polys.forEach(p => p[0].forEach(([x, y]) => { const d = (x - lon) ** 2 + (y - lat) ** 2; if (d < bd) { bd = d; best = f; } })); });
                return best;
            };
            data.areas.forEach(a => {
                const votes = new Map();
                a.stations.forEach(s => { const f = zones.features.find(z => inGeom(s.lon, s.lat, z.geometry)) || near(s.lon, s.lat);
                    if (f) votes.set(f.properties.zone, (votes.get(f.properties.zone) || 0) + 1); });
                const top = [...votes.entries()].sort((x, y) => y[1] - x[1])[0];
                if (top) { zoneOfArea.set(a, top[0]); if (!areasByKey.has(top[0])) areasByKey.set(top[0], []); areasByKey.get(top[0]).push(a); }
            });
        } else {
            data.areas.forEach(a => {
                (a.basins || [a.basin]).forEach(code => {
                    if (!areasByKey.has(code)) areasByKey.set(code, []);
                    areasByKey.get(code).push(a);
                });
            });
        }

        // Clicking a zone opens the area listed here first (its tab, and the station it shows by default: Blewett Pass, Alpental Mid-Mountain).
        const ZONE_LEAD = { 'East Slopes Central': 'blewett-pass', 'Snoqualmie Pass': 'alpental' };
        // While alert colors are on the map the zones are outlines only, so the two shadings never mix
        const base = { color: '#1e3c72', weight: 1.5, fillColor: '#2a5298', fillOpacity: 0.15 };
        let layer = null;
        const alerts = addAlerts(map, on => { base.fillOpacity = on ? 0 : 0.15; if (layer) layer.setStyle(base); });
        const openAt = (latlng, areas, preferred, zone) => {
            const ordered = preferred ? [preferred, ...areas.filter(a => a !== preferred)] : areas;
            // Cap the popup at 70% of the map (82% of a short phone map) so there is always map left to drag or tap to close;
            // anything taller scrolls inside the popup.
            const popup = L.popup({
                maxWidth: popupWidth, minWidth: Math.min(300, popupWidth), className: 'cmap-popup', autoPanPadding: [12, 12],
                maxHeight: Math.max(180, Math.round(map.getSize().y * (map.getSize().y < 450 ? 0.82 : 0.7))),
            }).setLatLng(latlng).setContent(alerts.htmlAt(latlng) + popupContent(ordered, zone));
            openPopupRef = popup;
            popup.openOn(map);
        };

        layer = L.geoJSON(regions, {
            filter: f => areasByKey.has(keyOf(f)),
            style: () => base,
            onEachFeature: (f, lyr) => {
                const areas = areasByKey.get(keyOf(f)), zone = zones ? keyOf(f) : null;
                lyr.bindTooltip(zones ? `${esc(nameOf(f))}` : nameOf(f), { sticky: true, direction: 'top', className: 'cmap-basin-tip' });
                lyr.on('mouseover', () => { lyr.setStyle({ weight: 3, fillOpacity: base.fillOpacity ? 0.35 : 0.12 }); });
                lyr.on('mouseout', () => lyr.setStyle(base));
                lyr.on('click', e => { openAt(e.latlng, areas, areas.find(a => a.id === ZONE_LEAD[zone]) || null, zone); });
            },
        }).addTo(map);
        const zoneNoteEl = document.getElementById('cmap-zone-note');
        if (zoneNoteEl) zoneNoteEl.hidden = !zones;

        // Station plots go on top of the basins, in the style of the NWS observation map: a dot at the station, the temperature up and to the left,
        // the gust in red down and to the right, and a wind barb pointing the way the wind comes from (a station that does not report wind direction gets just the dot).
        // Zoomed out, stations are thinned so plots do not overlap (a station is shown only if its plot would not land on one already placed);
        // zoomed in far enough, every station shows. Clicking a plot opens its own area first.
        const reps = new Set(data.areas.map(defaultStation).filter(Boolean));
        const pins = [];
        data.areas.forEach(area => area.stations.forEach(s => {
            const mk = L.marker([s.lat, s.lon], { icon: plotIcon(s), bubblingMouseEvents: false, keyboard: false });
            mk.on('click', () => { const z = zoneOfArea.get(area); openAt(L.latLng(s.lat, s.lon), zones ? areasByKey.get(z) : areasByKey.get(area.basin), area, zones ? z : null); });
            pins.push({ s, mk, tip: `${esc(s.label)}${s.elev_ft ? ` (${s.elev_ft.toLocaleString()}')` : ''}` });
        }));
        // Who gets the space when plots would overlap: stations drawing a wind barb first, then ones reporting direction (calm), then each area's
        // main station, then the highest. Higher priority is also drawn on top once everything is shown.
        const rank = s => (isNum(s.wind_dir_deg) && isNum(s.wind_mph) ? (s.wind_mph * KT_PER_MPH >= 2.5 ? 3 : 2) : 0) + (reps.has(s) ? 1 : 0);
        pins.sort((x, y) => (rank(y.s) - rank(x.s)) || ((y.s.elev_ft || 0) - (x.s.elev_ft || 0)));
        pins.forEach((p, i) => p.mk.setZIndexOffset((pins.length - i) * 1000));
        const SHOW_ALL_ZOOM = 10;   // from here in, nothing is thinned out
        function showPlots() {
            const z = map.getZoom(), taken = [];
            const NAME_ZOOM = 9;   // station names on hover only once zoomed in; zoomed out the hover is left to the zones underneath
            const BOX_W = z < 8 ? 26 : 44, BOX_H = z < 8 ? 14 : 26;   // screen space one plot claims, in pixels; small when zoomed out so each area keeps its station
            pins.forEach(p => {
                const pt = map.project([p.s.lat, p.s.lon], z);
                const clash = z < SHOW_ALL_ZOOM && taken.some(q => Math.abs(q.x - pt.x) < BOX_W && Math.abs(q.y - pt.y) < BOX_H);
                if (clash) { if (map.hasLayer(p.mk)) map.removeLayer(p.mk); return; }
                taken.push(pt);
                if (!map.hasLayer(p.mk)) p.mk.addTo(map);
                if (z >= NAME_ZOOM && !p.mk.getTooltip()) p.mk.bindTooltip(p.tip, { direction: 'top', offset: [0, -10] });
                else if (z < NAME_ZOOM && p.mk.getTooltip()) p.mk.unbindTooltip();
            });
        }
        map.on('zoomend', showPlots);

        addEastFlow(map, data.east_flow);
        map.on('popupopen popupclose', e => mapEl.classList.toggle('cmap--popup', e.type === 'popupopen'));

        // Opening view: the width of the shaded zones, north to just past the Canadian border and south to just below Mt. Hood.
        const lb = layer.getBounds();
        map.fitBounds(L.latLngBounds([45.15, lb.getWest()], [49.2, lb.getEast()]), { padding: [8, 8] });
        showPlots();
    }

    // ---- NWS alerts ---------------------------------------------------------
    // Watches, warnings and advisories, read live in the browser from the NWS map service (outlines and times; marine alerts left out). The full text
    // comes from api.weather.gov when someone opens an alert. Never shown from an old copy: a feed file more than 2 hours old counts as unavailable,
    // and an alert that has ended is dropped.
    const ALERT_URL = 'https://mapservices.weather.noaa.gov/eventdriven/rest/services/WWA/watch_warn_adv/MapServer/1/query?' + new URLSearchParams({
        where: "msg_type <> 'MWW'", geometry: '-124.8,45.1,-119.6,49.05', geometryType: 'esriGeometryEnvelope', inSR: '4326', outSR: '4326',
        outFields: 'prod_type,sig,wfo,onset,ends,expiration,url,cap_id,idp_filedate', maxAllowableOffset: '0.01', geometryPrecision: '3', f: 'geojson' });
    const ALERT_REFRESH_MS = 10 * 60e3, ALERT_MAX_AGE_MS = 2 * 3.6e6;
    const alertOrder = p => ({ W: 2, A: 1 })[p.sig] || 0;   // VTEC significance: warnings are drawn over watches, watches over everything else
    // The colors of the NWS's own alert map (the WWA layer's legend), for the land alerts we can get here
    const ALERT_COLORS = {
        'Winter Storm Warning': '#ff69b4', 'Winter Storm Watch': '#4682b4', 'Winter Weather Advisory': '#7b68ee', 'Blizzard Warning': '#ff4500',
        'Ice Storm Warning': '#8b008b', 'Snow Squall Warning': '#c71585', 'Avalanche Warning': '#1e90ff', 'Avalanche Watch': '#f4a460',
        'Avalanche Advisory': '#cd853f', 'High Wind Warning': '#daa520', 'High Wind Watch': '#b8860b', 'Wind Advisory': '#d2b48c',
        'Extreme Wind Warning': '#ff8c00', 'Flood Warning': '#00ff00', 'Flood Watch': '#2e8b57', 'Flood Advisory': '#00ff7f', 'Flood Statement': '#00ff00',
        'Flash Flood Warning': '#8b0000', 'Flash Flood Watch': '#2e8b57', 'Flash Flood Statement': '#8b0000', 'Hydrologic Outlook': '#90ee90',
        'Coastal Flood Warning': '#228b22', 'Coastal Flood Watch': '#66cdaa', 'Coastal Flood Advisory': '#7cfc00', 'Coastal Flood Statement': '#6b8e23',
        'High Surf Warning': '#228b22', 'High Surf Advisory': '#ba55d3', 'Extreme Cold Warning': '#0000ff', 'Extreme Cold Watch': '#5f9ea0',
        'Cold Weather Advisory': '#afeeee', 'Freeze Warning': '#483d8b', 'Freeze Watch': '#00ffff', 'Frost Advisory': '#6495ed',
        'Freezing Fog Advisory': '#008080', 'Dense Fog Advisory': '#708090', 'Dense Smoke Advisory': '#f0e68c', 'Air Quality Alert': '#808080',
        'Air Stagnation Advisory': '#808080', 'Red Flag Warning': '#ff1493', 'Fire Weather Watch': '#ffdead', 'Extreme Heat Warning': '#c71585',
        'Extreme Heat Watch': '#800000', 'Heat Advisory': '#ff7f50', 'Severe Thunderstorm Warning': '#ffa500', 'Severe Thunderstorm Watch': '#db7093',
        'Tornado Warning': '#ff0000', 'Tornado Watch': '#ffff00', 'Special Weather Statement': '#ffe4b5',
    };
    const alertColor = p => ALERT_COLORS[p.prod_type] || '#c0c0c0';

    // onShown(on) is told whenever alert colors appear on or leave the map, so the zones can drop their own shading
    function addAlerts(map, onShown) {
        const keyEl = document.getElementById('cmap-alerts');
        const pane = map.createPane('nws-alerts');
        pane.style.zIndex = 350;                     // over the tiles, under the zones, so a click on a zone still opens its stations
        pane.style.opacity = 0.6;                    // on the whole pane, not each shape: where alerts overlap the top one shows, as on the NWS map, with no mixed colors
        let feats = [], shown = true, layer = null, failed = false;

        const time = t => pacific.format(new Date(t));
        const alertHtml = p => {
            const end = p.ends || p.expiration;
            const span = (Date.parse(p.onset) > Date.now() ? `${time(p.onset)} to ` : 'Now until ') + (end ? time(end) : 'further notice');
            return `<details class="cmap-alert" style="--alert:${alertColor(p)}" data-url="${esc(p.url || '')}">
                <summary><strong>${esc(p.prod_type)}</strong> <span>${esc(span)}</span></summary><div class="cmap-alert-text">Loading the full text...</div></details>`;
        };
        const unique = list => [...new Map(list.map(f => [f.properties.cap_id, f.properties])).values()]
            .sort((a, b) => alertOrder(b) - alertOrder(a) || Date.parse(a.onset) - Date.parse(b.onset));
        const htmlAt = ll => {
            const here = shown ? unique(feats.filter(f => inGeom(ll.lng, ll.lat, f.geometry))) : [];
            return here.length ? `<div class="cmap-alerts-here">${here.map(alertHtml).join('')}</div>` : '';
        };

        const btn = L.DomUtil.create('button', 'cmap-alert-btn');
        btn.type = 'button';
        btn.addEventListener('click', () => { shown = !shown; draw(); });
        const ctl = L.control({ position: 'topright' });
        ctl.onAdd = () => { L.DomEvent.disableClickPropagation(btn); return btn; };
        map.on('popupopen', () => { btn.style.visibility = 'hidden'; });   // on a phone the button would cover the top of the popup
        map.on('popupclose', () => { btn.style.visibility = ''; });

        function draw() {
            if (layer) { map.removeLayer(layer); layer = null; }
            btn.setAttribute('aria-pressed', String(shown));
            btn.textContent = `${shown ? 'Hide' : 'Show'} NWS alerts (${unique(feats).length})`;
            onShown(shown && feats.length > 0);
            key();
            if (!shown || !feats.length) return;
            layer = L.geoJSON({ type: 'FeatureCollection', features: feats }, {
                pane: 'nws-alerts',
                style: f => ({ color: '#6e6e6e', weight: 0.75, fillColor: alertColor(f.properties), fillOpacity: 1 }),
                onEachFeature: (f, lyr) => {
                    lyr.bindTooltip(esc(f.properties.prod_type), { sticky: true, direction: 'top', className: 'cmap-basin-tip' });
                    lyr.on('click', e => {
                        openPopupRef = L.popup({ maxWidth: Math.min(360, map.getSize().x - 56), maxHeight: Math.max(180, Math.round(map.getSize().y * 0.5)), className: 'cmap-popup' })
                            .setLatLng(e.latlng).setContent(htmlAt(e.latlng) || alertHtml(f.properties)).openOn(map);
                    });
                },
            }).addTo(map);
        }

        const NWS_LINK = '<a href="https://www.weather.gov" target="_blank" rel="noopener noreferrer">weather.gov</a>';
        // Under the map: one line naming the colors in view (or saying there are none, or that the feed failed)
        function key() {
            if (!keyEl) return;
            const kinds = [...new Map(unique(feats).map(p => [p.prod_type, p])).values()];
            keyEl.hidden = !failed && kinds.length > 0 && !shown;
            if (failed) keyEl.innerHTML = `<span>NWS alerts could not be loaded, so none are drawn. This does not mean there are none: check ${NWS_LINK}.</span>`;
            else if (!kinds.length) keyEl.innerHTML = 'No NWS watches, warnings or advisories on this map right now.';
            else keyEl.innerHTML = kinds.map(p => `<span><i style="background:${alertColor(p)}"></i>${esc(p.prod_type)}</span>`).join('')
                + `<span>Click the map for details, or see ${NWS_LINK}.</span>`;
        }

        const load = () => fetch(ALERT_URL, { cache: 'no-store' })
            .then(r => { if (!r.ok) throw new Error(r.status); return r.json(); })
            .then(d => {
                if (!Array.isArray(d.features)) throw new Error('no features in the NWS answer');   // the service reports its own errors with status 200
                const filed = d.features.map(f => f.properties.idp_filedate).filter(isNum);
                if (filed.length && Date.now() - Math.max(...filed) > ALERT_MAX_AGE_MS) throw new Error('the NWS alert feed is old');
                const seen = new Set();
                feats = d.features.filter(f => {
                    const p = f.properties, end = p.ends || p.expiration, key = p.cap_id + JSON.stringify(f.geometry && f.geometry.coordinates);
                    if (!f.geometry || (end && Date.parse(end) < Date.now()) || seen.has(key)) return false;   // the service repeats some outlines
                    seen.add(key);
                    return true;
                }).sort((a, b) => alertOrder(a.properties) - alertOrder(b.properties));
                if (!btn.isConnected) ctl.addTo(map);
                failed = false; draw();
            })
            .catch(err => { console.error('NWS alerts failed:', err); feats = []; failed = true; draw(); if (btn.isConnected) ctl.remove(); });
        load();
        setInterval(() => { if (!document.hidden) load(); }, ALERT_REFRESH_MS);
        return { htmlAt };
    }

    // Full text, fetched the first time an alert is opened ("toggle" does not bubble, so it is caught on the way down).
    document.addEventListener('toggle', e => {
        const d = e.target;
        if (!d.classList || !d.classList.contains('cmap-alert') || !d.open) return;
        const box = d.querySelector('.cmap-alert-text');
        const fit = () => { if (openPopupRef && openPopupRef._updateLayout && d.closest('.leaflet-popup')) { openPopupRef._updateLayout(); openPopupRef._updatePosition(); } };
        fit();
        if (d.dataset.loaded || !d.dataset.url.startsWith('https://api.weather.gov/')) return;
        d.dataset.loaded = '1';
        getJson(d.dataset.url).then(a => {
            const p = a.properties;
            box.textContent = [p.senderName, p.areaDesc, p.description, p.instruction].filter(Boolean).join('\n\n');
            fit();
        }).catch(() => { delete d.dataset.loaded; box.textContent = 'The full text could not be loaded. See weather.gov.'; fit(); });
    }, true);

    // ---- east-flow watch ----------------------------------------------------
    // The pressure gradient across the Cascades: Mt. Si High School (NGC81) minus Wenatchee (KEAT), in mb, from Synoptic (scripts/collect_live_conditions.py).
    // At or below the threshold (-4 mb: NGC81 lower) cold east-side air is being pushed west through the passes, and a flag and a callout sit on the map.
    // Both appear only while the watch is active. The color deepens with every half mb of gradient past the threshold, from light orange to deep red at about 10 mb.
    const EAST_FROM = [253, 186, 116], EAST_TO = [127, 29, 29], EAST_STEPS = 12;
    const eastColor = (mb, thr) => {
        const n = Math.min(EAST_STEPS, Math.max(0, Math.floor((Math.abs(mb) - Math.abs(thr)) / 0.5 + 1e-9))), f = n / EAST_STEPS;
        return 'rgb(' + EAST_FROM.map((c, i) => Math.round(c + (EAST_TO[i] - c) * f)).join(',') + ')';
    };
    const CREST = [47.5, -121.25];       // roughly the Cascade crest between Snoqualmie and Stevens passes
    const compass = d => ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'][Math.round(d / 22.5) % 16];

    function addEastFlow(map, ef) {
        if (!ef || typeof ef.gradient_mb !== 'number' || !ef.active) return;       // nothing is shown unless the watch is active
        const g = ef.gradient_mb, thr = ef.threshold_mb;
        const ageH = (Date.now() - Date.parse(ef.valid_utc)) / 3.6e6;
        const s = ef.stations || {};
        const w = ef.west || 'NGC81', e = ef.east || 'KEAT';
        const st = k => (s[k] && s[k].pressure_mb != null) ? `${Number(s[k].pressure_mb).toFixed(1)} mb` : DASH;
        const sr = ef.series_mb || [];
        const prev = sr.length > 6 ? sr[sr.length - 7] : null;                       // six hours before the last value (the series ends at its last hour)
        const trend = prev == null ? '' : (Math.abs(g - prev) < 0.5 ? 'about steady over 6 hours' : g < prev ? `strengthening (was ${signed(prev, ' mb')} 6 hours ago)` : `weakening (was ${signed(prev, ' mb')} 6 hours ago)`);
        const when = pacific.format(new Date(ef.valid_utc));
        const wd = ef.wind;
        const windLine = wd && (wd.speed_mph != null || wd.gust_mph != null)
            ? `Wind at Mt. Si High School: <strong>${wd.speed_mph != null ? Math.round(wd.speed_mph) + ' mph' : DASH}</strong>${wd.dir_deg != null ? ' from the ' + compass(wd.dir_deg) : ''}, gusts <strong>${wd.gust_mph != null ? Math.round(wd.gust_mph) + ' mph' : DASH}</strong><br>`
            : '';
        const detail = `<div class="cmap-east-detail"><strong>East Flow Watch</strong><br>` +
            `${esc(w)} minus ${esc(e)}: <strong>${signed(g, ' mb')}</strong> (${esc(ef.basis || 'pressure')})<br>` +
            `Mt. Si High School ${st(w)} &middot; Wenatchee ${st(e)}<br>` +
            windLine +
            (trend ? `${esc(trend)}<br>` : '') +
            `<small>As of ${esc(when)}${ageH > STALE_DATA_HOURS ? ' (more than 6 hours old)' : ''}. Flagged at ${thr} mb or lower; the color deepens with every half mb. ` +
            `A strong gradient means east wind through the passes, usually cold and dry on the east side and a push of cold air west, which can change snow levels and bring wind to the crest.</small></div>`;
        const color = eastColor(g, thr);

        const ctl = L.control({ position: 'bottomleft' });
        ctl.onAdd = () => {
            const div = L.DomUtil.create('div', 'cmap-east cmap-east--on');
            div.style.setProperty('--east', color);
            div.innerHTML = `<span class="cmap-east-sw"></span><span><strong>East Flow Watch</strong></span>`;
            div.title = 'Pressure gradient across the Cascades. Click for details.';
            L.DomEvent.disableClickPropagation(div);
            div.addEventListener('click', () => L.popup({ maxWidth: 300, className: 'cmap-popup' }).setLatLng(CREST).setContent(detail).openOn(map));
            return div;
        };
        ctl.addTo(map);

        const flag = L.marker(CREST, {
            icon: L.divIcon({
                className: 'cmap-flag',
                html: `<svg viewBox="0 0 24 32" width="26" height="34" aria-hidden="true"><line x1="4" y1="2" x2="4" y2="31" stroke="#1f2937" stroke-width="2.2" stroke-linecap="round"/>` +
                      `<path d="M4 3 L22 9 L4 16 Z" fill="${color}" stroke="#1f2937" stroke-width="1.2" stroke-linejoin="round"/></svg>`,
                iconSize: [26, 34], iconAnchor: [4, 32],
            }),
            zIndexOffset: 1000, keyboard: false,
        }).addTo(map);
        flag.bindTooltip('East Flow Watch', { direction: 'top', offset: [8, -28] });
        flag.bindPopup(detail, { maxWidth: 300, className: 'cmap-popup' });
    }

    function renderAll(data) {
        if (!allEl) return;
        allEl.innerHTML = data.areas.map(area =>
            `<article class="cmap-card">${areaBody(area, 'h3')}</article>`).join('');
    }

    const getJson = url => fetch(url, { cache: 'no-cache' }).then(r => { if (!r.ok) throw new Error(r.status); return r.json(); });

    function announce(data) {
        const generated = new Date(data.generated_utc);
        hourlyEndMs = data.hourly_end_utc ? Date.parse(data.hourly_end_utc) : null;
        const ageH = (Date.now() - generated.getTime()) / 3.6e6;
        setStatus(
            `Conditions as of ${pacific.format(generated)}.` +
            (mapEl && !allEl ? '' : ' Updates about every hour. NWAC stations via Synoptic, SNOTEL via NRCS.') +   // the homepage map keeps it short
            (ageH > STALE_DATA_HOURS ? ' This data is more than 6 hours old, so it may be out of date.' : ''),
            ageH > STALE_DATA_HOURS);
    }
    const failed = err => {
        console.error('Live conditions failed:', err && err.stack ? err.stack : err);
        setStatus('Live conditions are temporarily unavailable. Please try again shortly.', true);
    };

    if (!mapEl) {
        // Area page: the same card the map popup shows, for this area's stations (several areas get tabs, as in the popup).
        getJson(dataUrl).then(data => {
            announce(data);
            const ids = (cardEl.dataset.areas || '').split(',').filter(Boolean);
            const areas = ids.map(id => data.areas.find(a => a.id === id)).filter(Boolean);
            if (!areas.length) { cardEl.closest('section') && (cardEl.closest('section').hidden = true); return; }
            cardEl.innerHTML = popupContent(areas, null);
            cardEl.querySelectorAll('.cmap-more').forEach(el => el.remove());   // it would link to this page
        }).catch(failed);
        return;
    }

    // NWAC zone outlines are preferred; the watershed outlines are the fallback if that file is not there
    Promise.all([getJson(dataUrl), getJson(basinsUrl), zonesUrl ? getJson(zonesUrl).catch(() => null) : null])
        .then(([data, basins, zones]) => {
            announce(data);
            build(data, basins, zones);
            renderAll(data);
        })
        .catch(failed);
}());
