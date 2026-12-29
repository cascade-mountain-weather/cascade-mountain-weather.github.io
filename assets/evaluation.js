// Forecast evaluation page. Plain DOM and SVG, no libraries.
// Data: assets/data/evaluation.json, built by scripts/build_evaluation_json.py from the scored weekends. Every number here is
// computed from its records, so the page follows the data.
//
// What is scored: the weekend snowfall total for each area. Each product gives one value (the NBM median, the middle of our range,
// or a model's total) and is compared with the middle of the SNOTEL estimate. Our forecast is scored over its own window (obs_ours).
// A "storm" is one weekend. Storms are sorted into types by freezing level, wind direction and size (fields on each weekend).
//
// Signs: the map, cards and table use forecast minus observed (minus is too little snow). The error chart is drawn the other way,
// what fell minus the forecast, so "more snow than forecast" is on the right; it says so in words and shows no signs.

(function () {
    'use strict';

    const root = document.getElementById('eval');
    if (!root) return;
    const $ = id => document.getElementById(id);
    const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    // id, name, short name on the chart, color
    const MODELS = [
        ['ours', 'Our forecast', 'Ours', '#b45309'],
        ['nbm', 'NBM', 'NBM', '#2a5298'],
        ['hrrr', 'HRRR', 'HRRR', '#0f766e'],
        ['rrfs', 'RRFS', 'RRFS', '#be185d'],
        ['hrdps', 'HRDPS', 'HRDPS', '#6d28d9'],
    ];
    // Storm types: field, heading, then [label, from, below]
    const TYPES = [
        ['fz', 'Freezing level', [['Cold: below 4,000 ft', 0, 4000], ['Middle: 4,000 to 5,500 ft', 4000, 5500], ['Warm: above 5,500 ft', 5500, Infinity]]],
        ['dir', 'Wind direction', [['South to southwest', 0, 240], ['West-southwest', 240, 270], ['West to northwest', 270, 361]]],
        ['size', 'Storm size', [['Small: under 4 in', 0, 4], ['Medium: 4 to 10 in', 4, 10], ['Big: 10 in or more', 10, Infinity]]],
    ];
    const GROUPS = [['under 1 in', 0, 1], ['1 to 3 in', 1, 3], ['3 to 6 in', 3, 6], ['6 to 12 in', 6, 12], ['12 in or more', 12, Infinity]];   // by amount forecast
    const STORM_MIN = 1.5;      // inches; smaller weekends are not storms
    const FEWEST = 10;          // forecasts a chart bar needs
    const CLOSE_IN = 2, CLOSE_SHARE = 0.25;   // a forecast is close within 2 in or 25% of what fell, whichever is larger
    const RANK_GAMES = 5;       // storms needed to be ranked (and half as many as the busiest forecast)
    const CARDS = 6;            // storm cards shown at first
    const FULL_COLOR = 5;       // inches; a miss this big gets the darkest color
    const RAMP = ['#b2182b', '#e5694d', '#f2b79a', '#e2e6ea', '#9ec8e2', '#4a90c4', '#2166ac'];   // too low .. too high (as .ev-ramp)

    let D = null, LAND = null, SPREADS = null, cocoAll = false, cardsAll = false;
    const S = { season: '', type: '', area: '', model: 0, spot: 'Snoqualmie Pass', on: new Set([0, 1]) };

    const mean = a => a.reduce((p, q) => p + q, 0) / a.length;
    const even = v => Math.abs(v) < 0.05;
    const signed = v => (even(v) ? '0.0' : (v > 0 ? '+' : '−') + Math.abs(v).toFixed(1));
    const miss = v => (even(v) ? 'even' : `${Math.abs(v).toFixed(1)} ${v < 0 ? 'low' : 'high'}`);
    const amount = v => (v < 9.95 ? v.toFixed(1) : String(Math.round(v)));
    const storms = n => `${n} storm${n === 1 ? '' : 's'}`;
    const feet = v => `${(Math.round(v / 100) * 100).toLocaleString('en-US')} ft`;
    const quantile = (a, f) => { const s = a.slice().sort((p, q) => p - q), i = (s.length - 1) * f, k = Math.floor(i); return s[k] + ((k + 1 < s.length ? s[k + 1] : s[k]) - s[k]) * (i - k); };

    // ---- selections and statistics --------------------------------------------------------------

    const inSeason = w => !S.season || w.season === S.season;
    const isType = (w, g, b) => { const v = w[TYPES[g][0]], t = TYPES[g][2][b]; return typeof v === 'number' && v >= t[1] && v < t[2]; };
    const allStorms = () => D.weekends.filter(w => w.size >= STORM_MIN && inSeason(w));
    const chosen = () => { const p = S.type ? S.type.split('-').map(Number) : null; return p ? allStorms().filter(w => isType(w, p[0], p[1])) : allStorms(); };

    // A product's value in a record: a [low, middle, high] or [low, high] range, or one number
    const middle = v => (Array.isArray(v) ? (v.length === 3 ? v[1] : (v[0] + v[1]) / 2) : typeof v === 'number' ? v : null);

    // Forecast (f) and observed (o) for one product, one entry per weekend and area
    function pairs(m, weekends, area) {
        const ok = new Set(weekends.map(w => w.i)), pid = m[0], out = [];
        D.records.forEach(r => {
            if (!ok.has(r.w) || (area && r.a !== area)) return;
            const f = middle(r[pid]), obs = pid === 'ours' ? r.obs_ours || r.obs : r.obs;
            if (f !== null && obs) out.push({ w: r.w, a: r.a, f, o: obs[1] });
        });
        return out;
    }
    const bias = p => mean(p.map(x => x.f - x.o));
    const isClose = x => Math.abs(x.f - x.o) <= Math.max(CLOSE_IN, CLOSE_SHARE * x.o) + 1e-9;
    // One storm: areas that were close (w) and not close (l), and the result. A close game (tied, or lost by one area such as 4-5)
    // still counts as a win when the average over all the areas was close; "late" marks those.
    function game(p) {
        const w = p.filter(isClose).length, l = p.length - w;
        const late = w <= l && l - w <= 1 && isClose({ f: mean(p.map(x => x.f)), o: mean(p.map(x => x.o)) });
        return { w, l, late, r: w > l || late ? 'W' : w < l ? 'L' : 'T' };
    }

    const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
    function color(v) {      // background and a readable text color for a miss in inches
        const x = (Math.max(-1, Math.min(1, v / FULL_COLOR)) + 1) / 2 * (RAMP.length - 1), i = Math.min(RAMP.length - 2, Math.floor(x));
        const a = rgb(RAMP[i]), b = rgb(RAMP[i + 1]), c = a.map((p, k) => Math.round(p + (b[k] - p) * (x - i)));
        const lum = c.map(p => { const q = p / 255; return q <= 0.03928 ? q / 12.92 : ((q + 0.055) / 1.055) ** 2.4; }).reduce((t, p, k) => t + p * [0.2126, 0.7152, 0.0722][k], 0.05);
        return { bg: `rgb(${c})`, ink: 1.05 / lum >= lum / 0.05 ? '#fff' : '#000' };      // black, not navy: the mid tones need it to reach 4.5:1
    }

    // ---- typical error by storm size: every scored weekend, dry ones too ------------------------

    function initSpreads() {     // worked out once for every model, so the scale stays put when models are added
        const cells = MODELS.map(m => {
            const p = pairs(m, D.weekends);
            return GROUPS.map(g => {
                const e = p.filter(x => x.f >= g[1] && x.f < g[2]);
                if (e.length < FEWEST) return { n: e.length };
                const errs = e.map(x => x.o - x.f), fell = e.map(x => x.o);
                return { n: e.length, q: [0.25, 0.5, 0.75].map(f => quantile(errs, f)), off: mean(errs.map(Math.abs)), fell: [quantile(fell, 0.25), quantile(fell, 0.75)] };
            });
        });
        const most = Math.max(4, ...cells.flat().filter(c => c.q).flatMap(c => c.q.map(Math.abs)));
        SPREADS = { cells, lim: Math.ceil(most / 2) * 2 };
    }

    function renderErrors() {
        MODELS.forEach((m, k) => { const b = $(`ev-on-${k}`), y = S.on.has(k); b.setAttribute('aria-pressed', y); b.style.cssText = y ? `background:${m[3]};border-color:${m[3]};color:#fff` : `color:${m[3]}`; });
        if (!S.on.size) { $('ev-errors').innerHTML = '<p>Tap a forecast above to add it.</p>'; return; }
        const { cells, lim } = SPREADS, step = lim > 8 ? 4 : 2, x = v => (v + lim) / (2 * lim) * 100, ticks = [];
        for (let v = -Math.floor(lim / step) * step; v <= lim; v += step) ticks.push(v);
        const ends = '<div class="ev-row"><span></span><div class="ev-ends"><span>Less snow than forecast</span><span>More snow than forecast</span></div><span></span></div>';
        const axis = `<div class="ev-row" aria-hidden="true"><span></span><div class="ev-axis">${ticks.map(v => `<span style="left:${x(v)}%">${Math.abs(v)}</span>`).join('')}</div><small>inches off</small></div>`;
        const lines = ticks.map(v => `<u${v ? '' : ' class="is-zero"'} style="left:${x(v)}%"></u>`).join('');
        $('ev-errors').innerHTML = ends + axis + GROUPS.map((g, i) => `<div class="ev-group"><h4>Forecast: ${g[0]}</h4>${MODELS.map((m, k) => {
            if (!S.on.has(k)) return '';
            const c = cells[k][i];
            const bar = c.q ? `<i class="ev-iqr" style="background:${m[3]};left:${x(c.q[0])}%;width:${Math.max(1, x(c.q[2]) - x(c.q[0]))}%"></i><i class="ev-med" style="left:${x(c.q[1])}%"></i>` : '';
            return `<div class="ev-row"><b style="color:${m[3]}">${m[2]}</b><div class="ev-track">${lines}${bar}</div><div>${c.q ? `<b>Off by ${c.off.toFixed(1)} in</b><small>${amount(c.fell[0])} to ${amount(c.fell[1])} fell</small>` : `<small>Too few to say (${c.n})</small>`}</div></div>`;
        }).join('')}</div>`).join('') + axis + ends;
    }

    // ---- season standings -----------------------------------------------------------------------

    function renderStandings() {
        const ws = chosen();
        const teams = MODELS.map((m, k) => {
            const p = pairs(m, ws), ids = [...new Set(p.map(e => e.w))].sort((a, b) => a - b);
            if (!ids.length) return null;
            const g = ids.map(i => game(p.filter(e => e.w === i)).r), n = r => g.filter(e => e === r).length, last = g[g.length - 1];
            let run = 0;
            while (run < g.length && g[g.length - 1 - run] === last) run++;
            return { k, name: m[1], games: g.length, rec: `${n('W')}-${n('L')}${n('T') ? `-${n('T')}` : ''}`, pct: (n('W') + n('T') / 2) / g.length, close: p.filter(isClose).length / p.length,
                over: mean(p.map(e => Math.max(0, e.f - e.o))), under: mean(p.map(e => Math.max(0, e.o - e.f))), streak: last + run };
        }).filter(Boolean);
        const need = Math.max(RANK_GAMES, Math.max(0, ...teams.map(t => t.games)) / 2), few = t => t.games < need;
        teams.sort((a, b) => few(a) - few(b) || b.pct - a.pct || b.close - a.close);
        $('ev-standings').innerHTML = teams.length ? teams.map((t, i) => `<tr${t.k ? '' : ' class="is-ours"'}><th scope="row">${few(t) ? '' : `${i + 1}. `}${t.name}${few(t) ? '<small>Too few games to rank</small>' : ''}</th><td><b>${t.rec}</b></td><td>${t.over.toFixed(1)}</td><td>${t.under.toFixed(1)}</td><td>${signed(t.over - t.under)}</td><td>${t.streak}</td></tr>`).join('') : '<tr><td colspan="6">No storms match these choices yet.</td></tr>';
    }

    // ---- map ------------------------------------------------------------------------------------

    // Label side, short name, and a nudge in pixels that keeps close neighbors apart
    const SPOTS = { 'Mt. Baker': ['r', 'Mt. Baker', 0, 0], 'Washington Pass': ['r', 'Wash. Pass', 0, 0], 'Stevens Pass': ['r', 'Stevens', 0, -3], 'Hurricane Ridge': ['b', 'Hurricane Ridge', 0, 0], 'Blewett Pass': ['r', 'Blewett', 4, 0],
        'Snoqualmie Pass': ['l', 'Snoqualmie', -4, 0], Crystal: ['r', 'Crystal', 12, -9], Paradise: ['l', 'Paradise', -16, 0], 'White Pass': ['r', 'White Pass', 12, 18] };
    const CITIES = [['Seattle', 47.61, -122.33, 'r'], ['Portland', 45.52, -122.68, 'r'], ['Yakima', 46.6, -120.51, 'r'], ['Bellingham', 48.75, -122.48, 'l'], ['Olympia', 47.04, -122.9, 'l']];

    function renderMap() {
        MODELS.forEach((m, k) => $(`ev-map-${k}`).setAttribute('aria-pressed', k === S.model));
        const svg = $('ev-map'), m = MODELS[S.model], ws = chosen(), W = svg.clientWidth || 340, K = W / 382, H = Math.round(410 * K);
        const X = lon => (lon + 124.9) * 68.2 * K, Y = lat => (49.3 - lat) * 100 * K;
        svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
        const land = LAND ? Object.entries(LAND).map(([n, rings]) => rings.map(r => `<path d="M${r.map(c => `${X(c[0]).toFixed(1)} ${Y(c[1]).toFixed(1)}`).join('L')}Z" fill="${n === 'Washington' ? '#f7f5ef' : '#e6e4dc'}" stroke="#7b8794"/>`).join('')).join('') : '';
        const cities = CITIES.map(c => `<circle cx="${X(c[2])}" cy="${Y(c[1])}" r="2.2" fill="#52606d"/><text class="ev-city" x="${X(c[2]) + (c[3] === 'l' ? -5 : 5)}" y="${Y(c[1]) + 4}" text-anchor="${c[3] === 'l' ? 'end' : 'start'}">${c[0]}</text>`).join('')
            + `<text class="ev-city is-state" x="${270 * K}" y="${385 * K}">Oregon</text><text class="ev-city is-state" x="${W - 6}" y="16" text-anchor="end">British Columbia</text>`;
        const dots = D.areas.map(a => {
            const p = pairs(m, ws, a.id), [side, label, dx, dy] = SPOTS[a.id] || ['r', a.name, 0, 0], x0 = X(a.lon), y0 = Y(a.lat), x = x0 + dx, y = y0 + dy, sel = a.id === S.spot;
            const v = p.length ? bias(p) : null, c = p.length ? color(v) : { bg: '#fff', ink: '#0f172a' };
            const at = side === 'r' ? [x + 19, y + 4, 'start'] : side === 'l' ? [x - 19, y + 4, 'end'] : [x, y + 29, 'middle'];
            return `<g tabindex="0" role="button" aria-pressed="${sel}" data-area="${esc(a.id)}" aria-label="${esc(a.name)}: ${p.length ? miss(v) : 'no forecasts'}"><line x1="${x0}" y1="${y0}" x2="${x}" y2="${y}" stroke="#334155"/><circle cx="${x}" cy="${y}" r="15.5" fill="${c.bg}" stroke="${sel ? '#f59e0b' : '#334155'}" stroke-width="${sel ? 3.5 : 0.8}"/><text x="${x}" y="${y + 4}" text-anchor="middle" fill="${c.ink}">${p.length ? signed(v) : '–'}</text><text class="ev-place" x="${at[0]}" y="${at[1]}" text-anchor="${at[2]}">${esc(label)}</text></g>`;
        }).join('');
        svg.innerHTML = `<rect width="${W}" height="${H}" fill="#c9dcea"/>${land}${cities}${dots}`;
        const p = pairs(m, ws, S.spot), low = p.filter(e => e.f - e.o < -0.05).length, high = p.filter(e => e.f - e.o > 0.05).length;
        $('ev-spot').innerHTML = `<h4>${esc(D.areas.find(a => a.id === S.spot).name)}</h4>${p.length ? `<p>${S.model ? `The ${m[1]}` : m[1]} called for <b>${mean(p.map(e => e.f)).toFixed(1)} inches</b> in an average storm, and <b>${mean(p.map(e => e.o)).toFixed(1)} inches</b> fell. It was too low in ${low} of ${storms(p.length)} and too high in ${high}.</p>` : '<p>No forecasts for these storms.</p>'}`;
    }

    // ---- storm by storm -------------------------------------------------------------------------

    function renderCards() {
        const ws = chosen().filter(w => D.records.some(r => r.w === w.i && r.obs && (!S.area || r.a === S.area))).sort((a, b) => b.i - a.i), more = $('ev-cardsmore');
        more.hidden = ws.length <= CARDS;
        more.textContent = cardsAll ? `Show the latest ${CARDS}` : `Show all ${ws.length} storms`;
        $('ev-cards').innerHTML = ws.length ? (cardsAll ? ws : ws.slice(0, CARDS)).map(w => {
            const fell = mean(D.records.filter(r => r.w === w.i && r.obs && (!S.area || r.a === S.area)).map(r => r.obs[1]));
            const rows = MODELS.map((m, k) => {
                const p = pairs(m, [w], S.area);
                if (!p.length) return '';
                const v = bias(p), c = color(v), g = game(p), o = mean(p.map(e => e.o));
                const note = !k && !even(o - fell) ? `<small>${o.toFixed(1)} fell in our window</small>` : '';      // our window differs from the models'
                return `<tr><th scope="row">${m[1]}${note}</th><td>${mean(p.map(e => e.f)).toFixed(1)}</td><td><span class="ev-chip" style="background:${c.bg};color:${c.ink}">${miss(v)}</span></td><td>${S.area ? (g.w ? '<b>Close</b>' : 'Missed') : `<b>${g.r}${g.late ? '*' : ''}</b> ${g.w}-${g.l}`}</td></tr>`;
            }).join('');
            return `<div class="ev-card"><h4>${esc(w.name)}<span>fell <b>${fell.toFixed(1)}</b></span></h4><table><thead><tr><th scope="col">Forecast</th><th scope="col">Said</th><th scope="col">Miss</th><th scope="col">Result</th></tr></thead><tbody>${rows}</tbody></table></div>`;
        }).join('') : '<p class="ev-sub">No storms match these choices yet.</p>';
    }

    function renderTable() {     // always every storm type; follows the season only
        const ws = allStorms();
        const cell = (m, sub) => {
            const p = pairs(m, sub), n = new Set(p.map(e => e.w)).size;
            if (!n) return '<td class="is-none">none</td>';
            const c = color(bias(p));
            return `<td${n < 3 ? ' class="is-thin"' : ''} style="background:${c.bg};color:${c.ink}">${signed(bias(p))}</td>`;
        };
        const row = (name, sub) => `<tr><th scope="row">${name}<small>${storms(sub.length)}</small></th>${MODELS.map(m => cell(m, sub)).join('')}</tr>`;
        $('ev-table').innerHTML = `<table class="ev-types"><thead><tr><th scope="col">Storm type</th>${MODELS.map(m => `<th scope="col">${m[1]}</th>`).join('')}</tr></thead><tbody>${row('All storms', ws)}${TYPES.map((g, i) => `<tr class="ev-head"><th colspan="6">${g[1]}</th></tr>${g[2].map((b, j) => row(b[0], ws.filter(w => isType(w, i, j)))).join('')}`).join('')}</tbody></table>`;
    }

    // ---- more checks ----------------------------------------------------------------------------

    function renderFreezing() {
        const ok = new Set(D.weekends.filter(inSeason).map(w => w.i)), rows = (D.freezing_level || []).filter(r => ok.has(r.w) && typeof r.sonde === 'number');
        const sites = { Quillayute: '#2a5298', Salem: '#b45309' }, MAX = 12000, W = 380, H = 320, L = 40, B = 40;
        const x = v => L + Math.min(v, MAX) / MAX * (W - L - 12), y = v => H - B - Math.min(v, MAX) / MAX * (H - B - 10);
        const panels = MODELS.map(m => {
            const pts = rows.filter(r => typeof r[m[0]] === 'number');
            if (!pts.length) return '';
            const e = pts.map(r => r[m[0]] - r.sonde), b = Math.round(mean(e));
            const grid = [0, 3000, 6000, 9000, 12000].map(t => `<line x1="${L}" x2="${W - 12}" y1="${y(t)}" y2="${y(t)}" stroke="#e2e8f0"/><text x="${L - 5}" y="${y(t) + 4}" text-anchor="end">${t / 1000}k</text><text x="${x(t)}" y="${H - 23}" text-anchor="middle">${t / 1000}k</text>`).join('');
            return `<div><p><strong>${m[1]}</strong>: ${b === 0 ? 'no bias' : `${Math.abs(b).toLocaleString('en-US')} ft too ${b < 0 ? 'low' : 'high'}`} on average, typical miss ${Math.round(mean(e.map(Math.abs))).toLocaleString('en-US')} ft, ${pts.length} soundings</p>
                <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${m[1]} freezing level against the soundings">${grid}<line x1="${x(0)}" y1="${y(0)}" x2="${x(MAX)}" y2="${y(MAX)}" stroke="#0f172a"/>${pts.map(r => `<circle cx="${x(r.sonde).toFixed(1)}" cy="${y(r[m[0]]).toFixed(1)}" r="4" fill="${sites[r.site] || '#475569'}" fill-opacity=".6"/>`).join('')}<text x="${(L + W) / 2}" y="${H - 5}" text-anchor="middle">Sounding (ft); ${m[1]} is up the side</text></svg></div>`;
        }).join('');
        $('ev-freezing').innerHTML = panels ? `${panels}<p class="ev-sub">Blue is Quillayute and orange is Salem. On the diagonal line the model matched the balloon. Follows the season choice only.</p>` : '<p class="ev-sub">No model freezing levels were saved for this season. They start with the 2026&ndash;27 forecasts.</p>';
    }

    function renderCoco() {        // newest first
        const ok = new Set(D.weekends.filter(inSeason).map(w => w.i)), SHOWN = 12;
        const rows = D.records.filter(r => r.coco && r.obs && ok.has(r.w)).sort((a, b) => b.w - a.w || a.a.localeCompare(b.a));
        if (!rows.length) { $('ev-coco').innerHTML = '<p class="ev-sub">No volunteer reports near here for this season. Few volunteers live near ski terrain.</p>'; return; }
        $('ev-coco').innerHTML = `<p class="ev-sub">Inches for the weekend, from volunteers within 25 km. Most live in valleys well below the ski areas, so this checks the storm, not the amount, and isn't part of any score. A star means some days are missing.</p>
            <div class="ev-scroll"><table class="ev-data"><thead><tr><th>Weekend</th><th class="is-text">Area</th><th>SNOTEL</th><th>CoCoRaHS median</th><th>Stations</th><th class="is-text">Highest station</th></tr></thead><tbody>${(cocoAll ? rows : rows.slice(0, SHOWN)).map(r => {
                const c = r.coco, t = c.top || [];
                return `<tr><td>${esc(D.weekends[r.w].name)}</td><td class="is-text">${esc(r.a)}</td><td>${r.obs[1].toFixed(1)}</td><td>${typeof c.med === 'number' ? c.med.toFixed(1) : '–'}${c.full ? '' : '*'}</td><td>${c.n}</td><td class="is-text">${t[0] ? `${esc(t[0])}, ${t[1] ? feet(t[1]) : 'elevation unknown'}: ${typeof t[2] === 'number' ? t[2].toFixed(1) : '–'} in` : '–'}</td></tr>`;
            }).join('')}</tbody></table></div>${rows.length > SHOWN ? `<p><button type="button" class="ev-more" id="ev-cocomore">${cocoAll ? 'Show fewer' : `Show all ${rows.length}`}</button></p>` : ''}`;
        const more = $('ev-cocomore');
        if (more) more.addEventListener('click', () => { cocoAll = !cocoAll; renderCoco(); $('ev-cocomore').focus(); });
    }

    // ---- wiring ---------------------------------------------------------------------------------

    function renderStorms() { renderStandings(); renderMap(); renderCards(); }

    function init() {
        D.weekends.forEach((w, i) => { w.i = i; w.name = `${w.label} ’${w.id.slice(2, 4)}`; });
        const seasons = D.seasons.filter(s => D.weekends.some(w => w.season === s.id && w.size >= STORM_MIN));
        seasons.forEach(s => $('ev-season').add(new Option(s.label, s.id)));
        S.season = seasons.map(s => s.id).sort().pop() || '';       // opens on the newest season with a storm
        $('ev-season').value = S.season;
        D.areas.forEach(a => $('ev-area').add(new Option(a.name, a.id)));
        TYPES.forEach((g, i) => { const o = document.createElement('optgroup'); o.label = g[1]; g[2].forEach((b, j) => o.append(new Option(b[0], `${i}-${j}`))); $('ev-type').append(o); });
        const buttons = (box, id, act) => {
            $(box).innerHTML = MODELS.map((m, k) => `<button type="button" id="${id}-${k}" data-k="${k}">${m[1]}</button>`).join('');
            $(box).addEventListener('click', e => { const b = e.target.closest('button'); if (b) act(Number(b.dataset.k)); });
        };
        buttons('ev-on', 'ev-on', k => { if (!S.on.delete(k)) S.on.add(k); renderErrors(); });
        buttons('ev-mapmodel', 'ev-map', k => { S.model = k; renderMap(); });
        $('ev-season').addEventListener('change', e => { S.season = e.target.value; cocoAll = cardsAll = false; renderStorms(); renderTable(); renderFreezing(); renderCoco(); });
        $('ev-type').addEventListener('change', e => { S.type = e.target.value; cardsAll = false; renderStorms(); });
        $('ev-area').addEventListener('change', e => { S.area = e.target.value; renderCards(); });
        $('ev-cardsmore').addEventListener('click', () => { cardsAll = !cardsAll; renderCards(); });
        const pick = e => {
            const g = e.target.closest('[data-area]');
            if (!g) return;
            S.spot = g.dataset.area;
            renderMap();
            [...$('ev-map').querySelectorAll('[data-area]')].find(n => n.dataset.area === S.spot).focus({ preventScroll: true });
        };
        $('ev-map').addEventListener('click', pick);
        $('ev-map').addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(e); } });
        let width = $('ev-map').clientWidth;
        window.addEventListener('resize', () => { const w = $('ev-map').clientWidth; if (w !== width) { width = w; renderMap(); } });
        initSpreads();
        renderErrors(); renderStorms(); renderTable(); renderFreezing(); renderCoco();
    }

    const get = url => fetch(url, { cache: 'no-cache' }).then(r => { if (!r.ok) throw new Error(`${url}: ${r.status}`); return r.json(); });
    get(root.dataset.src).then(d => { D = d; init(); }).catch(err => {
        console.error('Evaluation failed:', err);
        $('ev-errors').innerHTML = '<p>The evaluation data is temporarily unavailable.</p>';
    }).then(() => get(root.dataset.basemap)).then(b => {      // the coast and state lines are extra: the map works without them
        LAND = b.states;
        if (D) renderMap();
    }).catch(err => console.warn('Basemap not drawn:', err));
}());
