// Forecast evaluation page. Plain DOM and SVG, no libraries.
// Data: assets/data/evaluation.json, built by scripts/build_evaluation_json.py from the scored weekends. Every number here is
// computed from its records, so the page follows the data.
//
// What is scored: the weekend snowfall total for each area. Each product gives one value (the NBM median, the middle of our range,
// or a model's total) and is compared with the middle of the SNOTEL estimate. Our forecast is scored over its own window (obs_ours).
// A "storm" is one weekend. Storms are sorted into types by freezing level, wind direction and size (fields on each weekend).

(function () {
    'use strict';

    const root = document.getElementById('eval');
    if (!root) return;
    const $ = id => document.getElementById(id);
    const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    // id, name, letter on the storm chart, color (dark enough for a white letter), name inside a sentence
    const MODELS = [
        ['ours', 'Our forecast', 'O', '#b45309', 'our forecast'],
        ['nbm', 'NBM', 'N', '#2a5298', 'the NBM'],
        ['hrrr', 'HRRR', 'H', '#0f766e', 'the HRRR'],
        ['rrfs', 'RRFS', 'R', '#be185d', 'the RRFS'],
        ['hrdps', 'HRDPS', 'D', '#6d28d9', 'the HRDPS'],
    ];
    // Storm types: field, heading, then [label, wording in a sentence, from, below]
    const TYPES = [
        ['fz', 'Freezing level', [['Cold: below 4,000 ft', 'cold storms', 0, 4000], ['Middle: 4,000 to 5,500 ft', 'storms with a middling freezing level', 4000, 5500], ['Warm: above 5,500 ft', 'warm storms', 5500, Infinity]]],
        ['dir', 'Wind direction', [['South to southwest', 'south to southwest wind', 0, 240], ['West-southwest', 'west-southwest wind', 240, 270], ['West to northwest', 'west to northwest wind', 270, 361]]],
        ['size', 'Storm size', [['Small: under 4 in', 'small storms', 0, 4], ['Medium: 4 to 10 in', 'medium storms', 4, 10], ['Big: 10 in or more', 'big storms', 10, Infinity]]],
    ];
    const STORM_MIN = 1.5;      // inches; smaller weekends are not storms
    const FULL_COLOR = 5;       // inches; a miss this big gets the darkest color
    const RAMP = ['#b2182b', '#e5694d', '#f2b79a', '#e2e6ea', '#9ec8e2', '#4a90c4', '#2166ac'];   // too low .. too high (as .ev-ramp)

    let D = null, ZONES = [], cocoAll = false;
    const S = { season: '', area: '', type: '', sort: 'fz' };

    const mean = a => a.reduce((p, q) => p + q, 0) / a.length;
    const plus = (v, n = 1) => { const t = Math.abs(v).toFixed(n); return Number(t) === 0 ? t : (v > 0 ? '+' : '−') + t; };
    const storms = n => `${n} storm${n === 1 ? '' : 's'}`;
    const list = a => (a.length < 3 ? a.join(' and ') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);
    const feet = v => `${(Math.round(v / 100) * 100).toLocaleString('en-US')} ft`;
    const compass = d => ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'][Math.round(d / 22.5) % 16];

    // ---- selections and statistics --------------------------------------------------------------

    const inSeason = w => !S.season || w.season === S.season;
    const isType = (w, g, b) => { const v = w[TYPES[g][0]], t = TYPES[g][2][b]; return typeof v === 'number' && v >= t[2] && v < t[3]; };
    const allStorms = () => D.weekends.filter(w => w.size >= STORM_MIN && inSeason(w));
    const picked = () => (S.type ? S.type.split('-').map(Number) : null);
    const chosen = () => { const p = picked(); return p ? allStorms().filter(w => isType(w, p[0], p[1])) : allStorms(); };

    // A product's value in a record: a [low, middle, high] or [low, high] range, or one number
    const middle = v => (Array.isArray(v) ? (v.length === 3 ? v[1] : (v[0] + v[1]) / 2) : typeof v === 'number' ? v : null);

    // Forecast (f) and observed (o) for one product, one entry per weekend and area
    function pairs(pid, weekends, area = S.area) {
        const ok = new Set(weekends.map(w => w.i)), out = [];
        D.records.forEach(r => {
            if (!ok.has(r.w) || (area && r.a !== area)) return;
            const f = middle(r[pid]), obs = pid === 'ours' ? r.obs_ours || r.obs : r.obs;
            if (f !== null && obs) out.push({ w: r.w, a: r.a, f, o: obs[1] });
        });
        return out;
    }

    function stat(pid, weekends, area) {
        const p = pairs(pid, weekends, area);
        if (!p.length) return null;
        const by = {};
        p.forEach(x => { (by[x.w] = by[x.w] || []).push(x.f - x.o); });
        const errs = Object.values(by).map(mean);
        return { n: errs.length, low: errs.filter(e => e < -0.05).length, high: errs.filter(e => e > 0.05).length,
            bias: mean(p.map(x => x.f - x.o)), miss: mean(p.map(x => Math.abs(x.f - x.o))), f: mean(p.map(x => x.f)), o: mean(p.map(x => x.o)) };
    }

    const statTip = (m, t) => `${m[1]}, ${storms(t.n)}\nForecast ${t.f.toFixed(1)} in, fell ${t.o.toFixed(1)} in on average\nAverage miss ${plus(t.bias)} in, typical miss ${t.miss.toFixed(1)} in\nToo low in ${t.low}, too high in ${t.high}`;

    const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
    function color(v) {      // background and a readable text color for a miss in inches
        const x = (Math.max(-1, Math.min(1, v / FULL_COLOR)) + 1) / 2 * (RAMP.length - 1), i = Math.min(RAMP.length - 2, Math.floor(x));
        const a = rgb(RAMP[i]), b = rgb(RAMP[i + 1]), c = a.map((p, k) => Math.round(p + (b[k] - p) * (x - i)));
        const lum = c.map(p => { const q = p / 255; return q <= 0.03928 ? q / 12.92 : ((q + 0.055) / 1.055) ** 2.4; }).reduce((t, p, k) => t + p * [0.2126, 0.7152, 0.0722][k], 0.05);
        return { bg: `rgb(${c})`, ink: 1.05 / lum >= lum / 0.0585 ? '#fff' : '#0f172a' };
    }

    // ---- overview -------------------------------------------------------------------------------

    // The closest forecast, on the area-weekends that every forecast with most of these storms has
    function bestLine(ws) {
        if (!ws.length) return 'No storms match these choices yet.';
        const full = MODELS.filter(m => { const t = stat(m[0], ws); return t && t.n >= 0.75 * ws.length; });
        const maps = full.map(m => new Map(pairs(m[0], ws).map(x => [`${x.w}|${x.a}`, Math.abs(x.f - x.o)])));
        const keys = maps.length ? [...maps[0].keys()].filter(k => maps.every(q => q.has(k))) : [];
        const n = new Set(keys.map(k => k.split('|')[0])).size;
        if (n < 5 || full.length < 2) return `Only ${storms(ws.length)} match${ws.length === 1 ? 'es' : ''}, too few to say which forecast does best.`;
        const rank = full.map((m, i) => ({ name: m[4], miss: mean(keys.map(k => maps[i].get(k))) })).sort((a, b) => a.miss - b.miss);
        if (rank[1].miss - rank[0].miss < 0.25) return `<b>Too close to call.</b> Typical misses over the same ${storms(n)}: ${list(rank.map(r => `${r.name.replace('the ', '')} ${r.miss.toFixed(1)}`))} inches.`;
        const rest = list(rank.slice(1).map((r, i) => `${r.name}${i ? '' : ' was off by'} ${r.miss.toFixed(1)}`));
        return `<b>Closest so far: ${rank[0].name}</b>, off by ${rank[0].miss.toFixed(1)} inches in a typical storm. ${rest[0].toUpperCase()}${rest.slice(1)}, over the same ${storms(n)}.`;
    }

    // The storm type a forecast misses most steadily, in a sentence
    function watchFor(m, ws, t) {
        if (t.n < 5) return `Only ${storms(t.n)} so far.`;
        const p = picked();
        let best = null;
        TYPES.forEach((g, i) => {
            if (p && p[0] === i) return;
            g[2].forEach((b, j) => {
                const x = stat(m[0], ws.filter(w => isType(w, i, j)));
                if (!x || x.n < 3 || Math.abs(x.bias) < 1) return;
                const same = x.bias < 0 ? x.low : x.high;
                if (same >= 0.75 * x.n && (!best || Math.abs(x.bias) > Math.abs(best.x.bias))) best = { x, same, name: b[1] };
            });
        });
        return best ? `Watch for ${best.name}: too ${best.x.bias < 0 ? 'low' : 'high'} in ${best.same} of ${best.x.n}, by ${Math.abs(best.x.bias).toFixed(1)} in on average.` : 'No storm type stands out.';
    }

    function renderOverview() {
        const ws = chosen(), sq = (n, c) => `<b class="ev-sq ${c}"></b>`.repeat(n);
        $('ev-best').innerHTML = bestLine(ws);
        $('ev-sqkey').hidden = !ws.length;
        $('ev-overview').innerHTML = !ws.length ? '' : MODELS.map(m => {
            const t = stat(m[0], ws);
            if (!t) return `<div class="ev-row"><div class="ev-name">${m[1]}</div><p class="ev-says ev-sub">No forecasts saved for these storms.</p></div>`;
            const says = t.n < 5 ? 'Too early to say' : t.low >= t.n * 2 / 3 ? 'Usually too low' : t.high >= t.n * 2 / 3 ? 'Usually too high' : 'Misses both ways';
            const even = t.n - t.low - t.high;
            return `<div class="ev-row"><div class="ev-name">${m[1]}</div>
                <div class="ev-says"><p><strong>${says}</strong></p><p class="ev-sub">${watchFor(m, ws, t)}</p></div>
                <div class="ev-tally"><div class="ev-squares" aria-hidden="true">${sq(t.low, 'is-low')}${sq(even, '')}${sq(t.high, 'is-high')}</div><small>${t.low} too low, ${t.high} too high${even ? `, ${even} even` : ''}</small></div>
                <div class="ev-miss"><b>${t.miss.toFixed(1)} in</b> <small>typical miss, ${storms(t.n)}</small></div></div>`;
        }).join('');
    }

    function renderTable() {     // always every storm type; follows the season and area only
        const ws = allStorms();
        const cell = (m, sub) => {
            const t = stat(m[0], sub);
            if (!t) return '<td class="is-none">none</td>';
            const c = color(t.bias), way = t.low > t.high ? `low in ${t.low} of ${t.n}` : t.high > t.low ? `high in ${t.high} of ${t.n}` : storms(t.n);
            return `<td${t.n < 3 ? ' class="is-thin"' : ''} style="background:${c.bg};color:${c.ink}">${plus(t.bias)}<small>${way}</small></td>`;
        };
        const row = (name, sub) => `<tr><th scope="row">${name}<small>${storms(sub.length)}</small></th>${MODELS.map(m => cell(m, sub)).join('')}</tr>`;
        $('ev-table').innerHTML = `<table class="ev-types"><thead><tr><th>Storm type</th>${MODELS.map(m => `<th scope="col">${m[1]}</th>`).join('')}</tr></thead><tbody>${row('All storms', ws)}${TYPES.map((g, i) => `<tr class="ev-group"><th colspan="6">${g[1]}</th></tr>${g[2].map((b, j) => row(b[0], ws.filter(w => isType(w, i, j)))).join('')}`).join('')}</tbody></table>`;
    }

    // ---- storm by storm -------------------------------------------------------------------------

    function renderStrips() {
        const box = $('ev-strips'), k = S.sort, up = (a, b) => (a[k] === undefined ? Infinity : a[k]) - (b[k] === undefined ? Infinity : b[k]);
        const ws = chosen().sort(k === 'date' ? (a, b) => b.i - a.i : k === 'size' ? (a, b) => b.size - a.size : (a, b) => up(a, b) || b.i - a.i);
        if (!ws.length) { box.innerHTML = '<p class="ev-sub">No storms match these choices yet.</p>'; return; }
        const W = box.clientWidth, small = W < 600, L = small ? 104 : 262, R = W - 14, RH = 40, TOP = 22, H = TOP + ws.length * RH;
        const data = ws.map(w => {
            const obs = D.records.filter(r => r.w === w.i && r.obs && (!S.area || r.a === S.area)).map(r => r.obs[1]);
            const dots = MODELS.map(m => ({ m, p: pairs(m[0], [w]) })).filter(d => d.p.length).map(d => ({ m: d.m, f: mean(d.p.map(x => x.f)), o: mean(d.p.map(x => x.o)) }));
            return { w, dots, o: obs.length ? mean(obs) : null };
        });
        const max = Math.max(4, ...data.flatMap(d => [d.o || 0, ...d.dots.map(q => q.f)])), x = v => L + Math.sqrt(v / max) * (R - L);   // square root, so small storms show too
        let g = data.map((d, i) => `<rect x="0" y="${TOP + i * RH}" width="${W}" height="${RH}" fill="${i % 2 ? '#fff' : '#f6f8fb'}"/>`).join('');
        g += [0, 1, 3, 6, 12, 20, 30, 45, 60].filter(t => t <= max).map(t => `<line x1="${x(t)}" x2="${x(t)}" y1="${TOP}" y2="${H}" stroke="#e2e8f0"/><text x="${x(t)}" y="14" text-anchor="middle">${t}${t ? '' : ' in'}</text>`).join('');
        g += data.map((d, i) => {
            const y = TOP + (i + 0.5) * RH, ends = [-99, -99, -99], known = typeof d.w.fz === 'number';
            const dots = d.dots.slice().sort((a, b) => a.f - b.f).map(q => {     // stagger dots that would cover each other
                let lane = ends.findIndex(e => x(q.f) - e >= 17);
                if (lane < 0) lane = ends.indexOf(Math.min(...ends));
                ends[lane] = x(q.f);
                return { m: q.m, x: x(q.f), y: y + [0, -11, 11][lane] };
            });
            const fs = d.dots.map(q => q.f), air = known ? (small ? `${(d.w.fz / 1000).toFixed(1)}k ft, ${compass(d.w.dir)}` : `${feet(d.w.fz)}, ${compass(d.w.dir)} wind`) : '';
            const tip = `${d.w.name}${known ? `\nFreezing level ${feet(d.w.fz)}, wind ${compass(d.w.dir)}` : ''}\nFell ${d.o === null ? 'unknown' : `${d.o.toFixed(1)} in`}\n${d.dots.map(q => `${q.m[1]} ${q.f.toFixed(1)} (${plus(q.f - q.o)})`).join('\n')}`;
            return `<g tabindex="0" data-tip="${esc(tip)}"><rect x="0" y="${y - RH / 2}" width="${W}" height="${RH}" fill="transparent"/>
                <text class="ev-date" x="4" y="${small ? y - 3 : y + 4}">${esc(d.w.name)}</text><text x="${small ? 4 : 112}" y="${small ? y + 13 : y + 4}">${air}</text>
                ${fs.length ? `<rect x="${x(Math.min(...fs))}" y="${y - 3}" width="${Math.max(1, x(Math.max(...fs)) - x(Math.min(...fs)))}" height="6" rx="3" fill="#cbd5e1"/>` : ''}
                ${d.o === null ? '' : `<path d="M${x(d.o)} ${y - 18}l7 18l-7 18l-7 -18z" fill="#0f172a" stroke="#fff"/>`}
                ${dots.map(q => `<circle cx="${q.x}" cy="${q.y}" r="8.5" fill="${q.m[3]}" stroke="#fff"/><text class="ev-letter" x="${q.x}" y="${q.y + 4.2}" text-anchor="middle">${q.m[2]}</text>`).join('')}</g>`;
        }).join('');
        box.innerHTML = `<svg height="${H}" role="img" aria-label="Forecast and observed snowfall for each storm">${g}</svg>`;
    }

    // ---- maps -----------------------------------------------------------------------------------

    const px = lon => (lon + 124.9) / 5.1 * 200, py = lat => (49.1 - lat) / 3.4 * 200;
    const NUDGE = { Crystal: [9, -9], Paradise: [-10, -1], 'White Pass': [10, 9], 'Snoqualmie Pass': [-6, 3] };   // keeps close neighbors from overlapping

    function renderMaps() {
        const ws = chosen(), land = ZONES.map(z => `<path d="M${z.map(p => `${px(p[0]).toFixed(1)} ${py(p[1]).toFixed(1)}`).join('L')}Z" fill="#edf1f6" stroke="#b6c2d1" stroke-width=".7"/>`).join('');
        $('ev-maps').innerHTML = MODELS.map(m => {
            const all = stat(m[0], ws, '');
            const dots = D.areas.map(a => {
                const t = stat(m[0], ws, a.id);
                if (!t) return '';
                const c = color(t.bias), n = NUDGE[a.id] || [0, 0], x = px(a.lon) + n[0], y = py(a.lat) + n[1], sel = S.area === a.id;
                return `<g tabindex="0" data-tip="${esc(`${a.name}\n${statTip(m, t)}`)}"><circle cx="${x}" cy="${y}" r="11" fill="${c.bg}" stroke="${sel ? '#f59e0b' : '#475569'}" stroke-width="${sel ? 3 : 0.7}"/><text x="${x}" y="${y + 3}" text-anchor="middle" fill="${c.ink}">${plus(t.bias)}</text></g>`;
            }).join('');
            return `<div class="ev-map"><h4>${m[1]} <small>${all ? storms(all.n) : 'no forecasts for these storms'}</small></h4><svg viewBox="24 2 178 198" role="img" aria-label="${m[1]}: average miss at each area">${land}${dots}</svg></div>`;
        }).join('');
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
        const rows = D.records.filter(r => r.coco && r.obs && ok.has(r.w) && (!S.area || r.a === S.area)).sort((a, b) => b.w - a.w || a.a.localeCompare(b.a));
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

    function render() { renderOverview(); renderTable(); renderStrips(); renderMaps(); renderFreezing(); renderCoco(); }

    function initTips() {
        const tip = $('ev-tip'), hide = () => { tip.hidden = true; };
        const show = (el, x, y) => {
            tip.textContent = el.dataset.tip; tip.hidden = false;
            const r = tip.getBoundingClientRect(), low = y + 16;
            tip.style.left = `${Math.max(8, Math.min(document.documentElement.clientWidth - r.width - 8, x + 12))}px`;
            tip.style.top = `${low + r.height > window.innerHeight ? Math.max(8, y - r.height - 10) : low}px`;
        };
        const over = e => { const t = e.target.closest && e.target.closest('[data-tip]'); if (t) show(t, e.clientX, e.clientY); else hide(); };
        document.addEventListener('pointermove', over);
        document.addEventListener('pointerdown', over);
        document.addEventListener('focusin', e => { if (e.target.matches('[data-tip]:focus-visible')) { const r = e.target.getBoundingClientRect(); show(e.target, r.left + r.width / 2, r.bottom); } });
        document.addEventListener('focusout', hide);
        document.addEventListener('scroll', hide, { passive: true });
    }

    function init() {
        D.weekends.forEach((w, i) => { w.i = i; w.name = `${w.label} ’${w.id.slice(2, 4)}`; });
        D.seasons.filter(s => D.weekends.some(w => w.season === s.id)).forEach(s => $('ev-season').add(new Option(s.label, s.id)));
        D.areas.forEach(a => $('ev-area').add(new Option(a.name, a.id)));
        TYPES.forEach((g, i) => { const o = document.createElement('optgroup'); o.label = g[1]; g[2].forEach((b, j) => o.append(new Option(b[0], `${i}-${j}`))); $('ev-type').append(o); });
        $('ev-dotkey').innerHTML = `${MODELS.map(m => `<span><b class="ev-dot" style="background:${m[3]}">${m[2]}</b>${m[1]}</span>`).join('')}<span>&#9670; What fell</span>`;
        ['season', 'area', 'type'].forEach(k => $(`ev-${k}`).addEventListener('change', e => { S[k] = e.target.value; cocoAll = false; render(); }));
        $('ev-sort').addEventListener('change', e => { S.sort = e.target.value; renderStrips(); });
        let width = $('ev-strips').clientWidth;
        window.addEventListener('resize', () => { const w = $('ev-strips').clientWidth; if (w !== width) { width = w; renderStrips(); } });
        initTips();
        render();
    }

    const get = url => fetch(url, { cache: 'no-cache' }).then(r => { if (!r.ok) throw new Error(`${url}: ${r.status}`); return r.json(); });
    get(root.dataset.src).then(d => { D = d; init(); }).catch(err => {
        console.error('Evaluation failed:', err);
        $('ev-best').textContent = 'The evaluation data is temporarily unavailable.';
    }).then(() => get(root.dataset.zones)).then(z => {      // outlines are extra: the maps work without them
        ZONES = z.features.flatMap(f => (f.geometry.type === 'MultiPolygon' ? f.geometry.coordinates.map(p => p[0]) : [f.geometry.coordinates[0]])).filter(p => p[0][1] > 45.6);   // Washington only
        if (D) renderMaps();
    }).catch(err => console.warn('Zone outlines not drawn:', err));
}());
